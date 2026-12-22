import { readFileSync } from "node:fs";
import type { ArenaCard, FitDeck, SiteCard } from "@draft-royale/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { filled, toSiteDeck, toSlots, type Slots } from "../../arena/decks/deckForms";
import { anotherDeck, cardCount, decodeDuel, duelPath, emptyDuel, encodeDuel, fillDuel, holders, keepDuel, moveCard, readDuel, readyDecks, savedDuels, saveDuel, swapIn, takeCard } from "./duel-board";

const catalog = (JSON.parse(readFileSync(new URL("../../../../../data/catalog/arena-catalog.json", import.meta.url), "utf8")) as { cards: ArenaCard[] }).cards;
const cards = new Map(catalog.map((card) => [card.id, card])); const id = (key: string) => catalog.find((card) => card.key === key)!.id;
const deck = (keys: string): SiteCard[] => keys.split(" ").map((key) => ({ id: id(key), form: "base" }));
const fit = (keys: string, winRate = .55): FitDeck => ({ ...toSiteDeck(deck(keys), cards), stat: { games: 500, winRate, usage: .1 }, fit: 100, status: "ready", averageLevel: 14, missing: [], lockedForms: [], upgrades: [] });
const A = "hog-rider musketeer cannon ice-golem ice-spirit skeletons fireball the-log"; const B = "golem baby-dragon night-witch lumberjack tornado lightning barbarian-barrel mega-minion";
const C = "x-bow tesla archers knight electro-spirit arrows rocket bats"; const D = "balloon miner inferno-dragon bowler guards zap poison valkyrie"; const E = "giant prince musketeer dark-prince zap fireball bomber minions";
const pool = { decks: [A, B, C, D, E].map((keys) => fit(keys)), cards };
const start = (...decks: string[]) => emptyDuel().decks.map((slots, index) => decks[index] ? toSlots(deck(decks[index]!), cards) : slots);
const unique = (decks: readonly Slots[]) => { const all = decks.flatMap((slots) => filled(slots).map((card) => card.id)); return new Set(all).size === all.length; };
beforeEach(() => { const kept = new Map<string, string>(); vi.stubGlobal("localStorage", { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) }); });
afterEach(() => vi.unstubAllGlobals());

describe("a duel set", () => {
  it("moves a card out of the deck that had it", () => {
    const next = takeCard(start(A), 1, id("cannon"), cards)!;
    expect(holders(next).get(id("cannon"))).toBe(1); expect(cardCount(next)).toBe(8); expect(filled(next[0]!)).toHaveLength(7);
  });
  it("leaves both decks alone when there is no room", () => { expect(takeCard(start(A, B), 1, id("cannon"), cards)).toBeNull(); });
  it("swaps cards between two full decks", () => {
    const before = start(A, B); const next = moveCard(before, { deck: 0, slot: 4 }, { deck: 1, slot: 5 }, cards)!;
    expect(next[1]![5]!.id).toBe(before[0]![4]!.id); expect(next[0]![4]!.id).toBe(before[1]![5]!.id); expect(readyDecks(next)).toBe(2);
  });
  it("trades cards when the deck is full, so both decks stay full", () => {
    const before = start(A, B); const slot = before[1]!.findIndex((card) => card?.id === id("lightning")); const next = swapIn(before, 1, id("cannon"), slot, cards)!;
    expect(holders(next).get(id("cannon"))).toBe(1); expect(holders(next).get(id("lightning"))).toBe(0); expect(readyDecks(next)).toBe(2); expect(unique(next)).toBe(true);
    const fresh = swapIn(before, 1, id("monk"), slot, cards)!; expect(holders(fresh).get(id("monk"))).toBe(1); expect(holders(fresh).has(id("lightning"))).toBe(false); expect(readyDecks(fresh)).toBe(2);
  });
  it("does not put a second Champion in a deck", () => {
    const before = start("monk", "golden-knight knight"); const slot = before[0]!.findIndex(Boolean); expect(moveCard(before, { deck: 0, slot }, { deck: 1, slot: 2 }, cards)).toBeNull();
  });
  it("survives a trip through a link", () => {
    const decks = start(A, "prince", "", C); expect(decodeDuel(encodeDuel(decks))).toEqual(decks); expect(duelPath(emptyDuel().decks)).toBe("/build/duel"); expect(duelPath(decks, "War & more")).toContain("&name=War%20%26%20more");
  });
  it("refuses broken links and drops a card that is there twice", () => {
    for (const bad of ["", "...", "abc", "1-2-3", "26000000-0-0-0-0-0-0-x"]) expect(decodeDuel(bad)).toBeNull();
    const twice = decodeDuel("26000000-0-0-0-0-0-0-0.26000000-26000001-0-0-0-0-0-0")!; expect(cardCount(twice)).toBe(2);
  });
  it("fills an empty set with four decks that share nothing", () => { const next = fillDuel(emptyDuel().decks, pool); expect(readyDecks(next)).toBe(4); expect(unique(next)).toBe(true); });
  it("keeps what was picked and never repeats it", () => {
    const next = fillDuel(start("musketeer", A.replace("musketeer", "archers")), pool);
    expect(holders(next).get(id("musketeer"))).toBe(0); expect(readyDecks(next)).toBe(4); expect(unique(next)).toBe(true);
    expect(new Set(filled(next[1]!).map((card) => card.id))).toEqual(new Set(deck(A.replace("musketeer", "archers")).map((card) => card.id)));
  });
  it("finishes a started deck with the real deck it comes from", () => { expect(new Set(filled(fillDuel(start("golem night-witch"), pool)[0]!).map((card) => card.id))).toEqual(new Set(deck(B).map((card) => card.id))); });
  it("offers a different deck that still fits beside the others", () => {
    const next = anotherDeck(start(A, B), 0, pool)!; expect(unique(next)).toBe(true); expect(filled(next[0]!).some((card) => card.id === id("hog-rider"))).toBe(false); expect(anotherDeck(start(A, B, C, D), 0, pool)).toBeNull();
  });
  it("keeps the board and saves sets by name", () => {
    expect(readDuel()).toBeNull(); keepDuel(emptyDuel()); expect(readDuel()).toEqual(emptyDuel());
    const board = { id: null, name: "War", decks: start(A) }; keepDuel(board); expect(readDuel()).toEqual(board);
    const saved = saveDuel(board); saveDuel({ ...board, id: saved, name: "War 2" }); expect(savedDuels().map((entry) => entry.name)).toEqual(["War 2"]);
  });
});
