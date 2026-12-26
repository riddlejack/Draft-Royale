import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import jpeg from "jpeg-js";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArenaCatalogResponse, PlayerPage, SiteCard, SiteDeck, VersusPage } from "@draft-royale/shared";
import { siteDeckKey } from "@draft-royale/shared";
import { repoRoot } from "../config.js";
import { SiteError, type SiteService } from "../site/index.js";
import { createAssets, createShare, securityHeaders, sizedCatalogs, type ShareOptions } from "./index.js";
import { Drafts } from "./drafts.js";
import { Renderer } from "./renderer.js";
import { isPreviewer } from "./router.js";
import { cleanText, layout, measure } from "./text.js";

const catalog = JSON.parse(readFileSync(path.join(repoRoot, "data/catalog/arena-catalog.json"), "utf8")) as ArenaCatalogResponse;
const cards: SiteCard[] = catalog.cards.slice(0, 8).map((card) => ({ id: card.id, form: "base" }));
const deck: SiteDeck = { key: siteDeckKey(cards), name: "Hog 2.6", archetype: "Hog", cards, elixir: 2.6, stat: { games: 166, winRate: 0.52, usage: 0.01 }, labels: [] };
const tally = (wins: number, losses: number) => ({ games: wins + losses, wins, losses, draws: 0 });
const HOSTILE = `</title><script>alert(1)</script>"&'\u202e\u0007`;
const player = (name: string) => ({ player: { tag: "#PPP2", name, clan: null, trophies: 7000, cards: [], currentDeck: [], lifetime: { wins: 5, losses: 3 } }, overall: tally(31, 18), nemeses: [{ card: cards[0], tally: tally(2, 9) }], victims: [], decks: [], bestDecks: [deck] }) as unknown as PlayerPage;
const versus = { a: { tag: "#PPP2", name: "One", clan: null }, b: { tag: "#CCC8", name: HOSTILE, clan: null }, tally: tally(19, 10), streak: 4, crowns: [26, 19], aDecks: [], bDecks: [], battles: [] } as unknown as VersusPage;
const ROOM = "11111111-2222-3333-4444-555555555555";
const room = (phase: string) => ({
  phase, settings: { mode: "mega" }, catalogCards: catalog.cards, participants: { a: { name: "Ann" }, b: { name: HOSTILE } },
  decks: { a: catalog.cards.slice(0, 8).map((card) => ({ cardKey: card.key, form: "base" })), b: catalog.cards.slice(8, 16).map((card) => ({ cardKey: card.key, form: "base" })) },
});

let folder: string; let database: DatabaseSync; let drawn: string[]; let site: Record<string, ReturnType<typeof vi.fn>>; let close: () => void;
function start(over: Partial<ShareOptions> = {}) {
  const share = createShare({
    site: site as unknown as SiteService, catalog: catalog.cards, root: repoRoot, webRoot: path.join(folder, "web"), arenaDatabase: path.join(folder, "arena.sqlite"),
    renderer: { render: async (svg) => { drawn.push(svg); return Buffer.from(`png ${drawn.length}`); }, close: () => undefined }, ...over,
  });
  const app = express(); app.use(securityHeaders, share.router, createAssets({ root: repoRoot, webRoot: path.join(folder, "web") }), share.pages);
  close = share.close;
  return app;
}
const put = (phase: string, at = 1) => database.prepare("INSERT OR REPLACE INTO arena_rooms VALUES (?,?,?,?,?)").run(ROOM, "ABC1234", JSON.stringify(room(phase)), at, at);

beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "share-")); mkdirSync(path.join(folder, "web/assets"), { recursive: true });
  writeFileSync(path.join(folder, "web/index.html"), "<!doctype html><html><head><title>Old</title></head><body><div id=\"root\"></div></body></html>"); writeFileSync(path.join(folder, "web/assets/index-abc.js"), "1");
  database = new DatabaseSync(path.join(folder, "arena.sqlite")); database.exec("CREATE TABLE arena_rooms (id TEXT PRIMARY KEY, invite_code TEXT, state_json TEXT, updated_at INTEGER, expires_at INTEGER)");
  drawn = [];
  site = {
    home: vi.fn(async () => ({ players: 1, battles: 1234, updatedAt: null, shelves: [{ key: "ranked", label: "Ranked" }] })), shelf: vi.fn(async (key: string) => { if (key !== "ranked") throw new SiteError(404, "NOT_FOUND", "no"); return { shelf: { key, label: "Ranked", count: 1, games: 10 }, decks: [deck] }; }),
    deck: vi.fn(async () => ({ deck })), player: vi.fn(async () => player("Ann")), versus: vi.fn(async () => versus), isFresh: vi.fn(() => false), isLogFresh: vi.fn(() => false), isKnown: vi.fn(() => false), settle: vi.fn(async () => undefined),
  };
});
afterEach(() => { close?.(); database.close(); rmSync(folder, { recursive: true, force: true }); });

describe("page previews", () => {
  it("escapes everything a player can choose", async () => {
    site.player!.mockResolvedValue(player(HOSTILE));
    const { text } = await request(start()).get("/p/PPP2").set("User-Agent", "Twitterbot/1.0").expect(200);
    expect(text).not.toContain("<script>alert"); for (const hidden of ["\u202e", "\u0007"]) expect(text).not.toContain(hidden); expect(text.match(/<title>/g)).toHaveLength(1);
    expect(text).toContain("&#60;/title&#62;&#60;script&#62;"); expect(text).toContain('content="https://draft-royale.com/og/p/PPP2.jpg?v='); expect(text).toContain("31-18 in 49 games");
  });
  it("does not make a bot wait for a slow lookup, nor a person at all", async () => {
    site.player!.mockReturnValue(new Promise(() => undefined));
    const app = start({ previewMs: 200 }); let from = Date.now();
    const bot = await request(app).get("/p/PPP2").set("User-Agent", "Discordbot/2.0").expect(200);
    expect(bot.text).toContain("#PPP2"); expect(Date.now() - from).toBeLessThan(1500);
    from = Date.now(); await request(app).get("/p/PPP2").set("User-Agent", "Mozilla/5.0 Safari").expect(200); expect(Date.now() - from).toBeLessThan(1000);
  });
  it("answers 404 for pages that do not exist and still serves the app", async () => {
    const app = start();
    site.player!.mockRejectedValue(new SiteError(404, "NOT_FOUND", "no"));
    for (const at of ["/nothing", "/p/xx", "/p/PPP2", "/p/PPP2/nope", "/decks/nope", "/deck/1-2-3", "/vs/PPP2/PPP2", "/p/%E0%A4%A"]) {
      const { text } = await request(app).get(at).set("User-Agent", "Twitterbot").expect(404).expect("Content-Type", /html/);
      expect(text).toContain('id="root"'); expect(text).toContain("noindex");
    }
    for (const at of ["/", "/decks", "/decks/ranked", `/deck/${deck.key}`, "/draft", "/draft/ABC1234", "/roulette", "/build", "/me", "/saved", "/mirror", "/privacy"]) await request(app).get(at).set("User-Agent", "Twitterbot").expect(200);
  });
  it("names the deck pages that are not shelves", async () => {
    const app = start();
    for (const [at, title] of [["/decks/for-you", "Decks for you"], ["/decks/duel", "Duel set"]]) {
      const { text } = await request(app).get(at!).set("User-Agent", "Twitterbot").expect(200);
      expect(text).toContain(`<title>${title} · Draft Royale</title>`); expect(text).not.toContain("noindex");
    }
  });
  it("stops looking players up for an address that asks too often", async () => {
    const app = start({ limits: { images: 5, lookups: 2 } });
    for (let i = 0; i < 5; i += 1) await request(app).get("/p/PPP2").set("User-Agent", "Twitterbot").expect(200);
    expect(site.player).toHaveBeenCalledTimes(2);
  });
  it("knows link previews from browsers", () => {
    for (const agent of ["Twitterbot/1.0", "facebookexternalhit/1.1", "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)", "Slackbot-LinkExpanding 1.0", "WhatsApp/2.23", "Mozilla/5.0 (compatible; redditbot/1.0)"]) expect(isPreviewer(agent)).toBe(true);
    expect(isPreviewer("Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 Version/19.0 Mobile Safari/604.1")).toBe(false);
  });
});

