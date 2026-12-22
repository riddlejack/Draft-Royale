/**
 * Counts the last 31 days of decks again from the battles on record, by player, league and trophies, so that shelves can tell a popular deck from one person's streak and one league from another.
 * Usage: node dist/rebuild-pilots.js --ledger PATH. Run it once after an update that needs it; running it again changes nothing.
 */
import { existsSync } from "node:fs";
import { Ledger, rebuildPilots } from "@draft-royale/ledger";

const at = process.argv.indexOf("--ledger");
const path = at > 0 ? process.argv[at + 1] : process.env.DRAFT_ROYALE_LEDGER_PATH;
if (!path || !existsSync(path)) { console.error("Usage: node dist/rebuild-pilots.js --ledger PATH"); process.exit(1); }
const ledger = new Ledger(path, { busyMs: 30_000 });
const started = Date.now(); let battles = 0; let longest = 0;
for (const day of rebuildPilots(ledger)) {
  battles += day.battles; longest = Math.max(longest, day.lockedMs);
  if (day.battles) console.log(new Date(day.day * 86_400_000).toISOString().slice(0, 10), `${day.battles} battles, ${day.pilots} rows`);
  // Leaves room for the crawler and the site between days.
  await new Promise((resolve) => setTimeout(resolve, 100));
}
console.log(`Done in ${((Date.now() - started) / 1000).toFixed(1)} s: ${battles} battles, ledger locked for at most ${longest} ms at a time.`);
ledger.close();
