import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArenaCard, SiteCard } from "@draft-royale/shared";
import { siteDeckKey } from "@draft-royale/shared";
import { cardToken, ClashApiError, Ledger, writeArchive, type ApiBattle, type ApiCard, type ApiSeat } from "@draft-royale/ledger";
import { repoRoot } from "../config.js";
import { deckNames } from "./names.js";
import { ProfileStore } from "./profiles.js";
import { currentDeck } from "./players.js";
import { Budget, clientKey, createSiteRouter } from "./router.js";
import { cardIndex, loadSeeds, slotOrder, type SeedDeck } from "./seeds.js";
import { createSiteService, type SiteServiceOptions } from "./service.js";

const catalog = (JSON.parse(readFileSync(path.join(repoRoot, "data/catalog/arena-catalog.json"), "utf8")) as { cards: ArenaCard[] }).cards;
const index = cardIndex(catalog);
const id = new Map([...index.values()].map((card) => [card.key, card.id]));
const deck = (keys: string): SiteCard[] => keys.split(" ").map((token) => { const [key, form] = token.split(":"); return { id: id.get(key!)!, form: form === "e" ? "evolution" : form === "h" ? "hero" : "base" }; });
const HOG = "skeletons:e ice-golem:h cannon:e hog-rider musketeer ice-spirit fireball the-log";
const GOLEM = "golem night-witch lumberjack baby-dragon mega-minion tornado lightning barbarian-barrel";
const PEKKA = "pekka battle-ram bandit royal-ghost electro-wizard magic-archer poison zap";
const XBOW = "x-bow tesla archers knight skeletons electro-spirit fireball the-log";
const GIANT = "giant prince dark-prince electro-wizard mega-minion miner fireball zap";
const LAVA = "lava-hound balloon skeleton-dragons mega-minion tombstone barbarians fireball zap";
const RG = "royal-giant fisherman hunter royal-ghost electro-spirit skeletons fireball the-log";
const DECKS = [HOG, GOLEM, PEKKA, XBOW, GIANT, LAVA, RG];

const NOW = Date.UTC(2026, 11, 22, 12);
const stamp = (t: number) => new Date(t).toISOString().replace(/[-:]/g, "");
const api = (cards: SiteCard[]): ApiCard[] => cards.map((card) => ({ id: card.id, level: 14, maxLevel: 14, ...(card.form === "base" ? {} : { evolutionLevel: card.form === "evolution" ? 1 : 2 }) }));
const seat = (tag: string, crowns: number, cards: string, over: Partial<ApiSeat> = {}): ApiSeat => ({ tag, name: `Name ${tag.slice(1)}`, crowns, cards: api(deck(cards)), ...over });
const battle = (t: number, team: ApiSeat[], opponent: ApiSeat[], over: Partial<ApiBattle> = {}): ApiBattle => ({ type: "pathOfLegend", battleTime: stamp(t), deckSelection: "collection", gameMode: { id: 72000450, name: "Ranked1v1_NewArena" }, team, opponent, ...over });
const TAGS = "0289PYLQGRJCUV";
const tagFor = (value: number) => `#8${[1, 14, 196, 2744].map((step) => TAGS[Math.floor(value / step) % 14]).join("")}`;

/** Every deck plays every other one, so each has plenty of games and some clearly do better. */
function season(rounds: number): ApiBattle[] {
  const out: ApiBattle[] = []; let t = NOW - 3 * 86_400_000;
  for (let round = 0; round < rounds; round += 1) for (let a = 0; a < DECKS.length; a += 1) for (let b = a + 1; b < DECKS.length; b += 1) {
    const upset = (round + a + b) % 5 === 0;
    out.push(battle(t += 1000, [seat(tagFor(out.length % 300), upset ? 0 : 1, DECKS[a]!)], [seat(tagFor(300 + out.length % 300), upset ? 1 : 0, DECKS[b]!)]));
  }
  return out;
}

