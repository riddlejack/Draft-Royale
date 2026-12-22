import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ArenaCard, SiteCard } from "@draft-royale/shared";
import { ClashApiError, Ledger, type ApiBattle, type ApiCard, type ApiSeat } from "@draft-royale/ledger";
import { repoRoot } from "../config.js";
import { adapt } from "./recommend.js";
import { cardIndex, loadSeeds, playedOrder, slotOrder } from "./seeds.js";
import { createSiteService } from "./service.js";

const catalog = (JSON.parse(readFileSync(path.join(repoRoot, "data/catalog/arena-catalog.json"), "utf8")) as { cards: ArenaCard[] }).cards;
const index = cardIndex(catalog);
const id = new Map([...index.values()].map((card) => [card.key, card.id]));
const deck = (keys: string): SiteCard[] => keys.split(" ").map((token) => { const [key, form] = token.split(":"); return { id: id.get(key!)!, form: form === "e" ? "evolution" : form === "h" ? "hero" : "base" }; });
const keysOf = (cards: readonly SiteCard[]) => cards.map((card) => index.get(card.id)!.key);
const GOOD = "skeletons:e ice-golem:h cannon:e hog-rider musketeer ice-spirit fireball the-log";
const STREAK = "pekka battle-ram bandit royal-ghost electro-wizard magic-archer poison zap";
const LOSER = "golem night-witch lumberjack baby-dragon mega-minion tornado lightning barbarian-barrel";
const FILL = "x-bow tesla archers knight skeletons electro-spirit fireball the-log";

const NOW = Date.UTC(2026, 11, 22, 12); const ME = "#PPP2"; const FOE = "#CCC8";
const TAGS = "0289PYLQGRJCUV";
const tagFor = (value: number) => `#8${[1, 14, 196, 2744].map((step) => TAGS[Math.floor(value / step) % 14]).join("")}`;
const api = (cards: string): ApiCard[] => deck(cards).map((card) => ({ id: card.id, level: 14, maxLevel: 14, ...(card.form === "base" ? {} : { evolutionLevel: card.form === "evolution" ? 1 : 2 }) }));
const seat = (tag: string, crowns: number, cards: string, over: Partial<ApiSeat> = {}): ApiSeat => ({ tag, name: `Name ${tag.slice(1)}`, crowns, cards: api(cards), ...over });
let at = 0;
const battle = (team: ApiSeat[], opponent: ApiSeat[], over: Partial<ApiBattle> = {}): ApiBattle => ({ type: "pathOfLegend", battleTime: new Date(NOW - 3_600_000 - (at += 1) * 1000).toISOString().replace(/[-:]/g, ""), deckSelection: "collection", gameMode: { id: 72000450, name: "Ranked1v1_NewArena" }, team, opponent, ...over });
/** So many games by so many people, `rate` of every ten won. */
const played = (cards: string, games: number, people: number, rate: number, from: number) => Array.from({ length: games }, (_, game) => battle([seat(tagFor(from + game % people), game % 10 < rate ? 1 : 0, cards)], [seat(tagFor(1000 + from + game % 200), game % 10 < rate ? 0 : 1, FILL)]));

const opened: { close(): void }[] = [];
afterEach(() => { for (const entry of opened.splice(0)) entry.close(); });
const everything = (): ApiCard[] => catalog.map((card) => ({ id: card.id, level: 14, maxLevel: 14, evolutionLevel: 3 }));
function site({ battles = [] as ApiBattle[], log = [] as ApiBattle[], cards = everything(), profile = {} as object, ledger = new Ledger(":memory:"), seeds = { classics: [], twentyWins: [] } as ReturnType<typeof loadSeeds> } = {}) {
  ledger.ingest(battles);
  const made = createSiteService({
    catalog, seeds, ledger, archive: null, now: () => NOW, refreshMs: 0,
    api: { get: async <T,>(url: string): Promise<T> => { if (!url.includes("PPP2")) throw new ClashApiError(404, "gone"); return (url.endsWith("/battlelog") ? log : { tag: ME, name: "Me", trophies: 7000, bestTrophies: 7100, kingTowerLevel: 14, cards, currentDeck: [], ...profile }) as T; } },
  });
  opened.push(made);
  return made;
}