describe("share images", () => {
  it("keeps each finished round under its own link, in game slot order, and names its format", async () => {
    const app = start(); const value = room("complete"); const cards = value.decks.a.map((entry: { cardKey: string }) => entry.cardKey);
    database.exec("CREATE TABLE IF NOT EXISTS arena_results (id TEXT PRIMARY KEY, room_id TEXT NOT NULL, state_json TEXT NOT NULL, finished_at INTEGER NOT NULL)");
    const forms = ["base", "evolution", "evolution", "hero", "base", "base", "base", "base"]; const deck = cards.map((cardKey: string, index: number) => ({ cardKey, form: forms[index] }));
    const save = (round: number, twist: string, name: string) => database.prepare("INSERT INTO arena_results VALUES (?,?,?,?)").run(`${ROOM}-${round}`, ROOM, JSON.stringify({ ...value, settings: { mode: "mega", twist, battleMode: "Triple Elixir" }, participants: { a: { name }, b: { name } }, decks: { a: deck, b: deck } }), round);
    save(1, "steal", "Player"); save(2, "ban", "Ana");
    const drafts = new Drafts(path.join(folder, "arena.sqlite")); const first = drafts.result(`${ROOM}-1`)!;
    expect(first).toMatchObject({ mode: "Steal Mega Draft", battle: "Triple Elixir" }); expect(first.players[0]!.cards.slice(0, 3).map((card) => card.form)).toEqual(["evolution", "hero", "evolution"]);
    expect(drafts.result(ROOM)).toEqual(first); expect(drafts.result(`${ROOM}-2`)!.mode).toBe("Ban Mega Draft"); drafts.close();
    expect((await request(app).get(`/draft/${ROOM}-1`).set("User-Agent", "Twitterbot").expect(200)).text).toContain("Steal Mega Draft result");
    expect((await request(app).get(`/draft/${ROOM}-2`).set("User-Agent", "Twitterbot").expect(200)).text).toContain("Ban Mega Draft · Triple Elixir");
    expect((await request(app).get(`/draft/${ROOM}-9`).set("User-Agent", "Twitterbot").expect(404)).text).toContain("This result is gone");
  });

  it("names a blind draft in its invite and result, and shows no pick before the end", async () => {
    const app = start(); const store = (phase: string, at: number) => { const value = room(phase); database.prepare("INSERT OR REPLACE INTO arena_rooms VALUES (?,?,?,?,?)").run(ROOM, "ABC1234", JSON.stringify({ ...value, settings: { mode: "mega", blind: true } }), at, at); };
    const picked = catalog.cards.slice(0, 16).map((card) => card.name);
    store("drafting", 1);
    const unfinished = await request(app).get(`/og/draft/${ROOM}.png`).expect(200); const plain = await request(app).get("/og/home.png").expect(200);
    // The unfinished room gets the very picture everybody gets.
    expect(String(unfinished.body)).toBe(String(plain.body)); expect(drawn.join("")).not.toContain("Ann");
    for (const at of [`/draft/${ROOM}`, "/draft/abc1234"]) { const { text } = await request(app).get(at).set("User-Agent", "Twitterbot").expect(200); for (const name of picked) expect(text).not.toContain(name); }
    expect((await request(app).get("/draft/ABC1234").set("User-Agent", "Twitterbot").expect(200)).text).toContain("<title>Blind Mega Draft invite");
    store("complete", 2);
    expect((await request(app).get(`/draft/${ROOM}`).set("User-Agent", "Twitterbot").expect(200)).text).toContain('content="Blind Mega Draft"');
    await request(app).get(`/og/draft/${ROOM}.png`).expect(200); expect(drawn.at(-1)).toContain("Ann");
  });
  it("never shows a draft that is still going", async () => {
    const app = start();
    for (const phase of ["waiting", "loading", "drafting"]) {
      put(phase); drawn = [];
      const { body } = await request(app).get(`/og/draft/${ROOM}.png`).expect(200).expect("Cache-Control", "public, max-age=60");
      expect(Buffer.isBuffer(body)).toBe(true); expect(drawn.join("")).not.toContain("Ann");
      expect((await request(app).get(`/draft/${ROOM}`).set("User-Agent", "Twitterbot").expect(200)).text).toContain("<title>Draft invite");
    }
    put("complete", 2); drawn = [];
    await request(app).get(`/og/draft/${ROOM}.png`).expect(200).expect("Cache-Control", "public, max-age=600");
    expect(drawn.join("")).toContain("Ann"); expect(drawn.join("")).not.toContain("<script>");
    // A rematch goes on in the same room.
    put("drafting", 3); await request(app).get(`/og/draft/${ROOM}.png`).expect("Cache-Control", "public, max-age=60");
  });
  it("falls back to the home image and draws the same image once", async () => {
    const app = start();
    site.player!.mockRejectedValue(new SiteError(503, "BUSY", "no"));
    await request(app).get("/og/p/PPP2.png").expect(200).expect("Content-Type", "image/jpeg").expect("Cache-Control", "public, max-age=60");
    for (const at of ["/og/deck/bad.png", "/og/p/xx.png", "/og/what/ever.png", "/og/p/%E0%A4%A.png", "/og/home.jpg"]) await request(app).get(at).expect(200).expect("Content-Type", "image/jpeg");
    const before = drawn.length;
    await Promise.all(Array.from({ length: 6 }, () => request(app).get("/og/vs/PPP2/CCC8.png").expect(200)));
    expect(drawn.length - before).toBe(1); expect(drawn.at(-1)).toContain("4 in a row"); expect(drawn.at(-1)).not.toContain("<script>");
  });
  it("draws real pictures on its own thread, whatever is in the name", async () => {
    const renderer = new Renderer({ format: "jpeg" }); site.player!.mockResolvedValue(player(`⚡Ünï 律师 عبدالله 한국 ${HOSTILE} href="art:ui/elixir.png"`));
    const { body } = await request(start({ renderer })).get("/og/p/PPP2.png").expect(200).expect("Cache-Control", "public, max-age=600");
    const { width, height } = jpeg.decode(body as Buffer); expect([width, height]).toEqual([1200, 630]);
  }, 20_000);
});