const profiles = new Map<string, object>(); const logs = new Map<string, ApiBattle[]>();
let calls: string[] = []; let down = false; let gate: (url: string) => Promise<void> = async () => undefined;
const fake: NonNullable<SiteServiceOptions["api"]> = {
  get: async <T,>(url: string): Promise<T> => {
    calls.push(url); await gate(url);
    if (down) throw new ClashApiError(504, "late");
    const tag = decodeURIComponent(url.split("/")[2]!);
    if (!profiles.has(tag)) throw new ClashApiError(404, "gone");
    return (url.endsWith("/battlelog") ? logs.get(tag) ?? [] : profiles.get(tag)) as T;
  },
};
const profile = (tag: string, cards: ApiCard[], over: object = {}) => ({ tag, name: `Name ${tag.slice(1)}`, kingTowerLevel: 14, trophies: 7000, bestTrophies: 7200, wins: 10, losses: 5, battleCount: 15, threeCrownWins: 3, clan: { tag: "#CCC8", name: "Clan" }, cards, currentDeck: cards.slice(0, 8), ...over });
const everything = (level = 14): ApiCard[] => catalog.map((card) => ({ id: card.id, level, maxLevel: 14, evolutionLevel: 3 }));

const seeds: { classics: SeedDeck[]; twentyWins: SeedDeck[] } = {
  classics: [
    { cards: deck(HOG.replace(/:[eh]/g, "")), name: "Hog 2.6", labels: ["Famous"], exact: false },
    { cards: deck("goblin-barrel princess goblin-gang knight ice-spirit inferno-tower rocket the-log"), name: "Log Bait", labels: ["Famous"], exact: false },
  ],
  twentyWins: [],
};
const opened: { close(): void }[] = [];
let clock = NOW;
function service(ledger: SiteServiceOptions["ledger"] = new Ledger(":memory:"), over: Partial<SiteServiceOptions> = {}) {
  const made = createSiteService({ catalog, seeds, ledger, archive: null, api: fake, now: () => clock, refreshMs: 0, ...over });
  opened.push(made);
  return made;
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => { profiles.clear(); logs.clear(); calls = []; down = false; gate = async () => undefined; clock = NOW; });
afterEach(() => { for (const entry of opened.splice(0)) entry.close(); });

describe("shelves", () => {
  it("lists decks by results, one version each, and leaves out losing decks and lucky newcomers", async () => {
    const ledger = new Ledger(":memory:");
    ledger.ingest(season(12));
    // The same Hog deck without its hero, played less, and a lucky newcomer.
    for (let index = 0; index < 9; index += 1) ledger.ingest([battle(NOW - 5000 - index, [seat("#PPP2", 3, HOG.replace(":h", ""))], [seat("#CCC8", 0, "golem mirror clone rage zap arrows rocket freeze")])]);
    const { shelf, decks } = await service(ledger).shelf("ranked");
    expect(shelf).toMatchObject({ label: "Ranked", live: true, levelsMatter: true });
    expect(new Set(decks.map((entry) => entry.name)).size).toBe(decks.length);
    expect(decks[0]).toMatchObject({ name: "Hog 2.6", labels: ["Famous"], stat: { games: 72 } });
    expect(decks.filter((entry) => entry.cards.some((card) => card.id === id.get("hog-rider")))).toHaveLength(1);
    expect(decks.length).toBeGreaterThan(2);
    expect(decks.every((entry) => entry.stat!.games >= 20 && entry.stat!.players! >= 10 && entry.stat!.winRate >= 0.48)).toBe(true);
  });
  it("shows classics in the version people play now", async () => {
    const ledger = new Ledger(":memory:");
    ledger.ingest(season(12));
    const { decks } = await service(ledger).shelf("classics");
    expect(decks.map((entry) => entry.name)).toEqual(["Hog 2.6", "Log Bait"]);
    expect(decks[0]!.key).toBe(siteDeckKey(deck(HOG)));
    expect(decks[0]!.stat!.games).toBe(72);
    expect(decks[1]!.stat).toBeNull();
  });
  it("gives a live event its own shelf under its real title, and skips finished ones", async () => {
    const ledger = new Ledger(":memory:");
    const chaos = { type: "trail", deckSelection: "eventDeck", eventTag: "#LIVE", gameMode: { id: 72000538, name: "Crazy_Arena_Legendary" } };
    ledger.ingest(season(10).map((entry) => ({ ...entry, ...chaos })));
    ledger.ingest(season(10).map((entry) => ({ ...entry, battleTime: stamp(NOW - 3_600_000 + Math.random() * 1e6), eventTag: "#PAST", type: "trail", gameMode: { id: 72000999, name: "Old_Event" } })));
    ledger.setEvents([{ eventTag: "#LIVE", title: "Legends of C.H.A.O.S" }]);
    const { shelves } = await service(ledger).home();
    expect(shelves.filter((entry) => entry.kind === "event")).toMatchObject([{ key: "event-72000538", label: "Legends of C.H.A.O.S", levelsMatter: false }]);
  });
  it("still has classics when there is no ledger at all", async () => {
    const lost = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const site = service("/nowhere/at/all/ledger.sqlite");
    expect((await site.home()).shelves.map((entry) => entry.key)).toEqual(["classics"]);
    expect((await site.deck(siteDeckKey(deck(XBOW)))).deck).toMatchObject({ name: "X-Bow 3.0", stat: null });
    lost.mockRestore();
  });
  it("describes one deck the same way its shelf does", async () => {
    const ledger = new Ledger(":memory:");
    ledger.ingest(season(12));
    ledger.ingest([battle(NOW - 5000, [seat("#PPP2", 3, HOG.replace(":h", ""))], [seat("#CCC8", 0, GOLEM)])]);
    const site = service(ledger);
    const listed = (await site.shelf("ranked")).decks[0]!;
    const page = await site.deck(listed.key);
    expect(page.deck).toEqual(listed);
    expect(page.byShelf).toMatchObject([{ key: "ranked", stat: listed.stat }]);
    expect(page.variants).toHaveLength(1);
    await expect(site.deck("nonsense")).rejects.toMatchObject({ status: 400 });
    await expect(site.shelf("nonsense")).rejects.toMatchObject({ status: 404 });
  });
});

