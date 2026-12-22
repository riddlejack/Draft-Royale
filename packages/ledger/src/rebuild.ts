import { LAST_LEAGUE, modeBucket, TOP_LEAGUE_STEP, TOP_RATING, TOP_TROPHY_STEP } from "./battle.js";
import { PILOT_DAYS, type Ledger } from "./store.js";

const DAY = 86_400_000;
/** `stepBucket` for a battle b with seat s in bucket k. */
const STEP = `CASE WHEN k.bucket='ranked' AND b.league=${LAST_LEAGUE} AND s.trophies>=${TOP_RATING} THEN 'ranked:${TOP_LEAGUE_STEP}' WHEN k.bucket='ranked' AND b.league BETWEEN 1 AND ${LAST_LEAGUE} THEN 'ranked:'||b.league
      WHEN k.bucket='ladder' AND s.trophies>0 THEN 'ladder:'||min(${TOP_TROPHY_STEP},s.trophies/1000) END`;
export interface RebuiltDay { day: number; battles: number; pilots: number; /** How long the ledger was locked. */ lockedMs: number }

/**
 * Counts one day's decks, pilots and matchups again from the battles on record. The counting happens beside the
 * tables and only the swap holds the lock, so the crawler can keep writing. Doing it twice gives the same tables.
 */
export function rebuildDay(ledger: Ledger, day: number): RebuiltDay {
  const from = day * DAY; const to = from + DAY;
  const db = ledger.db;
  db.exec(`DROP TABLE IF EXISTS temp.kinds; DROP TABLE IF EXISTS temp.fact; DROP TABLE IF EXISTS temp.duel;
    CREATE TEMP TABLE kinds (type TEXT, chosen TEXT, mode INTEGER, bucket TEXT NOT NULL, PRIMARY KEY (type, chosen, mode));
    CREATE TEMP TABLE fact (bucket TEXT, deck INTEGER, pid INTEGER, step TEXT, n INTEGER, w INTEGER, d INTEGER, crowns INTEGER);
    CREATE TEMP TABLE duel (bucket TEXT, a INTEGER, b INTEGER, n INTEGER, w INTEGER);`);
  const learn = () => {
    for (const row of ledger.all<{ type: string; chosen: string; mode: number; name: string | null }>("SELECT DISTINCT b.type,b.chosen,b.mode,m.name FROM battle b LEFT JOIN mode m ON m.id=b.mode WHERE b.t>=? AND b.t<?", from, to)) {
      // The event tag is not on record, but only events are played as "trail" in modes named after friendlies.
      const bucket = modeBucket({ type: row.type, deckSelection: row.chosen || undefined, gameMode: { id: row.mode, name: row.name ?? "" }, eventTag: row.type === "trail" ? "#" : undefined });
      if (bucket) ledger.run("INSERT OR IGNORE INTO temp.kinds VALUES(?,?,?,?)", row.type, row.chosen, row.mode, bucket);
    }
  };
  const count = (after: number, last: number) => {
    ledger.run(`INSERT INTO temp.fact SELECT k.bucket,s.deck,s.pid,${STEP},count(*),sum(s.result>0),sum(s.result=0),sum(s.crowns)
      FROM battle b CROSS JOIN temp.kinds k ON k.type=b.type AND k.chosen=b.chosen AND k.mode=b.mode CROSS JOIN seat s ON s.battle=b.id
      WHERE b.t>=? AND b.t<? AND b.id>? AND b.id<=? AND s.deck IS NOT NULL GROUP BY 1,2,3,4`, from, to, after, last);
    ledger.run(`INSERT INTO temp.duel SELECT k.bucket,x.arch,y.arch,count(*),sum(s.result>0)
      FROM battle b CROSS JOIN temp.kinds k ON k.type=b.type AND k.chosen=b.chosen AND k.mode=b.mode CROSS JOIN seat s ON s.battle=b.id CROSS JOIN seat o ON o.battle=b.id AND o.side<>s.side
      JOIN deck x ON x.id=s.deck JOIN deck y ON y.id=o.deck
      WHERE b.t>=? AND b.t<? AND b.id>? AND b.id<=? AND (SELECT count(*) FROM seat a WHERE a.battle=b.id)=2 GROUP BY 1,2,3`, from, to, after, last);
  };
  const newest = () => ledger.get<{ id: number | null }>("SELECT max(id) id FROM battle")?.id ?? 0;
  learn();
  const seen = newest();
  count(0, seen);
  let started = 0;
  const pilots = ledger.transaction(() => {
    started = Date.now();
    // Whatever was stored while counting.
    const last = newest();
    if (last > seen) { learn(); count(seen, last); }
    for (const table of ["deck_day", "deck_pilot", "matchup_day"]) ledger.run(`DELETE FROM ${table} WHERE day=?`, day);
    ledger.run("INSERT INTO deck_day(day,bucket,deck,n,w,d,crowns) SELECT ?,bucket,deck,sum(n),sum(w),sum(d),sum(crowns) FROM temp.fact GROUP BY bucket,deck", day);
    ledger.run("INSERT INTO matchup_day(day,bucket,a,b,n,w) SELECT ?,bucket,a,b,sum(n),sum(w) FROM temp.duel GROUP BY bucket,a,b", day);
    const { changes } = ledger.run("INSERT INTO deck_pilot(day,bucket,deck,pid,n,w) SELECT ?,bucket,deck,pid,sum(n),sum(w)+sum(d)/2.0 FROM temp.fact GROUP BY bucket,deck,pid", day);
    const steps = ledger.run("INSERT INTO deck_pilot(day,bucket,deck,pid,n,w) SELECT ?,step,deck,pid,sum(n),sum(w)+sum(d)/2.0 FROM temp.fact WHERE step IS NOT NULL GROUP BY step,deck,pid", day);
    return Number(changes) + Number(steps.changes);
  });
  const lockedMs = Date.now() - started;
  const battles = ledger.get<{ n: number }>("SELECT count(*) n FROM battle WHERE t>=? AND t<?", from, to)!.n;
  db.exec("DROP TABLE temp.kinds; DROP TABLE temp.fact; DROP TABLE temp.duel;");
  return { day, battles, pilots, lockedMs };
}

/** Every day the shelves can look back on, newest first. Safe to repeat, and safe while the crawler writes. */
export function* rebuildPilots(ledger: Ledger, now = Date.now()): Generator<RebuiltDay> {
  const today = Math.floor(now / DAY);
  for (let age = 0; age < PILOT_DAYS; age += 1) yield rebuildDay(ledger, today - age);
}
