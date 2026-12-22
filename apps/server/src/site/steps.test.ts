import { readFileSync } from "node:fs";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import type { ArenaCard } from "@draft-royale/shared";
import { Ledger, type ApiBattle, type ApiSeat } from "@draft-royale/ledger";
import { repoRoot } from "../config.js";
import { createSiteRouter } from "./router.js";
import { createSiteService } from "./service.js";
import { leagueLabel, trophyLabel } from "./shelves.js";

const catalog = (JSON.parse(readFileSync(path.join(repoRoot, "data/catalog/arena-catalog.json"), "utf8")) as { cards: ArenaCard[] }).cards;
const plain = catalog.filter((card) => card.rarity !== "champion" && typeof card.elixir === "number").map((card) => card.id);
const NOW = Date.UTC(2026, 11, 22, 12); const TAGS = "0289PYLQGRJCUV";
const tagFor = (value: number) => `#8${[1, 14, 196, 2744].map((step) => TAGS[Math.floor(value / step) % 14]).join("")}`;
/** Deck number `at`: eight cards in a row, so a hundred of them are all different. */
const cards = (at: number) => Array.from({ length: 8 }, (_, slot) => ({ id: plain[(at + slot * 3) % plain.length]!, level: 14, maxLevel: 14 }));
let clock = 0;
/** `decks` decks, each played `games` times by a dozen people in one place. */
function place(decks: number, games: number, over: Partial<ApiBattle>, trophies: number | undefined, from = 0): ApiBattle[] {
  return Array.from({ length: decks * games }, (_, at) => {
    const seat = (who: number, deck: number, crowns: number): ApiSeat => ({ tag: tagFor(who), name: "x", crowns, startingTrophies: trophies, cards: cards(from + deck % decks) });
    const won = Math.floor(at / decks) % 2;
    return { battleTime: new Date(NOW - 3_600_000 - (clock += 1) * 100).toISOString().replace(/[-:]/g, ""), deckSelection: "collection", ...over, team: [seat(at % 13, at, won)], opponent: [seat(100 + at % 13, at + 1, 1 - won)] };
  });
}
const ranked = (league: number): Partial<ApiBattle> => ({ type: "pathOfLegend", leagueNumber: league, gameMode: { id: 72000450, name: "Ranked1v1_NewArena" } });
const ladder: Partial<ApiBattle> = { type: "PvP", leagueNumber: 1, gameMode: { id: 72000006, name: "Ladder" } };

const opened: { close(): void }[] = [];
afterEach(() => { for (const entry of opened.splice(0)) entry.close(); });
function site(battles: ApiBattle[]) {
  const ledger = new Ledger(":memory:"); ledger.ingest(battles);
  const made = createSiteService({ catalog, seeds: { classics: [], twentyWins: [] }, ledger, archive: null, api: { get: async () => { throw new Error("no game"); } }, now: () => NOW, refreshMs: 0 });
  opened.push(made); return made;
}
const steps = async (made: ReturnType<typeof site>, key: string) => (await made.home()).shelves.find((shelf) => shelf.key === key)?.steps;

describe("leagues and trophies", () => {
  it("shows a league with enough proven decks and joins thin ones to the next one down", async () => {
    // Royal Champion says little on its own; two decks in Master I join the step above.
    const made = site([...place(14, 40, ranked(7), 2100), ...place(14, 40, ranked(7), 2500, 20), ...place(3, 40, ranked(6), undefined, 40), ...place(14, 40, ranked(5), undefined, 40), ...place(14, 40, ranked(3), undefined, 60), ...place(2, 40, ranked(1), undefined, 60)]);
    expect((await steps(made, "ranked"))!.map(({ key, label }) => [key, label])).toEqual([
      ["ranked-8", "Top players, 2,400+"], ["ranked-7", "Ultimate Champion"], ["ranked-5", "Grand Champion to Royal Champion"], ["ranked-1", "Master I to Champion"],
    ]);
    const top = await made.shelf("ranked-8"); const last = await made.shelf("ranked-7");
    expect(top.shelf).toMatchObject({ label: "Ranked: Top players, 2,400+", parent: "ranked", games: 14 * 40 * 2 }); expect(last.shelf.games).toBe(14 * 40 * 4);
    for (const { decks } of [top, last]) expect(decks.every((deck) => deck.stat!.players! >= 10)).toBe(true);
    // An address from before the leagues were joined leads to where they are now.
    expect((await made.shelf("ranked-6")).shelf.key).toBe("ranked-5"); expect((await made.shelf("ranked-4")).shelf.key).toBe("ranked-1");
    expect((await made.home()).shelves.some((shelf) => shelf.parent)).toBe(false);
  });
  it("counts nothing but Ranked as a league, though the game calls every battle league 1", async () => {
    const made = site([...place(14, 40, ranked(7), 2100), ...place(20, 40, ladder, 9100)]);
    expect((await steps(made, "ranked"))!.map(({ key }) => key)).toEqual(["ranked-7"]);
    expect((await made.shelf("ranked-1")).shelf.key).toBe("ranked");
  });
  it("splits Trophy Road by trophies, and not at all when one stretch has everything", async () => {
    const made = site([...place(14, 40, ladder, 13_200), ...place(3, 40, ladder, 12_100, 20), ...place(14, 40, ladder, 10_400, 30), ...place(4, 40, ladder, 4000, 50)]);
    expect((await steps(made, "ladder"))!.map(({ key, label }) => [key, label])).toEqual([["ladder-13000", "13,000+"], ["ladder-0", "Under 13,000"]]);
    expect((await made.shelf("ladder-12000")).shelf).toMatchObject({ key: "ladder-0", label: "Trophy Road: Under 13,000" });
    expect(await steps(site(place(14, 40, ladder, 13_200)), "ladder")).toBeUndefined();
  });
  it("names joined steps plainly", () => {
    expect([leagueLabel(1, 3), leagueLabel(4, 4), leagueLabel(4, 6), leagueLabel(7, 8), leagueLabel(2, 4)]).toEqual(["Master I to III", "Champion", "Champion to Royal Champion", "Ultimate Champion", "Master II to Champion"]);
    expect([trophyLabel(13, 20), trophyLabel(10, 12), trophyLabel(0, 7)]).toEqual(["13,000+", "10,000 to 12,999", "Under 8,000"]);
  });
});

describe("long lists", () => {
  it("come a page at a time, and whole when a filter needs them", async () => {
    const made = site(place(100, 40, ranked(7), 2100)); const app = express().use(createSiteRouter(made));
    const first = (await request(app).get("/api/site/decks/ranked").expect(200)).body; const all = (await request(app).get("/api/site/decks/ranked?all=1").expect(200)).body;
    expect(first.decks).toHaveLength(80); expect(first.shelf.count).toBe(all.decks.length); expect(all.decks.length).toBeGreaterThan(80); expect(all.decks.slice(0, 80)).toEqual(first.decks);
  });
  it("mix every mode, each deck once with the numbers from where it is played most", async () => {
    const made = site([...place(14, 40, ranked(7), 2100), ...place(20, 20, ladder, 9000)]); const { shelf, decks } = await made.shelf("all");
    expect(shelf).toMatchObject({ key: "all", label: "All modes" }); expect(new Set(decks.map((deck) => deck.key)).size).toBe(decks.length);
    expect(decks).toHaveLength(20); expect(decks.filter((deck) => deck.stat!.games === 80)).toHaveLength(14);
  });
});