describe("players", () => {
  const me = "#PPP2"; const foe = "#CCC8";
  beforeEach(() => {
    profiles.set(me, profile(me, everything(), { currentPathOfLegendSeasonResult: { leagueNumber: 5, trophies: 0, rank: null } })); profiles.set(foe, profile(foe, everything()));
    logs.set(me, [
      ...Array.from({ length: 6 }, (_, at) => battle(NOW - 60_000 * (at + 1), [seat(me, at < 4 ? 0 : 2, HOG)], [seat(foe, 1, GOLEM)])),
      ...Array.from({ length: 10 }, (_, at) => battle(NOW - 3_600_000 - at * 1000, [seat(me, 3, HOG)], [seat(tagFor(at), 0, XBOW)])),
      battle(NOW - 7_200_000, [seat(me, 0, GIANT)], [seat(foe, 1, LAVA)], { type: "friendly", deckSelection: "draft", gameMode: { id: 1, name: "DraftMode" } }),
      battle(NOW - 7_300_000, [seat(me, 1, GIANT), seat(foe, 1, LAVA)], [seat("#9999", 0, LAVA), seat("#9998", 0, LAVA)], { type: "trail", gameMode: { id: 72000014, name: "TeamVsTeam" } }),
    ]);
  });

  it("builds a page from the fresh log and keeps it once the log has moved on", async () => {
    const ledger = new Ledger(":memory:"); const site = service(ledger);
    const page = await site.player("ppp2");
    expect(page.player).toMatchObject({ tag: me, clan: "Clan", ranked: { league: 5 }, trophies: 7000 });
    expect(page.overall).toEqual({ games: 18, wins: 13, losses: 5, draws: 0 });
    expect(page.byMode).toMatchObject([{ mode: "Ranked" }, { mode: "Friendly" }, { mode: "2v2" }]);
    expect(page.rivals).toMatchObject([{ tag: foe, tally: { games: 7, wins: 2, losses: 5 }, streak: -4 }]);
    // Draft battles count for the rivalry but not for cards or decks.
    expect(page.decks.map((entry) => entry.deck.name)).toEqual(["Hog 2.6", "Giant Double Prince"]);
    expect(page.nemeses.map((entry) => entry.card.id)).toContain(id.get("golem"));
    expect(page.nemeses.map((entry) => entry.card.id)).not.toContain(id.get("lava-hound"));
    expect(page.victims.map((entry) => entry.card.id)).toContain(id.get("x-bow"));
    await settle();
    expect(ledger.player(me)).toMatchObject({ tier: 0, trophies: 7000 });
    logs.set(me, []); clock += 10 * 60_000;
    expect((await site.player(me)).overall.games).toBe(18);
  });
  it("works from the log alone when the ledger is out of reach", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const site = service("/nowhere/at/all/ledger.sqlite");
    expect((await site.player(me)).overall.games).toBe(18);
    expect((await site.versus(me, foe)).tally.games).toBe(7);
    expect(await site.search("name")).toEqual([]);
    quiet.mockRestore();
  });
  it("asks the game once for visitors arriving together, and remembers missing players", async () => {
    const site = service();
    await Promise.all([site.player(me), site.player(me), site.rivals(me), site.duel(me)]);
    expect(calls).toHaveLength(2);
    await expect(site.player("#9PPP")).rejects.toMatchObject({ status: 404 });
    const before = calls.length;
    await expect(site.player("#9PPP")).rejects.toMatchObject({ status: 404 });
    expect(calls).toHaveLength(before);
    await expect(site.player("hello")).rejects.toMatchObject({ status: 400 });
  });
  it("serves the last copy while the game is down, and says busy when there is none", async () => {
    const site = service();
    await site.player(me);
    down = true; clock += 10 * 60_000;
    expect((await site.player(me)).player.name).toBe("Name PPP2");
    // Met in a battle, so on record; nobody has ever met the other one.
    expect(await site.player(foe)).toMatchObject({ stale: true, player: { name: "Name CCC8", cards: [] }, overall: { games: 8 }, bestDecks: [] });
    await expect(site.player("#9PPP")).rejects.toMatchObject({ status: 503, code: "OFFLINE" });
    await expect(site.search("#PPP22222")).rejects.toMatchObject({ status: 503 });
  });
  it("shows what is on record at once and has the newer page ready when asked to wait", async () => {
    const site = service(); await site.player(me);
    profiles.set(me, profile(me, everything(), { trophies: 7100 })); logs.set(me, [battle(NOW + 60_000, [seat(me, 1, HOG)], [seat(foe, 0, GOLEM)]), ...logs.get(me)!]);
    clock += 10 * 60_000; calls = [];
    let release = () => {}; const held = new Promise<void>((resolve) => { release = resolve; }); gate = () => held;
    expect(await site.player(me)).toMatchObject({ stale: true, player: { trophies: 7000 }, overall: { games: 18 } });
    // Everyone who comes meanwhile shares one refresh.
    await Promise.all([site.player(me), site.playerDecks(me), site.battles(me), site.versus(me, foe)]);
    expect(calls.filter((url) => url.includes("PPP2"))).toHaveLength(2);
    const app = express().use(createSiteRouter(site)); setTimeout(release, 30);
    const { body } = await request(app).get("/api/players/PPP2?wait=1").expect(200);
    expect(body).toMatchObject({ player: { trophies: 7100 }, overall: { games: 19 } }); expect(body.stale).toBeUndefined();
  });
  it("asks the game again only after a pause when a refresh failed", async () => {
    const site = service(); await site.player(me); clock += 10 * 60_000; down = true; calls = [];
    for (let i = 0; i < 5; i += 1) { expect((await site.player(me)).stale).toBe(true); await settle(); }
    expect(calls).toHaveLength(2);
    down = false; clock += 10_000; await site.player(me); await settle();
    expect((await site.player(me)).stale).toBeUndefined();
  });
  it("takes a player down when asked: no page, no rivalry and no search result, with or without the game", async () => {
    const ledger = new Ledger(":memory:");
    const open = service(ledger); await open.player(me); await open.player(foe); await settle();
    expect((await open.search("Name PPP2")).map((hit) => hit.tag)).toEqual([me]);
    const site = service(ledger, { hiddenTags: ["ppp2", ""] }); calls = [];
    for (const work of [site.player(me), site.playerDecks(me), site.duel(me), site.battles(me), site.rivals(me), site.versus(me, foe), site.versus(foe, me)]) await expect(work).rejects.toMatchObject({ status: 404 });
    expect(await site.search("Name PPP2")).toEqual([]); expect(await site.search(me)).toEqual([]);
    expect((await site.player(foe)).player.tag).toBe(foe);
    expect(calls.some((url) => url.includes("PPP2"))).toBe(false);
  });
  it("keeps profiles through a restart and never more than its limit", async () => {
    const folder = mkdtempSync(path.join(tmpdir(), "site-profiles-")); const file = path.join(folder, "profiles.sqlite");
    const first = service(undefined, { profiles: file }); await first.player(me); first.close();
    down = true; clock += 86_400_000;
    const page = await service(undefined, { profiles: file }).player(me);
    expect(page).toMatchObject({ stale: true, player: { name: "Name PPP2", trophies: 7000, fetchedAt: new Date(NOW).toISOString() } });
    expect(page.player.cards.length).toBe(catalog.length); expect(page.bestDecks.length).toBeGreaterThan(0);
    const store = new ProfileStore(path.join(folder, "small.sqlite"), 100);
    for (let at = 0; at < 400; at += 1) store.set(`#${at}`, { tag: `#${at}`, name: "x" }, at);
    expect([store.get("#299"), store.get("#399")?.value.name]).toEqual([null, "x"]);
    store.close(); rmSync(folder, { recursive: true, force: true });
  });
  it("paints a new player's page before a slow battle log arrives", async () => {
    profiles.set("#9PPP", profile("#9PPP", everything())); gate = (url) => url.endsWith("/battlelog") ? new Promise((resolve) => setTimeout(resolve, 2500)) : Promise.resolve();
    const at = Date.now(); const page = await service().player("#9PPP");
    expect(Date.now() - at).toBeLessThan(2000); expect(page).toMatchObject({ stale: true, player: { trophies: 7000 }, overall: { games: 0 } });
  });
  it("shows and finds names without the game's colour codes", async () => {
    profiles.set(me, profile(me, everything(), { name: "<c9>Colour</c>", clan: { tag: "#CCC8", name: "<c2>Clan" } }));
    logs.set(me, [battle(NOW - 1000, [seat(me, 1, HOG, { name: "<c9>Colour</c>" })], [seat(foe, 0, GOLEM, { name: "<c4>Foe" })])]);
    const site = service(); const page = await site.player(me);
    expect([page.player.name, page.player.clan, page.recent[0]!.opponents[0]!.name]).toEqual(["Colour", "Clan", "Foe"]);
    await settle();
    for (const typed of ["colour", "<c9>Colour"]) expect(await site.search(typed)).toMatchObject([{ tag: me, name: "Colour" }]);
  });
  it("compares two players from both sides", async () => {
    const page = await service().versus(me, foe);
    expect(page).toMatchObject({ tally: { games: 7, wins: 2, losses: 5 }, crowns: [4, 7], streak: -4, together: { games: 1, wins: 1 }, a: { clan: null }, b: { tag: foe } });
    expect(page.battles[0]!.team[0]!.tag).toBe(me);
    expect(page.bCards[0]!.tally.wins).toBe(4);
  });
  it("pages through battles and filters them", async () => {
    const site = service();
    expect((await site.battles(me, { mode: "2v2" })).battles).toHaveLength(1);
    expect((await site.battles(me, { vs: "ccc8" })).battles).toHaveLength(7);
    logs.set(foe, Array.from({ length: 40 }, (_, at) => battle(NOW - at * 1000 - 1, [seat(foe, 1, LAVA)], [seat(tagFor(at), 0, XBOW)])));
    expect(await site.battles(foe)).toMatchObject({ stale: true, battles: { length: 8 } });
    await site.settle([foe]);
    const first = await site.battles(foe); expect(first.stale).toBeUndefined();
    const second = await site.battles(foe, { before: first.next });
    expect(first.battles).toHaveLength(30);
    expect(new Set([...first.battles, ...second.battles].map((entry) => entry.id)).size).toBe(first.battles.length + second.battles.length);
    expect(second.next).toBeNull();
  });
  it("fits decks to the account and names the upgrade that unlocks most", async () => {
    const ledger = new Ledger(":memory:");
    ledger.ingest(season(12));
    const site = service(ledger);
    profiles.set(me, profile(me, everything().map((card) => card.id === id.get("fireball") ? { ...card, level: 11 } : card)));
    const { decks, upgrades, target } = await site.playerDecks(me);
    expect(target).toBe(16);
    expect(decks.find((entry) => entry.name === "Golem Night Witch")!.status).toBe("ready");
    expect(decks.find((entry) => entry.name === "Hog 2.6")!.status).not.toBe("ready");
    expect(upgrades[0]).toMatchObject({ card: { id: id.get("fireball") }, from: 13, to: 16, decks: 2 });
    const best = (await site.player(me)).bestDecks;
    expect(new Set(best.map((entry) => entry.archetype)).size).toBe(3);
    const duel = await site.duel(me);
    const used = duel.decks.flatMap((entry) => entry.cards.map((card) => card.id));
    expect(new Set(used).size).toBe(used.length);
  });
  it("finds players by the start of their name, by tag, and beyond the ledger", async () => {
    const ledger = new Ledger(":memory:"); const site = service(ledger);
    ledger.see("#2222", { name: "Ann", trophies: 6000 }); ledger.see("#2228", { name: "annie", trophies: 9000 }); ledger.see("#2289", { name: "Joanna" });
    expect((await site.search("ann")).map((hit) => hit.name)).toEqual(["Ann", "annie"]);
    expect(await site.search("#2228")).toMatchObject([{ name: "annie" }]);
    profiles.set("#PPP2222", profile("#PPP2222", everything()));
    expect(await site.search("#PPP2222")).toMatchObject([{ tag: "#PPP2222", clan: "Clan", trophies: 7000 }]);
    expect(await site.search("#PPP2")).toEqual([]);
    expect(await site.search("a")).toEqual([]);
  });
});