describe("deck strength", () => {
  // One player on a 40-game run with two friends who tried the deck; twenty players who win six in ten; twenty who lose.
  const battles = [...played(STREAK, 40, 1, 10, 0), ...played(STREAK, 4, 2, 5, 40), ...played(GOOD, 120, 20, 6, 100), ...played(LOSER, 120, 20, 3, 200)];
  it("does not let one player's streak lead a shelf", async () => {
    const { decks } = await site({ battles }).shelf("ranked");
    expect(keysOf(decks[0]!.cards)).toContain("hog-rider");
    expect(decks[0]!.stat).toMatchObject({ games: 120, players: 20 });
    expect(decks[0]!.stat!.winRate).toBeGreaterThan(0.54); expect(decks[0]!.stat!.winRate).toBeLessThan(0.6);
    expect(decks.find((entry) => keysOf(entry.cards).includes("pekka"))!.stat).toBeNull();
    expect(decks.some((entry) => keysOf(entry.cards).includes("golem"))).toBe(false);
  });
  it("holds each player to a few games when many play the deck", async () => {
    // Eleven people break even; a twelfth wins all of forty.
    const { decks } = await site({ battles: [...played(GOOD, 110, 11, 5, 0), ...played(GOOD, 40, 1, 10, 50)] }).shelf("ranked");
    expect(decks[0]!.stat!.games).toBe(150);
    expect(decks[0]!.stat!.winRate).toBeLessThan(0.56);
  });
  it("never recommends a losing deck or one a single player wins with", async () => {
    const made = site({ battles });
    const all = [...(await made.playerDecks(ME)).decks, ...(await made.player(ME)).bestDecks, ...(await made.duel(ME)).decks];
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((entry) => !keysOf(entry.cards).includes("golem") && (entry.stat?.winRate ?? 0.5) >= 0.48)).toBe(true);
  });
});

describe("young accounts", () => {
  const seeds = loadSeeds(repoRoot, index);
  const starter = "knight archers giant musketeer mini-pekka fireball arrows minions goblins spear-goblins skeletons bomber witch prince valkyrie zap cannon baby-dragon skeleton-army hog-rider goblin-barrel barbarians wizard tombstone bats";
  const cards = starter.split(" ").map((key, order): ApiCard => ({ id: id.get(key)!, level: 6 + order % 3, maxLevel: 16 }));
  it("get decks made only of cards they own, playable ones first", async () => {
    const made = site({ battles: played(GOOD, 120, 20, 6, 0), cards, profile: { trophies: 2100 }, seeds });
    const owned = new Set(cards.map((card) => card.id));
    const { bestDecks } = await made.player(ME); const { decks } = await made.playerDecks(ME);
    expect(bestDecks).toHaveLength(3);
    for (const entry of [...bestDecks, ...decks.slice(0, 5)]) {
      expect(entry.status).not.toBe("far");
      expect(entry.cards.every((card) => owned.has(card.id) && card.form === "base")).toBe(true);
    }
    const duel = (await made.duel(ME)).decks; const used = duel.flatMap((entry) => entry.cards.map((card) => card.id));
    expect(duel.length).toBeGreaterThan(1); expect(new Set(used).size).toBe(used.length);
  });
  it("are offered what players near their trophies win with", async () => {
    const mine = "giant witch musketeer mini-pekka fireball arrows minions prince"; const ladder = { type: "PvP", gameMode: { id: 72000006, name: "Ladder" } };
    const battles = Array.from({ length: 6 }, (_, game) => battle([seat(tagFor(game % 2), 1, mine, { startingTrophies: 2300 })], [seat(tagFor(500 + game), 0, FILL, { startingTrophies: 2300 })], ladder));
    const { decks } = await site({ battles, cards, profile: { trophies: 2100 } }).playerDecks(ME);
    expect(keysOf(decks[0]!.cards).sort()).toEqual(mine.split(" ").sort());
  });
  it("swap a missing card for a similar one, but never the win condition", () => {
    const owned = new Map(cards.map((card) => [card.id, { id: card.id, level: card.level!, evolution: false, hero: false }]));
    const made = adapt(deck(GOOD), owned, index, 6)!;
    expect(keysOf(made)).toContain("hog-rider"); expect(made.every((card) => owned.has(card.id) && card.form === "base")).toBe(true);
    expect(adapt(deck(FILL), owned, index, 6)).toBeNull();
  });
});

