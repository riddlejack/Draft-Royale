import { existsSync } from "node:fs";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { normalizeTag } from "./battle.js";

/**
 * A closed set of public battles from one stretch of time, written once by scripts/build-battle-archive.py.
 * One row per player holds all of their battles, so a whole history is a single read. Scores and names are not in it.
 */
export interface ArchivedBattle {
  /** Epoch milliseconds, on the same whole second the game's own log gives. */
  t: number;
  /** The game's internal mode name, such as "Ladder" or "Ranked1v1_NewArena". */
  mode: string;
  won: boolean;
  opponent: string;
  /** Card tokens in slot order, as in a deck key. */
  cards: string[]; opposing: string[];
  /** Average card level. */
  level: number; opposingLevel: number;
}

const FORMAT = 1;
const RECORD = 28;
const RETRY_MS = 30_000;
const ALPHABET = "0289PYLQGRJCUV";

/** A tag as a bijective base-14 number, which stays below 2^40 for every tag of up to ten characters. */
export function tagNumber(tag: string): number | null {
  const plain = normalizeTag(tag)?.slice(1);
  if (!plain || plain.length > 10) return null;
  let value = 0;
  for (const letter of plain) value = value * 14 + ALPHABET.indexOf(letter) + 1;
  return value;
}
export function numberTag(value: number): string {
  let out = "";
  for (let left = value; left > 0; left = Math.floor((left - 1) / 14)) out = ALPHABET[(left - 1) % 14] + out;
  return `#${out}`;
}

interface Open { db: DatabaseSync; read: StatementSync; modes: string[]; cards: string[] }

/** Opens the file when it is first needed and answers with nothing while the file or its disk is missing. */
export class Archive {
  private file: Open | null = null;
  private closedUntil = 0;
  private stopped = false;
  constructor(private readonly path: string | null, private readonly now: () => number = Date.now) {}

  private open(): Open | null {
    if (this.file) return this.file;
    if (this.stopped || !this.path || this.now() < this.closedUntil) return null;
    let db: DatabaseSync | null = null;
    try {
      if (!existsSync(this.path)) throw new Error("The battle archive is not there.");
      db = new DatabaseSync(this.path, { readOnly: true });
      const meta = new Map((db.prepare("SELECT key,value FROM meta").all() as { key: string; value: string }[]).map((row) => [row.key, JSON.parse(row.value) as unknown]));
      if (meta.get("format") !== FORMAT || meta.get("record") !== RECORD) throw new Error("The battle archive has another format.");
      return this.file = { db, read: db.prepare("SELECT battles FROM player WHERE id=?"), modes: meta.get("modes") as string[], cards: meta.get("cards") as string[] };
    } catch (error) {
      try { db?.close(); } catch { /* never opened */ }
      this.fail(error);
      return null;
    }
  }
  private fail(error: unknown) {
    console.error("Battle archive unavailable:", error instanceof Error ? error.message : error);
    this.closedUntil = this.now() + RETRY_MS;
    const broken = this.file; this.file = null;
    try { broken?.db.close(); } catch { /* already closed */ }
  }
  get available() { return this.open() !== null; }

  private read(tag: string, versus: string | null): ArchivedBattle[] {
    const id = tagNumber(tag); const wanted = versus === null ? null : tagNumber(versus);
    if (id === null || (versus !== null && wanted === null)) return [];
    const file = this.open();
    if (!file) return [];
    try {
      const row = file.read.get(id) as { battles: Uint8Array } | undefined;
      if (!row) return [];
      const bytes = Buffer.from(row.battles.buffer, row.battles.byteOffset, row.battles.byteLength);
      const deck = (at: number) => Array.from(bytes.subarray(at, at + 8), (number) => file.cards[number]!);
      const out: ArchivedBattle[] = [];
      for (let at = bytes.length - RECORD; at >= 0; at -= RECORD) {
        const opponent = bytes.readUIntLE(at + 4, 5);
        if (wanted !== null && opponent !== wanted) continue;
        const flags = bytes[at + 9]!;
        out.push({
          t: bytes.readUInt32LE(at) * 1000, mode: file.modes[flags >> 1] ?? "", won: (flags & 1) === 1, opponent: numberTag(opponent),
          cards: deck(at + 10), opposing: deck(at + 18), level: bytes[at + 26]! / 8, opposingLevel: bytes[at + 27]! / 8,
        });
      }
      return out;
    } catch (error) { this.fail(error); return []; }
  }
  /** Everything on file for one player, newest first. */
  history(tag: string): ArchivedBattle[] { return this.read(tag, null); }
  /** The battles two players had against each other, from a's side, newest first. */
  versus(a: string, b: string): ArchivedBattle[] { return this.read(a, b); }
  close() { this.stopped = true; const open = this.file; this.file = null; try { open?.db.close(); } catch { /* already closed */ } }
}

/** Writes a small file in the same format, for tests. The real one comes from scripts/build-battle-archive.py. */
export function writeArchive(path: string, battles: readonly { t: number; mode: string; winner: string; loser: string; winnerCards: readonly string[]; loserCards: readonly string[]; level?: number }[]): void {
  const cards = [...new Set(battles.flatMap((battle) => [...battle.winnerCards, ...battle.loserCards]))];
  const modes = [...new Set(battles.map((battle) => battle.mode))];
  const rows = new Map<number, Buffer[]>();
  for (const battle of [...battles].sort((a, b) => a.t - b.t)) for (const won of [true, false]) {
    const record = Buffer.alloc(RECORD); const levels = (battle.level ?? 14) * 8;
    const [me, other, mine, theirs] = won ? [battle.winner, battle.loser, battle.winnerCards, battle.loserCards] : [battle.loser, battle.winner, battle.loserCards, battle.winnerCards];
    record.writeUInt32LE(battle.t / 1000, 0); record.writeUIntLE(tagNumber(other)!, 4, 5); record[9] = modes.indexOf(battle.mode) * 2 + Number(won);
    [...mine, ...theirs].forEach((token, index) => { record[10 + index] = cards.indexOf(token); });
    record[26] = levels; record[27] = levels;
    const key = tagNumber(me)!;
    rows.set(key, [...rows.get(key) ?? [], record]);
  }
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID; CREATE TABLE player (id INTEGER PRIMARY KEY, battles BLOB NOT NULL)");
  for (const [key, value] of Object.entries({ format: FORMAT, record: RECORD, cards, modes })) db.prepare("INSERT INTO meta VALUES(?,?)").run(key, JSON.stringify(value));
  for (const [id, records] of [...rows].sort((a, b) => a[0] - b[0])) db.prepare("INSERT INTO player VALUES(?,?)").run(id, Buffer.concat(records));
  db.close();
}
