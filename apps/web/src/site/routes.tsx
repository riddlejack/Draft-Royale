import { lazy, type ComponentType } from "react";
import { match } from "./router";
import { Empty } from "./ui";

type Page = ComponentType<Record<string, string>>;
/** `file` is the module under pages/. The server uses it to send a page's own scripts and styles along with the page. */
interface Route { pattern: string; file: string; title: string; load: () => Promise<{ default: Page }> }
const route = (pattern: string, file: string, title: string, load: Route["load"]): Route => ({ pattern, file, title, load });
const decks = () => import("./pages/DecksPage"); const player = () => import("./pages/PlayerPage"); const draft = () => import("./pages/DraftPage");
const routes = [
  route("/", "HomePage", "Draft Royale", () => import("./pages/HomePage")),
  route("/decks", "DecksPage", "Decks", decks),
  route("/decks/:shelf", "DecksPage", "Decks", decks),
  route("/deck/:token", "DeckPage", "Deck", () => import("./pages/DeckPage")),
  route("/build", "BuildPage", "Deck builder", () => import("./pages/BuildPage")),
  route("/build/duel", "DuelPage", "Duel builder", () => import("./pages/DuelPage")),
  route("/roulette", "RoulettePage", "Deck roulette", () => import("./pages/RoulettePage")),
  route("/p/:tag", "PlayerPage", "Player", player),
  route("/p/:tag/:tab", "PlayerPage", "Player", player),
  route("/vs/:a/:b", "VersusPage", "Rivalry", () => import("./pages/VersusPage")),
  route("/draft", "DraftPage", "Draft with friends", draft),
  route("/draft/:code", "DraftPage", "Draft with friends", draft),
  route("/mirror", "MirrorPage", "Same-deck battle", () => import("./pages/MirrorPage")),
  route("/saved", "SavedPage", "Saved decks", () => import("./pages/SavedPage")),
  route("/privacy", "PrivacyPage", "Privacy", () => import("./pages/PrivacyPage")),
  route("/me", "MePage", "Me", () => import("./pages/MePage")),
];
export function findRoute(path: string) {
  for (const entry of routes) { const params = match(entry.pattern, path); if (params) return { ...entry, params }; }
  return null;
}

const loaded = new Map<string, Page>(); const used = new Map<string, Page>();
const load = async ({ file, load: get }: Route) => { if (!loaded.has(file)) loaded.set(file, (await get()).default); };
export const loadPage = async (path: string) => { const found = findRoute(path); if (found) await load(found); };
const DidNotLoad: Page = () => <main className="page"><Empty title="This page did not load"><button className="btn" onClick={() => window.location.reload()}>Try again</button></Empty></main>;

let ahead = 0;
/** True while code nobody asked for yet is loading. If that fails, the page in use must not be reloaded for it. */
export const isLoadingAhead = () => ahead > 0;
export async function loadAhead(path: string) { ahead += 1; try { await loadPage(path); } catch { /* It is asked for again when it is needed. */ } finally { ahead -= 1; } }
const RELOAD_AGAIN_MS = 60_000;
/** A release removes the old files, so a page left open reloads once instead of failing to open the next screen. */
export function reloadOnce(): boolean {
  try { if (Math.abs(Date.now() - Number(sessionStorage.getItem("reloaded") ?? 0)) < RELOAD_AGAIN_MS) return false; sessionStorage.setItem("reloaded", String(Date.now())); } catch { return false; }
  window.location.reload();
  return true;
}
export const loadEveryPage = () => Promise.all(routes.map(load));
/** A page that is here already renders at once, without a moment of skeleton. The answer stays the same, because a different component would start the page over. */
export function pageOf(entry: Route): Page {
  const known = used.get(entry.file) ?? loaded.get(entry.file) ?? lazy(async () => {
    try { await load(entry); } catch { return reloadOnce() ? new Promise<never>(() => undefined) : { default: DidNotLoad }; }
    return { default: loaded.get(entry.file)! };
  });
  used.set(entry.file, known);
  return known;
}