describe("battle archive", () => {
  const me = "#PPP2"; const rival = "#CCC8"; const june = (day: number) => Date.UTC(2026, 5, day, 18);
  const tokens = (cards: string) => api(deck(cards)).map(cardToken);
  let folder: string; let file: string;
  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), "site-archive-")); file = path.join(folder, "archive.sqlite");
    const old = (day: number, won: boolean, other = rival, mode = "Ladder") => ({ t: june(day), mode, winner: won ? me : other, loser: won ? other : me, winnerCards: tokens(won ? HOG : GOLEM), loserCards: tokens(won ? GOLEM : HOG) });
    writeArchive(file, [old(2, true), old(4, true), old(6, false, "#2222"), old(8, true, rival, "Ranked1v1_NewArena"), old(20, true, rival, "DraftMode")]);
    profiles.set(me, profile(me, everything())); profiles.set(rival, profile(rival, everything()));
    // The game's own log still holds the battle of 8 June, with its score, next to two from this week.
    logs.set(me, [
      battle(NOW - 60_000, [seat(me, 0, HOG)], [seat(rival, 1, XBOW)]), battle(NOW - 3_600_000, [seat(me, 0, HOG)], [seat(rival, 2, XBOW)]),
      battle(june(8), [seat(me, 3, HOG)], [seat(rival, 1, GOLEM)]),
    ]);
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it("adds older battles to a profile under their own dates and leaves form and streaks alone", async () => {
    const data = await service(undefined, { archive: file }).player(me);
    expect(data.overall).toEqual({ games: 7, wins: 4, losses: 3, draws: 0 });
    expect(data.archive).toEqual({ from: new Date(june(2)).toISOString(), to: new Date(june(20)).toISOString(), tally: { games: 4, wins: 3, losses: 1, draws: 0 } });
    expect(data.since).toBe(new Date(june(8)).toISOString());
    expect(data.recent.map((row) => row.crowns)).toEqual([[0, 1], [0, 2], [3, 1]]);
    expect(data.rivals[0]).toMatchObject({ tag: rival, name: "Name CCC8", tally: { games: 6, wins: 4, losses: 2 }, streak: -2, recent: ["loss", "loss", "win"] });
    expect(data.byMode.map(({ mode, tally }) => [mode, tally.games])).toEqual([["Ranked", 3], ["Trophy Road", 3], ["Draft", 1]]);
    // A drafted deck is not one the player brought.
    expect(data.decks).toMatchObject([{ tally: { games: 6 } }]);
    expect(data.archetypes.find((row) => row.archetype === "Golem")!.tally.games).toBe(4);
  });
  it("pages back into the archive without a made-up score", async () => {
    const site = service(undefined, { archive: file });
    const { battles } = await site.battles(me, { before: String(NOW - 7_200_000) });
    expect(battles.map((row) => [row.at.slice(0, 10), row.result, row.crowns, row.archived ?? false])).toEqual([
      ["2026-06-20", "win", null, true], ["2026-06-08", "win", [3, 1], false], ["2026-06-06", "loss", null, true], ["2026-06-04", "win", null, true], ["2026-06-02", "win", null, true],
    ]);
    expect(battles[2]!.opponents[0]).toMatchObject({ tag: "#2222", name: "#2222", crowns: null, level: 14 });
    expect((await site.battles(me, { mode: "Trophy Road" })).battles).toHaveLength(3);
  });
  it("counts the archive in a rivalry from both sides", async () => {
    const site = service(undefined, { archive: file });
    const one = await site.versus(me, rival); const two = await site.versus(rival, me);
    expect(one).toMatchObject({ tally: { games: 6, wins: 4, losses: 2 }, streak: -2, crowns: [3, 4], archive: { tally: { games: 3, wins: 3 } } });
    expect(two).toMatchObject({ tally: { games: 6, wins: 2, losses: 4 }, streak: 2, crowns: [4, 3], archive: { tally: { games: 3, losses: 3 } } });
    expect(new Set(one.battles.map((row) => row.id))).toEqual(new Set(two.battles.map((row) => row.id)));
  });
  it("is the same site as before when the file is missing", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const data = await service(undefined, { archive: path.join(folder, "nowhere.sqlite") }).player(me);
    expect(data).toMatchObject({ archive: null, overall: { games: 3 } });
    quiet.mockRestore();
  });
});