describe("a crowd of image requests", () => {
  const keys = (count: number) => Array.from({ length: count }, (_, at) => siteDeckKey(catalog.cards.slice(at, at + 8).map((card) => ({ id: card.id, form: "base" as const }))));
  it("gives everyone a picture while the queue is full, then the real one", async () => {
    let free = false; const waiting: (() => void)[] = [];
    const render = async (svg: string, first = false) => { if (!first && !free) { if (waiting.length >= 5) throw new Error("The image queue is full"); await new Promise<void>((resolve) => waiting.push(resolve)); } return Buffer.from(first ? "home" : `own ${svg.length}`); };
    const app = start({ renderer: { render, close: () => undefined }, waitMs: 150 });
    const all = await Promise.all(keys(40).map((key) => request(app).get(`/og/deck/${key}.jpg`)));
    expect(new Set(all.map((entry) => `${entry.status} ${entry.headers["content-type"]} ${entry.headers["cache-control"]} ${(entry.body as Buffer).toString()}`))).toEqual(new Set(["200 image/jpeg public, max-age=60 home"]));
    free = true; waiting.forEach((resolve) => resolve());
    expect(((await request(app).get(`/og/deck/${keys(1)[0]}.jpg`).expect("Cache-Control", "public, max-age=600")).body as Buffer).toString()).toMatch(/^own/);
  });
  it("serves an older copy, or a plain picture, when drawing breaks", async () => {
    let time = 0; let broken = false; const render = async () => { if (broken) throw new Error("no"); return Buffer.from("fine"); };
    writeFileSync(path.join(folder, "web/apple-touch-icon.png"), Buffer.from([0x89, 0x50]));
    let app = start({ renderer: { render, close: () => undefined }, now: () => time }); const at = `/og/deck/${deck.key}.jpg`;
    await request(app).get(at).expect(200); broken = true; time = 3_600_000;
    expect(((await request(app).get(at).expect(200).expect("Cache-Control", "public, max-age=60")).body as Buffer).toString()).toBe("fine");
    close(); app = start({ renderer: { render, close: () => undefined }, now: () => time });
    await request(app).get(at).expect(200).expect("Content-Type", "image/png");
  });
});