describe("what counts as a battle", () => {
  const boat = (side: "attacker" | "defender", mine: number, theirs: number) => {
    const long = { cards: catalog.slice(0, 12).map((card) => ({ id: card.id, level: 14, maxLevel: 14 })) };
    return battle([seat(ME, mine, GOOD, side === "defender" ? long : {})], [seat(FOE, theirs, STREAK, side === "attacker" ? long : {})], { type: "boatBattle", gameMode: { id: 72000266, name: "ClanWar_BoatBattle" } });
  };
  const log = [boat("defender", 0, 3), boat("defender", 0, 3), boat("attacker", 2, 0), battle([seat(ME, 1, GOOD)], [seat(FOE, 0, STREAK)])];
  it("leaves out a boat's defence, and does not make an attack a rivalry", async () => {
    const page = await site({ log }).player(ME);
    expect(page.overall).toEqual({ games: 2, wins: 2, losses: 0, draws: 0 });
    expect(page.byMode.map((entry) => entry.mode).sort()).toEqual(["Boat Battle", "Ranked"]);
    expect(page.rivals).toEqual([]);
  });
  it("does the same from the ledger alone", async () => {
    const page = await site({ battles: log }).player(ME);
    expect(page.overall).toEqual({ games: 2, wins: 2, losses: 0, draws: 0 });
  });
  const rounds = (...crowns: number[]) => crowns.map((value) => ({ crowns: value }));
  const duel = (mine: Partial<ApiSeat>, theirs: Partial<ApiSeat>) => battle([seat(ME, 3, GOOD, { cards: [], ...mine })], [seat(FOE, 3, GOOD, { cards: [], ...theirs })], { type: "competitiveDuel", deckSelection: "quadDeckPick", gameMode: { id: 72000314, name: "Competitive_Multideck" } });
  it("decides a duel by rounds, and leaves out stored ones without them that look drawn", async () => {
    const lost = duel({ rounds: rounds(0, 3, 0) }, { rounds: rounds(1, 1, 1) });
    const page = await site({ log: [lost], battles: [duel({}, {})] }).player(ME);
    expect(page.recent).toMatchObject([{ mode: "Duel", result: "loss", crowns: [1, 2] }]);
    const kept = await site({ battles: [lost] }).player(ME);
    expect(kept.recent).toMatchObject([{ result: "loss", crowns: [1, 2] }]);
  });
  it("keeps the decks of the last duel, and only those that share no card", async () => {
    const cards = (from: number) => Array.from({ length: 8 }, (_, index) => ({ id: 26000000 + from + index, evolutionLevel: index ? 0 : 1 }));
    const played = duel({ rounds: [{ crowns: 1, cards: cards(0) }, { crowns: 1, cards: cards(8) }, { crowns: 1, cards: cards(4) }] }, { rounds: rounds(0, 0, 0) });
    expect((await site({ log: [played] }).duel(ME)).played!.decks.map((deck) => [deck.length, deck[0]])).toEqual([[8, { id: 26000000, form: "evolution" }], [8, { id: 26000008, form: "evolution" }]]);
    expect((await site({ log: [] }).duel(ME)).played).toBeNull();
  });
  it("calls no card a nemesis or a victim on an even record", async () => {
    const even = Array.from({ length: 8 }, (_, game) => battle([seat(ME, game % 2, GOOD)], [seat(tagFor(game), 1 - game % 2, STREAK)]));
    const page = await site({ log: even }).player(ME);
    expect([page.nemeses, page.victims]).toEqual([[], []]);
  });
});

describe("profile facts", () => {
  const card = async (profile: object) => (await site({ profile }).player(ME)).player;
  it("shows a world rank only while it belongs to this season", async () => {
    expect((await card({ currentPathOfLegendSeasonResult: { leagueNumber: 6, trophies: 0, rank: 2393 } })).ranked).toEqual({ league: 6, trophies: 0, rank: null });
    expect((await card({ currentPathOfLegendSeasonResult: { leagueNumber: 7, trophies: 2410, rank: 88 } })).ranked!.rank).toBe(88);
  });
  it("counts seasonal trophies past the end of Trophy Road, and only there", async () => {
    const progress = { "seasonal-trophy-road-202612": { trophies: 14598, bestTrophies: 14629 } };
    expect(await card({ trophies: 14000, bestTrophies: 14000, progress })).toMatchObject({ trophies: 14598, bestTrophies: 14629 });
    // Everyone's seasonal road starts at 14,000.
    expect(await card({ trophies: 2631, bestTrophies: 2631, progress: { "seasonal-trophy-road-202612": { trophies: 14000, bestTrophies: 0 } } })).toMatchObject({ trophies: 2631, bestTrophies: 2631 });
  });
});

describe("slot order", () => {
  const order = (cards: string) => slotOrder(deck(cards), index).slice(0, 3).map((card) => `${index.get(card.id)!.key}${card.form === "base" ? "" : `:${card.form[0]}`}`);
  it("keeps the hero slot free of a second evolution, and the evolution slot free of a hero", () => {
    expect(order("royal-giant:e hunter:e skeletons fisherman fireball the-log electro-spirit royal-ghost")).toEqual(["royal-giant:e", "skeletons", "hunter:e"]);
    expect(order("knight:h hog-rider cannon musketeer")).toEqual(["hog-rider", "knight:h", "cannon"]);
    expect(order("knight:h cannon:e hog-rider skeletons:e")).toEqual(["cannon:e", "knight:h", "skeletons:e"]);
  });
  it("trusts the order a deck was played in only when its special cards work there", () => {
    const right = deck("royal-giant:e skeletons hunter:e fisherman"); const wrong = deck("royal-giant:e hunter:e skeletons fisherman");
    expect(playedOrder(right, index)).toEqual(right);
    expect(playedOrder(wrong, index)).toEqual(right);
  });
});
