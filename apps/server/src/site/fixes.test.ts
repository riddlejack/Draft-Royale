import { readFileSync } from "node:fs";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import type { ArenaCard, OwnedCard, SiteCard } from "@draft-royale/shared";
import { siteDeckKey } from "@draft-royale/shared";
import { ClashApiError, Ledger, type ApiBattle, type ApiCard, type ApiSeat } from "@draft-royale/ledger";
import { repoRoot } from "../config.js";
import { deckChecks, pairSwaps, realGain, verdictOf } from "./fixes.js";
import { createSiteRouter } from "./router.js";
import { cardIndex } from "./seeds.js";
import { createSiteService } from "./service.js";

const catalog = (JSON.parse(readFileSync(path.join(repoRoot, "data/catalog/arena-catalog.json"), "utf8")) as { cards: ArenaCard[] }).cards;
const index = cardIndex(catalog);
const id = new Map([...index.values()].map((card) => [card.key, card.id]));
const deck = (keys: string): SiteCard[] => keys.split(" ").map((token) => { const [key, form] = token.split(":"); return { id: id.get(key!)!, form: form === "e" ? "evolution" : form === "h" ? "hero" : "base" }; });
const key = (keys: string) => siteDeckKey(deck(keys));
const HOG = "skeletons:e ice-golem:h cannon:e hog-rider musketeer ice-spirit fireball the-log";
/** One card from HOG, and it loses. */
const WEAK = HOG.replace("musketeer", "wizard");
const PLAIN = HOG.replace("skeletons:e", "skeletons");
const RIVAL = "golem night-witch lumberjack baby-dragon mega-minion tornado lightning barbarian-barrel";
const BAD = "witch prince barbarians valkyrie knight bandit rage clone";

const NOW = Date.UTC(2026, 11, 22, 12);
const TAGS = "0289PYLQGRJCUV";
const tagFor = (value: number) => `#8${[1, 14, 196, 2744].map((step) => TAGS[Math.floor(value / step) % 14]).join("")}`;
const seat = (tag: string, crowns: number, cards: string): ApiSeat => ({ tag, name: "Name", crowns, cards: deck(cards).map((card): ApiCard => ({ id: card.id, level: 14, maxLevel: 14, ...(card.form === "base" ? {} : { evolutionLevel: card.form === "evolution" ? 1 : 2 }) })) });
/** `rate` of every ten games won, against one shared rival. */
function played(cards: string, games: number, rate: number, from: number): ApiBattle[] {
  return Array.from({ length: games }, (_, at) => ({ type: "pathOfLegend", battleTime: new Date(NOW - 86_400_000 + (from + at) * 1000).toISOString().replace(/[-:]/g, ""), deckSelection: "collection", gameMode: { id: 72000450, name: "Ranked1v1_NewArena" }, team: [seat(tagFor(at % 300), at % 10 < rate ? 1 : 0, cards)], opponent: [seat(tagFor(300 + at % 300), at % 10 < rate ? 0 : 1, RIVAL)] }));
}
const opened: { close(): void }[] = [];
afterEach(() => { for (const entry of opened.splice(0)) entry.close(); });
const everything = (change: Record<string, Partial<ApiCard>> = {}): ApiCard[] => catalog.map((card) => ({ id: card.id, level: 14, maxLevel: 14, evolutionLevel: 3, ...change[card.key] }));
function site(cards = everything(), battles = [...played(HOG, 400, 6, 0), ...played(WEAK, 300, 4, 1000)]) {
  const ledger = new Ledger(":memory:"); ledger.ingest(battles);
  const service = createSiteService({
    catalog, seeds: { classics: [], twentyWins: [] }, ledger, archive: null, now: () => NOW, refreshMs: 0,
    api: { get: async <T,>(url: string): Promise<T> => { if (!url.includes("PPP2")) throw new ClashApiError(404, "gone"); return (url.endsWith("/battlelog") ? [] : { tag: "#PPP2", name: "Me", cards, currentDeck: [] }) as T; } },
  });
  opened.push(service);
  return service;
}

