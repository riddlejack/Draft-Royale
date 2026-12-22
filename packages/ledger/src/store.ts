import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import { ARCHETYPES, archetypeIndex } from "./archetype.js";
import { battleScore, battleTimeMs, deckOf, gameLevel, modeBucket, normalizeTag, plainName, stepBucket, tokenId, type ApiBattle, type ApiSeat } from "./battle.js";

const DAY = 86_400_000;
const SCHEMA = `
CREATE TABLE IF NOT EXISTS player (
  id INTEGER PRIMARY KEY, tag TEXT NOT NULL UNIQUE, name TEXT, clan TEXT, trophies INTEGER,
  tier INTEGER NOT NULL DEFAULT 3, next_poll INTEGER NOT NULL DEFAULT 0, polled_at INTEGER, newest INTEGER, fails INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS player_due ON player(tier, next_poll);
CREATE INDEX IF NOT EXISTS player_name ON player(name COLLATE NOCASE, trophies);
CREATE TABLE IF NOT EXISTS mode (id INTEGER PRIMARY KEY, name TEXT NOT NULL, bucket TEXT, last_seen INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS event (tag TEXT PRIMARY KEY, title TEXT, description TEXT, mode INTEGER, live INTEGER NOT NULL DEFAULT 0, last_seen INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS event_mode ON event(mode, last_seen);
CREATE TABLE IF NOT EXISTS deck (id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, cards TEXT NOT NULL, arch INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS battle (
  id INTEGER PRIMARY KEY, t INTEGER NOT NULL, lo INTEGER NOT NULL, hi INTEGER NOT NULL, mode INTEGER NOT NULL,
  type TEXT NOT NULL, chosen TEXT NOT NULL, league INTEGER, UNIQUE (t, lo, hi)
);
CREATE TABLE IF NOT EXISTS seat (
  pid INTEGER NOT NULL, battle INTEGER NOT NULL, side INTEGER NOT NULL, result INTEGER NOT NULL, crowns INTEGER NOT NULL,
  deck INTEGER, level REAL, trophies INTEGER, change INTEGER, leaked REAL, PRIMARY KEY (pid, battle)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS seat_battle ON seat(battle);
CREATE TABLE IF NOT EXISTS deck_day (
  day INTEGER NOT NULL, bucket TEXT NOT NULL, deck INTEGER NOT NULL, n INTEGER NOT NULL, w INTEGER NOT NULL, d INTEGER NOT NULL,
  crowns INTEGER NOT NULL, PRIMARY KEY (day, bucket, deck)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS deck_pilot (
  day INTEGER NOT NULL, bucket TEXT NOT NULL, deck INTEGER NOT NULL, pid INTEGER NOT NULL, n INTEGER NOT NULL, w REAL NOT NULL,
  PRIMARY KEY (day, bucket, deck, pid)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS card_day (
  day INTEGER NOT NULL, bucket TEXT NOT NULL, token TEXT NOT NULL, n INTEGER NOT NULL, w INTEGER NOT NULL, PRIMARY KEY (day, bucket, token)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS matchup_day (
  day INTEGER NOT NULL, bucket TEXT NOT NULL, a INTEGER NOT NULL, b INTEGER NOT NULL, n INTEGER NOT NULL, w INTEGER NOT NULL,
  PRIMARY KEY (day, bucket, a, b)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS friendly_day (
  day INTEGER NOT NULL, mode INTEGER NOT NULL, own INTEGER NOT NULL, duo INTEGER NOT NULL, n INTEGER NOT NULL, last INTEGER NOT NULL,
  PRIMARY KEY (day, mode, own, duo)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS clan (tag TEXT PRIMARY KEY, next_poll INTEGER NOT NULL DEFAULT 0, members INTEGER, tier INTEGER NOT NULL DEFAULT 1);
CREATE INDEX IF NOT EXISTS clan_due ON clan(next_poll);
CREATE TABLE IF NOT EXISTS clan_name (tag TEXT PRIMARY KEY, name TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

/** Lower tiers are refreshed first. */
export const TIER = { visited: 0, top: 1, known: 2, seen: 3, gone: 9 } as const;

/** Days that who-played-what is kept for. Shelves look back 30 at most. */
export const PILOT_DAYS = 31;
const PRUNE_ROWS = 2000;

export interface IngestResult { battles: number; added: number; newest: number | null }
export interface PlayerRow { id: number; tag: string; name: string | null; clan: string | null; trophies: number | null; tier: number; next_poll: number; polled_at: number | null; newest: number | null; fails: number }

export class Ledger {
  readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  private readonly clanNames = new Map<string, string>();
  /** The newest day any battle was played, and the last one old pilot rows were cleared for. */
  private newestDay: number | null = null;
  private prunedDay = 0;

  constructor(path: string, options: { readOnly?: boolean; busyMs?: number } = {}) {
    this.db = new DatabaseSync(path, { readOnly: options.readOnly ?? false });
    this.db.exec(`PRAGMA busy_timeout=${options.busyMs ?? 5000}`);
    if (!options.readOnly) {
      this.db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA journal_size_limit=67108864;");
      this.db.exec(SCHEMA);
      this.renameDecks();
      this.plainNames();
    }
    this.db.exec("PRAGMA cache_size=-65536; PRAGMA temp_store=MEMORY;");
  }
  /** Decks stored before a win condition was known keep "Other" for ever unless they are looked at once more. */
  private renameDecks() {
    const version = String(ARCHETYPES.length);
    if (this.meta("archetypes") === version) return;
    this.transaction(() => {
      for (const deck of this.all<{ id: number; cards: string }>("SELECT id,cards FROM deck WHERE arch=?", ARCHETYPES.indexOf("Other"))) {
        const arch = archetypeIndex(deck.cards.split("-").map(tokenId));
        if (ARCHETYPES[arch] !== "Other") this.run("UPDATE deck SET arch=? WHERE id=?", arch, deck.id);
      }
      this.setMeta("archetypes", version);
    });
  }
  /** Names stored before colour codes were taken out. */
  private plainNames() {
    if (this.meta("plain-names")) return;
    this.transaction(() => {
      for (const [table, key] of [["player", "id"], ["clan_name", "tag"]] as const) for (const row of this.all<{ key: string | number; name: string }>(`SELECT ${key} key,name FROM ${table} WHERE name LIKE '%<c%' OR name LIKE '%</%'`)) {
        const name = plainName(row.name);
        if (name !== row.name) this.run(`UPDATE ${table} SET name=? WHERE ${key}=?`, name || (table === "player" ? null : row.key), row.key);
      }
      this.setMeta("plain-names", "1");
    });
  }
  close() { this.statements.clear(); this.db.close(); }

  private prepared(sql: string) {
    let statement = this.statements.get(sql);
    if (!statement) this.statements.set(sql, statement = this.db.prepare(sql));
    return statement;
  }
  all<T>(sql: string, ...args: SQLInputValue[]) { return this.prepared(sql).all(...args) as T[]; }
  get<T>(sql: string, ...args: SQLInputValue[]) { return this.prepared(sql).get(...args) as T | undefined; }
  run(sql: string, ...args: SQLInputValue[]) { return this.prepared(sql).run(...args); }
  transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try { const result = work(); this.db.exec("COMMIT"); return result; } catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }

  player(tag: string) { return this.get<PlayerRow>("SELECT * FROM player WHERE tag=?", tag); }

  /** Remembers a player, keeping the best (lowest) tier and the freshest name. */
  see(tag: string, facts: { name?: string | null; clan?: string | null; trophies?: number | null; tier?: number; pollNow?: boolean } = {}): number {
    const row = this.get<{ id: number }>(`INSERT INTO player(tag,name,clan,trophies,tier,next_poll) VALUES(?,?,?,?,?,0)
      ON CONFLICT(tag) DO UPDATE SET name=coalesce(excluded.name,name), clan=coalesce(excluded.clan,clan),
        trophies=coalesce(excluded.trophies,trophies), tier=CASE WHEN tier=9 THEN 9 ELSE min(tier,excluded.tier) END RETURNING id`,
    tag, plainName(facts.name ?? "") || null, facts.clan ?? null, facts.trophies ?? null, facts.tier ?? TIER.seen)!;
    if (facts.pollNow) this.run("UPDATE player SET next_poll=0 WHERE id=?", row.id);
    return row.id;
  }

  /** Clan names arrive with every battle, so only new or changed ones are written. */
  nameClan(tag: string | undefined, coloured: string | undefined) {
    const name = plainName(coloured ?? "");
    if (!tag || !name || this.clanNames.get(tag) === name) return;
    this.run("INSERT INTO clan_name VALUES(?,?) ON CONFLICT(tag) DO UPDATE SET name=excluded.name WHERE name<>excluded.name", tag, name);
    if (this.clanNames.size > 50_000) this.clanNames.clear();
    this.clanNames.set(tag, name);
  }

  private deckId(seat: ApiSeat): { id: number; arch: number; tokens: string[] } | null {
    const deck = deckOf(seat.cards);
    if (!deck) return null;
    const known = this.get<{ id: number; arch: number }>("SELECT id, arch FROM deck WHERE key=?", deck.key);
    if (known) return { ...known, tokens: deck.cards };
    const arch = archetypeIndex(deck.cards.map(tokenId));
    const id = Number(this.run("INSERT INTO deck(key,cards,arch) VALUES(?,?,?)", deck.key, deck.cards.join("-"), arch).lastInsertRowid);
    return { id, arch, tokens: deck.cards };
  }

  /** Adds one game to who played what. A draw is half a win. */
  private fly(day: number, bucket: string, deck: number, pid: number, points: number) {
    if (day <= this.newestDay! - PILOT_DAYS) return;
    this.run("INSERT INTO deck_pilot VALUES(?,?,?,?,1,?) ON CONFLICT DO UPDATE SET n=n+1,w=w+excluded.w", day, bucket, deck, pid, points);
  }
  /** Clears old pilot rows a little at a time, so no single write takes long. */
  private prune() {
    const day = this.newestDay;
    if (day === null || this.prunedDay === day) return;
    const { changes } = this.run("DELETE FROM deck_pilot WHERE (day,bucket,deck,pid) IN (SELECT day,bucket,deck,pid FROM deck_pilot WHERE day<=? LIMIT ?)", day - PILOT_DAYS, PRUNE_ROWS);
    if (Number(changes) < PRUNE_ROWS) this.prunedDay = day;
  }

  /** Stores each battle once, however many of its players are polled, and credits both sides' decks. */
  ingest(battles: ApiBattle[]): IngestResult {
    return this.transaction(() => {
      let added = 0;
      let newest: number | null = null;
      this.newestDay = Math.max(this.newestDay ?? this.get<{ day: number | null }>("SELECT max(day) day FROM deck_pilot")?.day ?? 0, ...battles.map((battle) => Math.floor(battleTimeMs(battle.battleTime) / DAY) || 0));
      for (const battle of battles) {
        const t = battleTimeMs(battle.battleTime);
        const sides = [battle.team ?? [], battle.opponent ?? []];
        if (!Number.isFinite(t) || !sides[0]!.length || !sides[1]!.length) continue;
        newest = Math.max(newest ?? 0, t);
        const seats = sides.flatMap((side, index) => side.map((seat) => ({ seat, side: index, tag: normalizeTag(seat.tag ?? "") })));
        if (seats.some((entry) => !entry.tag) || new Set(seats.map((entry) => entry.tag)).size !== seats.length) continue;
        // Ranked battles report a rating in the same field, which is not a trophy count.
        const onLadder = /^Ladder/i.test(battle.gameMode?.name ?? "") || battle.type === "PvP";
        const placed = seats.map((entry) => ({ ...entry, pid: this.see(entry.tag!, { name: entry.seat.name, clan: entry.seat.clan?.tag, trophies: onLadder ? entry.seat.startingTrophies : null }) }));
        seats.forEach(({ seat }) => this.nameClan(seat.clan?.tag, seat.clan?.name));
        const pids = placed.map((entry) => entry.pid);
        const mode = battle.gameMode?.id ?? 0;
        const inserted = this.get<{ id: number }>("INSERT INTO battle(t,lo,hi,mode,type,chosen,league) VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING id",
          t, Math.min(...pids), Math.max(...pids), mode, battle.type ?? "", battle.deckSelection ?? "", battle.leagueNumber ?? null);
        if (!inserted) continue;
        added += 1;
        const bucket = modeBucket(battle);
        if (mode) this.run("INSERT INTO mode(id,name,bucket,last_seen) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET last_seen=max(last_seen,excluded.last_seen), bucket=coalesce(excluded.bucket,bucket)", mode, battle.gameMode?.name ?? String(mode), bucket, t);
        if (mode && battle.eventTag) this.run("INSERT INTO event(tag,mode,last_seen) VALUES(?,?,?) ON CONFLICT(tag) DO UPDATE SET mode=excluded.mode, last_seen=max(last_seen,excluded.last_seen)", battle.eventTag, mode, t);
        const crowns = battleScore(battle);
        const day = Math.floor(t / DAY);
        // Which friendly modes are open, and whether players bring their own decks, can only be learned from what people play.
        if (mode && /^(friendly|clanMate)/.test(battle.type ?? "") && !battle.eventTag) this.run("INSERT INTO friendly_day VALUES(?,?,?,?,1,?) ON CONFLICT DO UPDATE SET n=n+1, last=max(last,excluded.last)",
          day, mode, battle.deckSelection === "collection" ? 1 : 0, sides[0]!.length > 1 ? 1 : 0, t);
        const decks = placed.map((entry) => this.deckId(entry.seat));
        placed.forEach((entry, index) => {
          const own = crowns[entry.side]!;
          const result = Math.sign(own - crowns[1 - entry.side]!);
          const cards = entry.seat.cards ?? [];
          const deck = decks[index]!;
          this.run("INSERT OR IGNORE INTO seat(pid,battle,side,result,crowns,deck,level,trophies,change,leaked) VALUES(?,?,?,?,?,?,?,?,?,?)",
            entry.pid, inserted.id, entry.side, result, own, deck?.id ?? null,
            cards.length ? Math.round(cards.reduce((sum, card) => sum + gameLevel(card), 0) / cards.length * 100) / 100 : null,
            entry.seat.startingTrophies ?? null, entry.seat.trophyChange ?? null, entry.seat.elixirLeaked ?? null);
          if (!bucket || !deck) return;
          const win = result > 0 ? 1 : 0;
          const step = stepBucket(bucket, { league: battle.leagueNumber, trophies: entry.seat.startingTrophies });
          for (const name of step ? [bucket, step] : [bucket]) this.fly(day, name, deck.id, entry.pid, (result + 1) / 2);
          this.run("INSERT INTO deck_day VALUES(?,?,?,1,?,?,?) ON CONFLICT DO UPDATE SET n=n+1,w=w+excluded.w,d=d+excluded.d,crowns=crowns+excluded.crowns", day, bucket, deck.id, win, result === 0 ? 1 : 0, own);
          for (const token of deck.tokens) this.run("INSERT INTO card_day VALUES(?,?,?,1,?) ON CONFLICT DO UPDATE SET n=n+1,w=w+excluded.w", day, bucket, token, win);
          const rival = placed.findIndex((other) => other.side !== entry.side);
          if (placed.length === 2 && decks[rival]) this.run("INSERT INTO matchup_day VALUES(?,?,?,?,1,?) ON CONFLICT DO UPDATE SET n=n+1,w=w+excluded.w", day, bucket, deck.arch, decks[rival]!.arch, win);
        });
      }
      this.prune();
      return { battles: battles.length, added, newest };
    });
  }

  /** Schedules the next look so that an active player's 30-battle window is not missed and a quiet one costs little. */
  polled(tag: string, result: IngestResult, now = Date.now()) {
    const row = this.player(tag);
    if (!row) return;
    const elapsed = row.polled_at ? now - row.polled_at : 0;
    // `newest` stays put when nothing was played; battles already seen through opponents still count as activity.
    const active = result.newest !== null && result.newest > (row.newest ?? 0);
    const hours = !row.polled_at ? 24 : active ? Math.min(72, Math.max(2, elapsed / 3_600_000 * (result.added > 18 ? 0.5 : result.added > 8 ? 1 : 1.6))) : Math.min(24 * 21, elapsed / 3_600_000 * 2.5 + 6);
    const cap = row.tier === TIER.visited ? 6 : row.tier === TIER.top ? 24 : 24 * 21;
    this.run("UPDATE player SET polled_at=?, newest=coalesce(?,newest), next_poll=?, fails=0 WHERE id=?", now, result.newest, now + Math.min(hours, cap) * 3_600_000, row.id);
  }
  failed(tag: string, gone: boolean, now = Date.now()) {
    if (gone) this.run("UPDATE player SET tier=9, next_poll=? WHERE tag=?", now + 365 * DAY, tag);
    else this.run("UPDATE player SET fails=fails+1, next_poll=? + 600000 * min(fails+1,50) WHERE tag=?", now, tag);
  }
  /** Players whose turn it is: people who visited the site, then the top of the ladder, then everyone else. */
  due(limit: number, now = Date.now()) {
    const out: PlayerRow[] = [];
    for (const tier of [TIER.visited, TIER.top, TIER.known]) {
      if (out.length < limit) out.push(...this.all<PlayerRow>("SELECT * FROM player WHERE tier=? AND next_poll<=? ORDER BY next_poll LIMIT ?", tier, now, limit - out.length));
    }
    return out;
  }
  unseen(limit: number, now = Date.now()) {
    return this.all<PlayerRow>("SELECT * FROM player WHERE tier=3 AND next_poll<=? ORDER BY next_poll LIMIT ?", now, limit);
  }
  /** The live event list names the modes; battles say which mode each event tag is. */
  setEvents(events: { eventTag: string; title?: string | null; description?: string | null }[]) {
    this.transaction(() => {
      this.run("UPDATE event SET live=0");
      for (const event of events) this.run("INSERT INTO event(tag,title,description,live,last_seen) VALUES(?,?,?,1,?) ON CONFLICT(tag) DO UPDATE SET title=excluded.title, description=excluded.description, live=1",
        event.eventTag, event.title ?? null, event.description ?? null, 0);
    });
  }
  meta(key: string) { return this.get<{ value: string }>("SELECT value FROM meta WHERE key=?", key)?.value ?? null; }
  setMeta(key: string, value: string) { this.run("INSERT INTO meta VALUES(?,?) ON CONFLICT DO UPDATE SET value=excluded.value", key, value); }
}