describe("the web side", () => {
  it("answers with the contract's status codes and cache rules", async () => {
    profiles.set("#PPP2", profile("#PPP2", everything()));
    const app = express().use(createSiteRouter(service(), { lookups: [2, 100] }));
    expect((await request(app).get("/api/site/home").expect(200)).headers["cache-control"]).toContain("s-maxage=300");
    expect((await request(app).get("/api/players/PPP2").expect(200)).headers["cache-control"]).toContain("private");
    expect((await request(app).get("/api/players/not-a-tag").expect(400)).body).toMatchObject({ code: "BAD_TAG" });
    expect((await request(app).get("/api/players/9PPP").expect(404)).body).toMatchObject({ code: "NOT_FOUND" });
    // Reopening someone costs nothing; a third new player does.
    await request(app).get("/api/players/PPP2/decks").expect(200);
    expect((await request(app).get("/api/players/8PPP").expect(429)).body).toMatchObject({ code: "RATE_LIMITED" });
  });
  it("counts a household as one visitor", () => {
    expect(clientKey("::ffff:203.0.113.9")).toBe("203.0.113.9");
    expect(clientKey("2001:db8:1:2:aaaa::1")).toBe(clientKey("2001:0db8:1:2::9"));
    expect(clientKey("2001:db8:1:3::1")).not.toBe(clientKey("2001:db8:1:2::1"));
    let at = 0; const budget = new Budget([{ count: 2, windowMs: 1000 }], () => at);
    expect([budget.spend("a"), budget.spend("a"), budget.spend("a"), budget.spend("b")]).toEqual([0, 0, 1, 0]);
    at = 1000; expect(budget.spend("a")).toBe(0);
  });
});

