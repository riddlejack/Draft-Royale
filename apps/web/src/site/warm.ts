import { getJson, peek } from "./api";
import { readMe } from "./me";
import { match, onPrepare, tagPath } from "./router";
import { findRoute, loadAhead } from "./routes";
import { startWorker } from "./offline";

/** The answers a page opens with. A missing entry only costs a moment later on. */
function needs(path: string): string[] {
  const me = readMe(); const mine = me ? [`/api/players/${tagPath(me.tag)}`] : [];
  if (path === "/" || path === "/draft") return ["/api/site/home", ...mine];
  if (path === "/decks") return ["/api/site/home", ...me ? mine : ["/api/site/decks/ranked"]];
  if (path === "/build" || path === "/roulette") return ["/api/site/home", ...mine];
  const shelf = match("/decks/:shelf", path)?.shelf; if (shelf) return ["/api/site/home", ...mine, ...shelf === "for-you" || shelf === "duel" ? [] : [`/api/site/decks/${encodeURIComponent(shelf)}`]];
  const deck = match("/deck/:token", path)?.token; if (deck) return [`/api/site/deck/${encodeURIComponent(deck)}`];
  const tag = (match("/p/:tag", path) ?? match("/p/:tag/:tab", path))?.tag; if (tag) return [`/api/players/${tagPath(tag)}`];
  const pair = match("/vs/:a/:b", path); if (pair) return [`/api/players/${tagPath(pair.a!)}/vs/${tagPath(pair.b!)}`];
  return [];
}
const saver = () => Boolean((navigator as { connection?: { saveData?: boolean } }).connection?.saveData);
/** Gets a page's code under way, and its answers too once a link is pressed. A mouse passes over many players, and each could cost a request to the game. */
export function prefetch(to: string, sure = true) {
  const path = to.replace(/[?#].*$/, "");
  if (!findRoute(path)) return;
  void loadAhead(path);
  if (sure) for (const url of needs(path)) void getJson(url).catch(() => undefined);
}

const idle = () => new Promise<void>((done) => { if ("requestIdleCallback" in window) requestIdleCallback(() => done(), { timeout: 3000 }); else setTimeout(done, 300); });
const TABS = ["/decks", "/draft", "/", "/build", "/roulette", "/deck/x"];
/** Once the page is up and quiet: the pages people go to next, one at a time, and then the offline copy. */
export async function warmUp() {
  onPrepare(prefetch);
  if (document.readyState !== "complete") await new Promise((done) => { window.addEventListener("load", done, { once: true }); });
  const me = readMe(); const own = me ? [`/p/${tagPath(me.tag)}`] : ["/me", "/p/x"];
  if (!saver()) for (const path of [...TABS, ...own]) {
    await idle(); await loadAhead(path);
    if (!path.endsWith("/x")) for (const url of needs(path)) if (peek(url) === undefined) void getJson(url).catch(() => undefined);
  }
  await idle(); await startWorker(() => { const now = readMe(); return now ? [`/p/${tagPath(now.tag)}`] : []; });
}
