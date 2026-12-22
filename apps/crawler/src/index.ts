/**
 * Collects public battle logs so that history, rivalries and deck popularity exist before anyone signs up.
 * It slows down while the website says visitors are waiting: both use the same API key.
 * One request in three refreshes players whose turn has come; the rest reach players nobody has polled yet.
 */
import { readFileSync, statfsSync } from "node:fs";
import { dirname } from "node:path";
import { ClashApi, ClashApiError, Ledger, TIER, WEB_BUSY, tagPath, type ApiBattle, type PlayerRow } from "@draft-royale/ledger";

const env = (key: string) => process.env[key] ?? fileEnv[key];
const fileEnv: Record<string, string> = {};
if (process.env.DRAFT_ROYALE_TRACKER_ENV_PATH) {
  for (const line of readFileSync(process.env.DRAFT_ROYALE_TRACKER_ENV_PATH, "utf8").split("\n")) {
    const match = /^\s*([A-Z_]+)\s*=\s*"?([^"#]*)"?\s*$/.exec(line);
    if (match) fileEnv[match[1]!] = match[2]!.trim();
  }
}
const token = env("CLASH_ROYALE_API_TOKEN");
const path = env("DRAFT_ROYALE_LEDGER_PATH");
if (!token || !path) throw new Error("CLASH_ROYALE_API_TOKEN and DRAFT_ROYALE_LEDGER_PATH are required.");
const perSecond = Number(env("DRAFT_ROYALE_CRAWL_RATE") ?? 2.5);
const minFreeBytes = Number(env("DRAFT_ROYALE_MIN_FREE_GB") ?? 40) * 1e9;

const ledger = new Ledger(path);
const api = new ClashApi({ token, perSecond, baseUrl: env("CLASH_ROYALE_API_BASE_URL"), maxQueue: 50 });
const HOUR = 3_600_000;
/** The pace while visitors of the site wait for lookups with the same key. */
const YIELD_RATE = Math.min(0.5, perSecond);
let stopping = false;
const stats = { requests: 0, battles: 0, errors: 0 };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Ranked { items?: { tag: string; name?: string; clan?: { tag?: string } }[] }
interface Clans { items?: { tag: string; members?: number }[] }
interface Members { items?: { tag: string; name?: string; trophies?: number; lastSeen?: string }[] }

async function every(key: string, hours: number, work: () => Promise<void>) {
  if (Number(ledger.meta(key) ?? 0) > Date.now() - hours * HOUR) return;
  try { await work(); ledger.setMeta(key, String(Date.now())); } catch (error) { report(key, error); ledger.setMeta(key, String(Date.now() - (hours - 0.5) * HOUR)); }
}
function report(where: string, error: unknown) {
  stats.errors += 1;
  if (stats.errors < 20 || stats.errors % 100 === 0) console.error(new Date().toISOString(), where, error instanceof Error ? error.message : error);
}

async function seed() {
  await every("seed:events", 0.9, async () => ledger.setEvents(await api.get<{ eventTag: string; title?: string; description?: string }[]>("/events")));
  await every("seed:top", 6, async () => {
    const top = await api.get<Ranked>("/locations/global/pathoflegend/players?limit=1000");
    ledger.transaction(() => top.items?.forEach((item) => ledger.see(item.tag, { name: item.name, clan: item.clan?.tag, tier: TIER.top })));
  });
  await every("seed:season", 24 * 7, async () => {
    const now = new Date(); now.setUTCDate(1); now.setUTCMonth(now.getUTCMonth() - 1);
    const season = now.toISOString().slice(0, 7);
    const past = await api.get<Ranked>(`/locations/global/pathoflegend/${season}/rankings/players?limit=9999`);
    ledger.transaction(() => past.items?.forEach((item, index) => ledger.see(item.tag, { name: item.name, clan: item.clan?.tag, tier: index < 3000 ? TIER.top : TIER.known })));
  });
  // Clans from the countries where visitors are most likely to come from.
  await every("seed:clans", 24, async () => {
    for (const location of [57000249, 57000248, 57000047, 57000021, 57000166, 57000118, 57000094, 57000088, 57000120, 57000038, 57000153, 57000006]) {
      for (const minScore of [70_000, 50_000, 30_000]) {
        const clans = await api.get<Clans>(`/clans?locationId=${location}&minMembers=35&minScore=${minScore}&limit=200`).catch((error) => { report("clans", error); return {} as Clans; });
        ledger.transaction(() => clans.items?.forEach((clan) => ledger.run("INSERT INTO clan(tag,members) VALUES(?,?) ON CONFLICT DO UPDATE SET members=excluded.members", clan.tag, clan.members ?? null)));
      }
    }
  });
}