describe("names and seeds", () => {
  it("calls decks what players call them", () => {
    const name = (cards: string) => deckNames(deck(cards), index)[0];
    expect(name(GOLEM)).toBe("Golem Night Witch");
    expect(name(PEKKA)).toBe("P.E.K.K.A Bridge Spam");
    expect(name(LAVA)).toBe("LavaLoon");
    expect(name(GIANT)).toBe("Giant Double Prince");
    expect(name(RG)).toBe("Royal Giant Fisherman");
    expect(name(HOG)).toBe("Hog Rider 2.6 Cycle");
    expect(name("miner wall-breakers knight magic-archer bomb-tower spear-goblins tornado the-log")).toBe("Miner Wall Breakers");
  });
  it("ships famous decks that are all real", () => {
    const file = JSON.parse(readFileSync(path.join(repoRoot, "data/catalog/famous-decks.json"), "utf8")) as { decks: { name: string; cards: string[]; source: string }[] };
    const loaded = loadSeeds(repoRoot, index);
    expect(file.decks.every((entry) => entry.cards.length === 8 && entry.source.startsWith("https://"))).toBe(true);
    expect(loaded.classics.filter((entry) => entry.labels.includes("Famous")).map((entry) => entry.name)).toEqual(file.decks.map((entry) => entry.name));
    expect(loaded.twentyWins.length).toBeGreaterThan(100);
  });
  it("puts special cards in the slots the game expects", () => {
    expect(slotOrder(deck("hog-rider little-prince zap:e cannon"), index).map((card) => index.get(card.id)!.key)).toEqual(["zap", "little-prince", "hog-rider", "cannon"]);
    const cards = (levels: number[]) => ["knight", "ice-golem", "archers", "zap"].map((key, at) => ({ id: id.get(key)!, evolutionLevel: levels[at] }));
    expect(currentDeck(cards([3, 2, 1, 1]), new Set()).map((card) => card.form)).toEqual(["evolution", "hero", "evolution", "base"]);
  });
});
