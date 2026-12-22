import { DatabaseSync } from "node:sqlite";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import type { ApiProfile } from "./players.js";

const SHAPE = 1;
/** The last good profile of everyone who was looked up, so that they show at once after a restart or while the game's API is down. */
export class ProfileStore {
  private db: DatabaseSync | null = null;
  private written = 0;
  /** `limit` players at about 1.5 KB each; the ones looked up longest ago go first. */
  constructor(path: string | null, private readonly limit = 30_000) {
    if (!path) return;
    try {
      this.db = new DatabaseSync(path);
      this.db.exec(`PRAGMA busy_timeout=40; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA journal_size_limit=4194304;
        CREATE TABLE IF NOT EXISTS profile (tag TEXT PRIMARY KEY, at INTEGER NOT NULL, shape INTEGER NOT NULL, body BLOB NOT NULL);
        CREATE INDEX IF NOT EXISTS profile_at ON profile(at);`);
      this.trim();
    } catch (error) { this.fail(error); }
  }
  private fail(error: unknown) {
    console.error("Saved profiles unavailable:", error instanceof Error ? error.message : error);
    this.close();
  }
  /** A single failure, such as a lock, only costs the copy. */
  private attempt<T>(work: (db: DatabaseSync) => T): T | null {
    if (!this.db) return null;
    try { return work(this.db); } catch (error) { if (!/locked|busy/i.test(error instanceof Error ? error.message : "")) this.fail(error); return null; }
  }
  private trim() { this.db?.prepare("DELETE FROM profile WHERE tag IN (SELECT tag FROM profile ORDER BY at DESC LIMIT -1 OFFSET ?)").run(this.limit); }
  get(tag: string): { value: ApiProfile; at: number } | null {
    return this.attempt((db) => {
      const row = db.prepare("SELECT at,body FROM profile WHERE tag=? AND shape=?").get(tag, SHAPE) as { at: number; body: Uint8Array } | undefined;
      return row ? { at: row.at, value: JSON.parse(inflateRawSync(row.body).toString()) as ApiProfile } : null;
    });
  }
  set(tag: string, value: ApiProfile, at: number) {
    this.attempt((db) => {
      db.prepare("INSERT INTO profile VALUES(?,?,?,?) ON CONFLICT(tag) DO UPDATE SET at=excluded.at,shape=excluded.shape,body=excluded.body").run(tag, at, SHAPE, deflateRawSync(JSON.stringify(value)));
      if ((this.written += 1) % 200 === 0) this.trim();
    });
  }
  delete(tag: string) { this.attempt((db) => db.prepare("DELETE FROM profile WHERE tag=?").run(tag)); }
  close() { const open = this.db; this.db = null; try { open?.close(); } catch { /* already closed */ } }
}