async function readClan(tag: string) {
  try {
    const members = await api.get<Members>(`/clans/${tagPath(tag)}/members`);
    const cutoff = Date.now() - 14 * 24 * HOUR;
    ledger.transaction(() => {
      members.items?.forEach((member) => {
        const active = !member.lastSeen || Date.parse(member.lastSeen.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d).*$/, "$1-$2-$3T$4:$5:$6Z")) > cutoff;
        ledger.see(member.tag, { name: member.name, clan: tag, trophies: member.trophies, tier: active ? TIER.known : TIER.seen });
      });
      ledger.run("UPDATE clan SET next_poll=? WHERE tag=?", Date.now() + 7 * 24 * HOUR, tag);
    });
  } catch (error) { report("clan", error); ledger.run("UPDATE clan SET next_poll=? WHERE tag=?", Date.now() + 24 * HOUR, tag); }
}

async function readPlayer(tag: string) {
  try {
    const log = await api.get<ApiBattle[]>(`/players/${tagPath(tag)}/battlelog`);
    const result = ledger.ingest(log);
    ledger.polled(tag, result);
    stats.battles += result.added;
  } catch (error) {
    const gone = error instanceof ClashApiError && error.status === 404;
    ledger.failed(tag, gone);
    if (!gone) report("player", error);
  }
}

const busy = new Set<string>();
const queue: (() => Promise<void>)[] = [];
/** Mixes the queues so that no one source of players can starve the others. */
function refill() {
  const claim = (rows: PlayerRow[]) => rows.filter((row) => !busy.has(row.tag)).map((row) => { busy.add(row.tag); return () => readPlayer(row.tag).finally(() => busy.delete(row.tag)); });
  const due = claim(ledger.due(60));
  const fresh = claim(ledger.unseen(20));
  const clans = ledger.all<{ tag: string }>("SELECT tag FROM clan WHERE next_poll<=? AND tag NOT IN (SELECT value FROM json_each(?)) ORDER BY tier, next_poll LIMIT 3", Date.now(), JSON.stringify([...busy]))
    .map(({ tag }) => { busy.add(tag); return () => readClan(tag).finally(() => busy.delete(tag)); });
  queue.push(...clans, ...due, ...fresh);
}
async function worker() {
  while (!stopping) {
    api.perSecond = Number(ledger.meta(WEB_BUSY) ?? 0) > Date.now() ? YIELD_RATE : perSecond;
    if (!queue.length) refill();
    const job = queue.shift();
    if (!job) { await sleep(5000); continue; }
    stats.requests += 1;
    await job();
  }
}

for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => { stopping = true; });
console.log(new Date().toISOString(), `crawling at ${perSecond}/s into ${path}`);
await seed();
const workers = Array.from({ length: 5 }, () => worker());
let minutes = 0;
while (!stopping) {
  await sleep(60_000);
  minutes += 1;
  const disk = statfsSync(dirname(path));
  if (disk.bavail * disk.bsize < minFreeBytes) { console.error("Stopping: the disk is nearly full."); stopping = true; break; }
  if (minutes % 10 === 0) console.log(new Date().toISOString(), JSON.stringify(stats), JSON.stringify(ledger.get("SELECT (SELECT max(id) FROM battle) battles, (SELECT max(id) FROM player) players")));
  if (minutes % 30 === 0) await seed();
}
await Promise.allSettled(workers);
ledger.close();
