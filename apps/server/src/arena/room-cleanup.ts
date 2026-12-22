import { DatabaseSync } from "node:sqlite";

const DAY_MS = 24 * 60 * 60_000;
const STARTED_RETENTION_MS = 30 * DAY_MS;
const RESULT_RETENTION_MS = 365 * DAY_MS;
const SWEEP_EVERY_MS = 60 * 60_000;
const FIRST_SWEEP_MS = 60_000;
const SLICE_GAP_MS = 100;
const DEFAULT_SLICE = 40;

/** Finished drafts, one small row each. They outlive their rooms because people share links to them. */
export const ARENA_RESULTS_TABLE = `CREATE TABLE IF NOT EXISTS arena_results (id TEXT PRIMARY KEY, room_id TEXT NOT NULL, state_json TEXT NOT NULL, finished_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS arena_results_room ON arena_results(room_id);
    CREATE INDEX IF NOT EXISTS arena_results_finished ON arena_results(finished_at);`;

export interface RoomCleanupOptions {
  databasePath: string;
  now?: () => number;
  /** Rooms looked at in one go. Each slice is one short write, so live drafts never wait on a sweep. */
  slice?: number;
}

interface RoomTable { table: "arena_rooms" | "mirror_rooms"; unstarted: string; unstartedRetentionMs: number }
const roomTables: readonly RoomTable[] = [
  { table: "arena_rooms", unstarted: "json_extract(state_json,'$.phase')='waiting'", unstartedRetentionMs: DAY_MS },
  { table: "mirror_rooms", unstarted: "json_extract(state_json,'$.guestName') IS NULL", unstartedRetentionMs: 3 * DAY_MS },
];

/**
 * Removes rooms nobody can come back to: drafts that never started after a day without a change, deck rooms nobody joined after 3 days, the rest after 30.
 * Rooms played before cleanup existed are kept, so introducing it never erases anyone's old drafts.
 */
export const createRoomCleanup = (options: RoomCleanupOptions) => {
  const now = options.now ?? Date.now;
  const slice = Math.max(1, options.slice ?? DEFAULT_SLICE);
  const db = new DatabaseSync(options.databasePath);
  db.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");
  db.exec("CREATE TABLE IF NOT EXISTS room_cleanup_meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);");
  db.exec(ARENA_RESULTS_TABLE);
  for (const { table } of roomTables) db.exec(`CREATE INDEX IF NOT EXISTS ${table}_updated ON ${table}(updated_at, id)`);
  db.prepare("INSERT OR IGNORE INTO room_cleanup_meta(key,value) VALUES('introduced_at',?)").run(now());
  const introducedAt = Number(db.prepare("SELECT value FROM room_cleanup_meta WHERE key='introduced_at'").get()?.value);
  // Rooms up to here were already seen to have started, so a sweep never reads them again until they turn 30 days old.
  const checked = new Map(roomTables.map(({ table }) => [table, { at: -1, id: "" }]));

  const sweepTable = ({ table, unstarted, unstartedRetentionMs }: RoomTable) => {
    const started = db.prepare(`DELETE FROM ${table} WHERE id IN (SELECT id FROM ${table} WHERE updated_at>=? AND updated_at<? ORDER BY updated_at,id LIMIT ?)`)
      .run(introducedAt, now() - STARTED_RETENTION_MS, slice);
    const cursor = checked.get(table)!;
    const rows = db.prepare(`SELECT id,updated_at,CASE WHEN json_valid(state_json) THEN ${unstarted} ELSE 0 END AS unstarted FROM ${table}
      WHERE (updated_at,id)>(?,?) AND updated_at<? ORDER BY updated_at,id LIMIT ?`)
      .all(cursor.at, cursor.id, now() - unstartedRetentionMs, slice) as Array<{ id: string; updated_at: number; unstarted: number }>;
    const last = rows.at(-1);
    let removed = Number(started.changes);
    const stale = rows.filter((row) => row.unstarted === 1);
    // The age check repeats inside the delete: a guest may have joined since the read.
    if (stale.length) removed += Number(db.prepare(`DELETE FROM ${table} WHERE id IN (SELECT value FROM json_each(?)) AND updated_at<?`)
      .run(JSON.stringify(stale.map((row) => row.id)), now() - unstartedRetentionMs).changes);
    if (last) checked.set(table, { at: last.updated_at, id: last.id });
    return { removed, more: Number(started.changes) === slice || rows.length === slice };
  };

  return {
    /** Handles one slice of each room table and says whether another is waiting. */
    sweepSlice: () => {
      const results = roomTables.map(sweepTable);
      db.prepare("DELETE FROM arena_results WHERE id IN (SELECT id FROM arena_results WHERE finished_at<? ORDER BY finished_at LIMIT ?)").run(now() - RESULT_RETENTION_MS, slice);
      return { removed: results.reduce((sum, result) => sum + result.removed, 0), more: results.some((result) => result.more) };
    },
    close: () => db.close(),
  };
};

/** Runs the cleanup shortly after startup and then hourly. Returns the function that stops it. */
export const startRoomCleanup = (options: RoomCleanupOptions): (() => void) => {
  if (options.databasePath === ":memory:") return () => {};
  const cleanup = createRoomCleanup(options);
  let timer: ReturnType<typeof setTimeout>;
  const later = (delay: number) => {
    timer = setTimeout(() => {
      let more = false;
      try { more = cleanup.sweepSlice().more; }
      catch (error) { console.error("Room cleanup failed; it will run again within the hour.", error); }
      later(more ? SLICE_GAP_MS : SWEEP_EVERY_MS);
    }, delay);
    timer.unref?.();
  };
  later(FIRST_SWEEP_MS);
  return () => { clearTimeout(timer); cleanup.close(); };
};
