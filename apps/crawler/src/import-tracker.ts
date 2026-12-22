/**
 * One-off: copies the battles the account tracker saved over the past months into the shared ledger.
 * Usage: node dist/import-tracker.js --arena PATH --ledger PATH. Running it twice adds nothing the second time.
 */
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { Ledger, type ApiBattle } from "@draft-royale/ledger";

const BATCH = 200;
export interface ImportResult { read: number; added: number; skipped: number }

export async function importTracker(arenaPath: string, ledgerPath: string): Promise<ImportResult> {
  if (!existsSync(arenaPath)) throw new Error(`No database at ${arenaPath}`);
  const arena = new DatabaseSync(arenaPath, { readOnly: true });
  const ledger = new Ledger(ledgerPath);
  const result: ImportResult = { read: 0, added: 0, skipped: 0 };
  try {
    const page = arena.prepare("SELECT rowid AS id, raw_json FROM tracker_battle_raw WHERE rowid>? ORDER BY rowid LIMIT ?");
    for (let after = 0; ;) {
      const rows = page.all(after, BATCH) as { id: number; raw_json: string }[];
      if (!rows.length) return result;
      const battles: ApiBattle[] = [];
      for (const row of rows) {
        try { battles.push(JSON.parse(row.raw_json) as ApiBattle); } catch { result.skipped += 1; }
      }
      result.read += rows.length;
      result.added += ledger.ingest(battles.filter((battle) => battle !== null && typeof battle === "object" && typeof battle.battleTime === "string")).added;
      after = rows.at(-1)!.id;
      // A crawler may be writing to the same ledger; leave it room between batches.
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  } finally { arena.close(); ledger.close(); }
}

const option = (name: string) => { const at = process.argv.indexOf(`--${name}`); return at < 0 ? undefined : process.argv[at + 1]; };
if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const arena = option("arena"); const ledger = option("ledger");
  if (!arena || !ledger) { console.error("Usage: import-tracker --arena PATH --ledger PATH"); process.exit(1); }
  console.log(JSON.stringify(await importTracker(arena, ledger)));
}
