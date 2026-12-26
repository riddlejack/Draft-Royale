import { parseDeckKey } from "@draft-royale/shared";
import { normalizeTag } from "@draft-royale/ledger";
import { SiteError, type SiteService } from "../site/index.js";
import { isResultId, type Drafts } from "./drafts.js";
import { headline, percent, score, type Scenes } from "./scenes.js";
import { cleanText } from "./text.js";

/** What a link says about itself before anyone opens it. */
export interface PageMeta { status: 200 | 404; title: string; description: string; /** Path of the page's one true address. */ path: string; image: string; alt: string }
export interface PageDeps { site: SiteService; scenes: Scenes; drafts: Drafts; /** False when this visitor may not cause another request to the game. */ mayLookUp: (tag: string, log?: boolean) => boolean }

const HOME: PageMeta = { status: 200, title: "Draft Royale", description: "Clash Royale drafts, decks and rivalries", path: "/", image: "/og/home.png", alt: "Draft Royale" };
const page = (path: string, title: string, description: string, image = HOME.image): PageMeta => ({ status: 200, title: `${title} · Draft Royale`, description, path, image, alt: title });
const FIXED: Record<string, PageMeta> = {
  "/": HOME,
  "/decks": page("/decks", "Decks", "Ranked, Trophy Road, classics and 20-win decks", "/og/decks/ranked.png"),
  "/decks/for-you": page("/decks/for-you", "Decks for you", "Clash Royale decks for your card levels", "/og/decks/ranked.png"),
  "/decks/duel": page("/decks/duel", "Duel set", "Four decks, no card twice", "/og/decks/ranked.png"),
  "/build": page("/build", "Deck builder", "Clash Royale decks, card by card"),
  "/build/duel": page("/build/duel", "Duel builder", "Four Clash Royale decks, no card twice"),
  "/roulette": page("/roulette", "Deck roulette", "Random Clash Royale decks", "/og/roulette.png"),
  "/draft": page("/draft", "Draft with friends", "Mega, Triple, Classic, Ban, Steal and Sabotage drafts, live", "/og/draft.png"),
  "/mirror": page("/mirror", "Same-deck battle", "One deck, two players"),
  "/saved": page("/saved", "Saved decks", "Decks on this device"),
  "/privacy": page("/privacy", "Privacy", "What the site keeps, and how to delete it"),
  "/me": page("/me", "Your player", "Decks for your levels, battles and rivals"),
};
const TABS = new Set(["decks", "battles", "rivals", "cards"]);
const games = (count: number) => `${count.toLocaleString("en-US")} ${count === 1 ? "game" : "games"}`;
const bare = (tag: string) => tag.replace(/^#/, "");
const missing = (path: string): PageMeta => ({ ...HOME, status: 404, title: "Page not found · Draft Royale", path });

/** Answers from what is known about a path. Rejects only when the lookup itself fails. */
export async function pageMeta(pathname: string, deps: PageDeps): Promise<PageMeta> {
  const parts = segments(pathname);
  if (!parts) return missing("/");
  const fixed = FIXED[`/${parts.join("/")}`];
  if (fixed) return fixed;
  const [first, second, third] = parts; const { site, scenes, drafts } = deps;
  if (first === "decks" && parts.length === 2) {
    const found = await known(() => site.shelf(second!));
    if (!found) return missing("/decks");
    const top = found.decks[0];
    return page(`/decks/${found.shelf.key}`, `${found.shelf.label} decks`, [`${found.shelf.count} decks`, found.shelf.games ? games(found.shelf.games) : "", top ? `Top: ${top.name}${top.stat ? ` ${percent(top.stat.winRate)}` : ""}` : ""].filter(Boolean).join(" · "), `/og/decks/${found.shelf.key}.png`);
  }
  if (first === "deck" && parts.length === 2) {
    const found = parseDeckKey(second!) ? await known(() => site.deck(second!)) : null;
    if (!found) return missing("/decks");
    const { deck } = found;
    return page(`/deck/${deck.key}`, deck.name, [deck.cards.map((card) => scenes.name(card)).join(", "), `${deck.elixir.toFixed(1)} elixir`, deck.stat ? `${percent(deck.stat.winRate)} in ${games(deck.stat.games)}` : ""].filter(Boolean).join(" · "), `/og/deck/${deck.key}.png`);
  }
  if (first === "p" && (parts.length === 2 || (parts.length === 3 && TABS.has(third!)))) {
    const tag = normalizeTag(second!);
    if (!tag) return missing("/");
    const path = `/p/${bare(tag)}`; const image = `/og/p/${bare(tag)}.png`;
    if (!deps.mayLookUp(tag)) return page(path, tag, "Decks, battles and rivals", image);
    const found = await known(() => site.player(tag));
    if (!found) return missing("/");
    const { player, overall } = found; const lead = headline(found);
    return page(path, cleanText(player.name) || tag, [overall.games ? `${score(overall)} in ${games(overall.games)}` : `${player.trophies.toLocaleString("en-US")} trophies`, lead ? `${lead.owned ? "Owned by" : "Owns"} ${scenes.name(lead.card)} ${score(lead.tally)}` : "", found.bestDecks[0] ? `Best deck: ${found.bestDecks[0].name}` : ""].filter(Boolean).join(" · "), image);
  }
  if (first === "vs" && parts.length === 3) {
    const [a, b] = [normalizeTag(second!), normalizeTag(third!)];
    if (!a || !b || a === b) return missing("/");
    const path = `/vs/${bare(a)}/${bare(b)}`; const image = `/og/vs/${bare(a)}/${bare(b)}.png`;
    if (!deps.mayLookUp(a, true) || !deps.mayLookUp(b, true)) return page(path, `${a} vs ${b}`, "Head to head", image);
    const found = await known(() => site.versus(a, b));
    if (!found) return missing("/");
    const [one, two] = [cleanText(found.a.name) || a, cleanText(found.b.name) || b]; const run = Math.abs(found.streak);
    return page(path, found.tally.games ? `${one} ${score(found.tally)} ${two}` : `${one} vs ${two}`, found.tally.games ? [games(found.tally.games), found.archive ? "" : `Crowns ${found.crowns[0]}-${found.crowns[1]}`, run > 1 ? `${found.streak > 0 ? one : two} won the last ${run}` : ""].filter(Boolean).join(" · ") : "Head to head", image);
  }
  if (first === "draft" && parts.length === 2) {
    const result = drafts.result(second!);
    if (result) { const [one, two] = result.players.map((player) => cleanText(player.name) || "Player");
      const mode = result.battle === "1v1" ? result.mode : `${result.mode} · ${result.battle}`; const named = one !== "Player" || two !== "Player";
      return page(`/draft/${second!.toLowerCase()}`, named ? `${one} vs ${two}` : `${result.mode} result`, named ? mode : "Both decks, ready to play", `/og/draft/${second!.toLowerCase()}.png`); }
    if (isResultId(second!) && !drafts.isOpen(second!)) return { ...page(`/draft/${second!.toLowerCase()}`, "This result is gone", "Clash Royale draft, 1v1", "/og/draft.png"), status: 404 };
    const mode = isResultId(second!) ? null : drafts.inviteMode(second!);
    if (mode) return page(`/draft/${second}`, `${mode} invite`, "Clash Royale draft, 1v1", "/og/draft.png");
    if (/^[\w-]{4,40}$/.test(second!)) return page(`/draft/${second}`, "Draft invite", "Clash Royale draft, 1v1", "/og/draft.png");
  }
  return missing("/");
}

/** Whether a path is a page at all, for when there is no time to look at what is on it. */
export function genericMeta(pathname: string): PageMeta {
  const parts = segments(pathname); const fixed = parts && FIXED[`/${parts.join("/")}`];
  if (!parts) return missing("/");
  if (fixed) return fixed;
  const [first, second, third] = parts;
  const tags = [second, third].map((tag) => bare(normalizeTag(tag ?? "") ?? ""));
  if (first === "p" && tags[0] && (parts.length === 2 || TABS.has(third!))) return page(`/p/${tags[0]}`, `#${tags[0]}`, "Decks, battles and rivals", `/og/p/${tags[0]}.png`);
  if (first === "vs" && parts.length === 3 && tags[0] && tags[1] && tags[0] !== tags[1]) return page(`/vs/${tags[0]}/${tags[1]}`, `#${tags[0]} vs #${tags[1]}`, "Head to head", `/og/vs/${tags[0]}/${tags[1]}.png`);
  if (first === "deck" && parts.length === 2 && parseDeckKey(second!)) return page(`/deck/${second}`, "Deck", "Clash Royale deck", `/og/deck/${second}.png`);
  if (first === "decks" && parts.length === 2) return { ...FIXED["/decks"]!, path: `/decks/${encodeURIComponent(second!)}` };
  return missing("/");
}

function segments(pathname: string): string[] | null {
  try { return pathname.split("/").filter(Boolean).map((part) => decodeURIComponent(part)); } catch { return null; }
}
/** Null when the thing does not exist. Being busy or offline is a different matter and is passed on. */
async function known<T>(work: () => Promise<T>): Promise<T | null> {
  try { return await work(); } catch (error) { if (error instanceof SiteError && (error.status === 404 || error.status === 400)) return null; throw error; }
}

const html = (text: string) => text.replace(/[&<>"']/g, (mark) => `&#${mark.charCodeAt(0)};`);
/** Puts a page's title and preview into the app's HTML. */
export function injectMeta(template: string, meta: PageMeta, origin: string, version: string): string {
  const url = html(origin + meta.path); const image = html(`${origin}${meta.image.replace(/\.png$/, ".jpg")}?v=${version}`); const title = html(meta.title); const about = html(meta.description);
  const tags = [
    `<title>${title}</title>`, `<meta name="description" content="${about}" />`,
    ...(meta.status === 404 ? ['<meta name="robots" content="noindex" />'] : [`<link rel="canonical" href="${url}" />`]),
    '<meta property="og:site_name" content="Draft Royale" />', '<meta property="og:type" content="website" />', `<meta property="og:title" content="${title}" />`, `<meta property="og:description" content="${about}" />`, `<meta property="og:url" content="${url}" />`,
    `<meta property="og:image" content="${image}" />`, '<meta property="og:image:type" content="image/jpeg" />', '<meta property="og:image:width" content="1200" />', '<meta property="og:image:height" content="630" />', `<meta property="og:image:alt" content="${html(meta.alt)}" />`,
    '<meta name="twitter:card" content="summary_large_image" />', `<meta name="twitter:title" content="${title}" />`, `<meta name="twitter:description" content="${about}" />`, `<meta name="twitter:image" content="${image}" />`,
  ].join("\n    ");
  return template.replace(/\s*<title>[\s\S]*?<\/title>/i, "").replace(/\s*<meta name="description"[^>]*>/i, "").replace(/<\/head>/i, () => `  ${tags}\n  </head>`);
}