describe("names", () => {
  it("drops characters that hide or reorder text and plain-spells styled letters", () => {
    expect(cleanText("\u202eab\u200dc\u0000 \u2066x")).toBe("abc x"); expect(cleanText("𝕏𝓛𝓮𝓰")).toBe("XLeg"); expect(cleanText("\u3164\u3164")).toBe("");
  });
  it("drops the game's colour codes", () => { expect(cleanText("<c9>Red</c> <c2>Blue")).toBe("Red Blue"); });
  it("shortens by measured width", () => {
    const { parts, width } = layout("W".repeat(40), { size: 40, min: 30, max: 300 });
    expect(width).toBeLessThanOrEqual(300); expect(parts.map((part) => part.text).join("")).toMatch(/^W+…$/); expect(measure("WWW", 40)).toBeGreaterThan(measure("iii", 40));
  });
});

describe("delivery", () => {
  it("answers 404 for missing files and keeps hashed bundles for a year", async () => {
    const app = start();
    for (const at of ["/assets/index-old.js", "/assets/royale/cards/none.png", "/wp-login.php", "/.env", "/.git/config.bak"]) await request(app).get(at).expect(404).expect("Content-Type", /text\/plain/);
    await request(app).get("/assets/index-abc.js").expect(200).expect("Cache-Control", /max-age=31536000, immutable/);
  });
  it("sends the headers and crawler files", async () => {
    const app = start(); const { headers } = await request(app).get("/");
    expect(headers["content-security-policy"]).toContain("https://accounts.google.com/gsi/client"); expect(headers["strict-transport-security"]).toBeTruthy(); expect(headers["cache-control"]).toBe("private, no-cache");
    expect((await request(app).get("/robots.txt").expect(200)).text).toContain("Sitemap: https://draft-royale.com/sitemap.xml");
    expect((await request(app).get("/sitemap.xml").expect(200)).text).toContain(`<loc>https://draft-royale.com/deck/${deck.key}</loc>`);
  });
  // The public source comes without card pictures.
  it.skipIf(!existsSync(path.join(repoRoot, "public/assets/royale/cards/knight.png")))("gives pages small pictures and drafts full-size ones", async () => {
    const app = start();
    await request(app).get("/assets/royale/cards/knight.png").set("Accept", "image/webp,*/*").expect(200).expect("Content-Type", "image/webp");
    await request(app).get("/assets/royale/cards/knight.png").set("Accept", "image/png").expect(200).expect("Content-Type", "image/png");
    const { full, small } = sizedCatalogs(repoRoot, catalog); const asset = (from: ArenaCatalogResponse) => from.cards[0]!.forms[0]!.asset;
    expect(asset(full)).toBe("/assets/royale/cards/knight.webp"); expect(asset(small)).toBe("/assets/royale/cards/s/knight.webp");
  });
});