describe("deck fixes", () => {
  // The shelves pull every rate a little toward even, so 40% reads as 42% here.
  it("shows the one swap that has a better record, with both rates and their games", async () => {
    const result = await site().fixes(key(WEAK));
    expect(result).toMatchObject({ verdict: "losing", games: 300, record: { of: "deck", games: 300, winRate: expect.closeTo(0.42, 1), shelf: { key: "ranked" } }, personal: false });
    expect(result.fixes[0]).toMatchObject({ before: { games: 300, winRate: expect.closeTo(0.42, 1) }, stat: { games: 400, winRate: expect.closeTo(0.58, 1) }, swaps: [{ from: { id: id.get("wizard") }, to: { id: id.get("musketeer") } }], forms: [], short: [] });
  });
  it("leaves a winning deck alone", async () => {
    expect(await site().fixes(key(HOG))).toMatchObject({ verdict: "winning", checks: [], fixes: [], closest: [] });
  });
  it("offers a form change on the same eight cards", async () => {
    const result = await site(undefined, [...played(HOG, 400, 6, 0), ...played(PLAIN, 300, 4, 1000)]).fixes(key(PLAIN));
    expect(result.fixes[0]).toMatchObject({ swaps: [], forms: [{ from: { id: id.get("skeletons"), form: "base" }, to: { form: "evolution" } }] });
  });
  it("judges a rare deck by its kind, says so, and never rates it itself", async () => {
    const rare = await site().fixes(key(HOG.replace("musketeer", "witch")));
    expect(rare).toMatchObject({ verdict: "rare", games: 0, record: { of: "archetype", games: 700 } });
    expect(rare.fixes[0]!.before).toBeNull();
    const nothing = await site().fixes(key(BAD));
    expect(nothing).toMatchObject({ verdict: "rare", record: null, fixes: [], compared: 0 });
    expect(nothing.checks.map(({ fault }) => fault)).toEqual(["win", "small-spell", "big-spell"]);
  });
  it("keeps to cards the player owns, and marks the one left to raise or unlock", async () => {
    const own = async (cards: ApiCard[]) => (await site(cards).fixes(key(WEAK), "#PPP2"));
    expect((await own(everything())).fixes[0]!.short).toEqual([]);
    expect(await own(everything().filter((card) => card.id !== id.get("musketeer")))).toMatchObject({ personal: true, fixes: [], compared: 0 });
    expect((await own(everything({ musketeer: { level: 9 } }))).fixes[0]!.short).toEqual([{ id: id.get("musketeer"), form: "base" }]);
  });
  it("answers over HTTP, without the account when the player cannot be found", async () => {
    const app = express().use(createSiteRouter(site()));
    const ok = await request(app).get(`/api/site/deck/${key(WEAK)}/fixes`).expect(200);
    expect(ok.headers["cache-control"]).toContain("public");
    const lost = await request(app).get(`/api/site/deck/${key(WEAK)}/fixes?tag=CCC8`).expect(200);
    expect(lost.headers["cache-control"]).toContain("private");
    expect(lost.body).toMatchObject({ personal: false, verdict: "losing" });
    await request(app).get("/api/site/deck/nonsense/fixes").expect(400);
    await request(app).get(`/api/site/deck/${key(WEAK)}/fixes?tag=!!`).expect(400);
  });
});

describe("judging", () => {
  it("needs enough games before it calls a deck good or bad", () => {
    expect(verdictOf(null)).toBe("rare");
    expect(verdictOf({ games: 60, winRate: 0.9 })).toBe("rare");
    expect(verdictOf({ games: 250, winRate: 0.48 })).toBe("even");
    expect(verdictOf({ games: 1136, winRate: 0.48 })).toBe("losing");
    expect(verdictOf({ games: 1136, winRate: 0.55 })).toBe("winning");
  });
  it("does not take luck for a better deck", () => {
    expect(realGain({ games: 1136, winRate: 0.48 }, { games: 1136, winRate: 0.55 })).toBeGreaterThan(0.05);
    expect(realGain({ games: 300, winRate: 0.5 }, { games: 110, winRate: 0.56 })).toBeNull();
    expect(realGain({ games: 5000, winRate: 0.55 }, { games: 5000, winRate: 0.52 })).toBeNull();
  });
  it("finds what a deck lacks", () => {
    const faults = (keys: string) => deckChecks(deck(keys), index).map(({ fault }) => fault);
    expect(faults(HOG)).toEqual([]);
    expect(faults("hog-rider knight valkyrie cannon skeletons ice-spirit fireball the-log")).toEqual(["air"]);
    expect(faults("golem pekka mega-knight wizard rocket lightning three-musketeers zap")).toContain("elixir");
  });
  it("points at an evolution or hero the player has and does not use", () => {
    const owned = new Map(catalog.map((card): [number, OwnedCard] => [card.id, { id: card.id, level: 14, evolution: card.key === "skeletons", hero: card.key === "giant" }]));
    expect(deckChecks(deck(HOG.replace(/:[eh]/g, "")), index, owned)).toEqual([{ fault: "evolution", card: { id: id.get("skeletons"), form: "evolution" } }, { fault: "hero" }]);
    expect(deckChecks(deck(HOG), index, owned)).toEqual([]);
  });
  it("sets like against like", () => {
    const pairs = pairSwaps(deck("hog-rider zap tesla"), deck("cannon:e royal-giant the-log"), index);
    expect(pairs.map(({ from, to }) => [index.get(from.id)!.key, index.get(to.id)!.key]).sort()).toEqual([["hog-rider", "royal-giant"], ["tesla", "cannon"], ["zap", "the-log"]]);
  });
});

describe("best upgrades", () => {
  it("lists forms to unlock beside levels, by how many winning decks each opens", async () => {
    const battles = [...played(HOG, 400, 6, 0), ...played(WEAK.replace("ice-golem:h", "ice-golem"), 300, 7, 1000), ...played("pekka battle-ram bandit royal-ghost electro-wizard magic-archer poison zap", 300, 6, 2000), ...played("skeletons:e knight mortar goblin-gang miner bats fireball arrows", 300, 3, 3000)];
    const { upgrades } = await site(everything({ skeletons: { evolutionLevel: 0 }, zap: { level: 9 } }), battles).playerDecks("#PPP2");
    // The losing deck with the same evolution does not count.
    expect(upgrades.map(({ card, decks }) => ({ card, decks }))).toEqual([{ card: { id: id.get("skeletons"), form: "evolution" }, decks: 2 }, { card: { id: id.get("zap"), form: "base" }, decks: 1 }]);
    expect(upgrades[0]!.from).toBe(upgrades[0]!.to);
    expect(upgrades[1]!.from).toBeLessThan(upgrades[1]!.to);
  });
});
