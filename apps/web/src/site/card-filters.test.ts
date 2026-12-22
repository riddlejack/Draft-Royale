import { readFileSync } from "node:fs";
import type { ArenaCard, OwnedCard, SiteDeck } from "@draft-royale/shared";
import { describe, expect, it } from "vitest";
import { activeCount, cardNumbers, countWith, matches, nameMatch, NO_FILTERS, sortCards, type CardFilters } from "./card-filters";

const { cards } = JSON.parse(readFileSync(new URL("../../../../data/catalog/arena-catalog.json", import.meta.url), "utf8")) as { cards: ArenaCard[] };
const find = (filters: Partial<CardFilters>, owned?: ReadonlyMap<number, OwnedCard>) => cards.filter((card) => matches(card, { ...NO_FILTERS, ...filters }, owned)).map((card) => card.key);
const id = (key: string) => cards.find((card) => card.key === key)!.id;

describe("card filters", () => {
  it("shows every card when nothing is picked", () => { expect(find({})).toHaveLength(cards.length); expect(activeCount(NO_FILTERS)).toBe(0); });
  it("takes any choice inside a group and asks for all across groups", () => {
    const list = find({ rarity: ["legendary", "champion"], moves: ["air"], range: ["ranged"] });
    expect(list).toContain("inferno-dragon"); expect(list).not.toContain("phoenix"); expect(list).not.toContain("baby-dragon");
  });
  it("asks for cards that are both when two roles are picked", () => { expect(find({ roles: ["splash", "tank"] })).toEqual(["mega-knight"]); });
  it("groups the dearest cards and treats the Furnace as a troop", () => {
    expect(find({ elixir: [7] })).toEqual(expect.arrayContaining(["golem", "three-musketeers", "pekka"])); expect(find({ elixir: [1], type: ["spell"] })).toEqual([]);
    expect(find({ type: ["building"] })).not.toContain("furnace"); expect(find({ type: ["troop"] })).toContain("furnace");
  });
  it("finds names by start, by word, by first letters and without dots", () => {
    expect(nameMatch("P.E.K.K.A", "pekka")).toBe(0); expect(nameMatch("Mini P.E.K.K.A", "pekka")).toBe(2); expect(nameMatch("Mega Knight", "mk")).toBe(2); expect(nameMatch("X-Bow", "x bow")).not.toBeNull(); expect(nameMatch("Knight", "golem")).toBeNull();
    expect(nameMatch("Inferno Dragon", "n")).toBeNull();
  });
  it("filters on the player's own levels", () => {
    const owned = new Map([[id("knight"), { id: id("knight"), level: 14, evolution: false, hero: false }]]);
    expect(find({ level: "14" }, owned)).toEqual(["knight"]); expect(find({ level: "none" }, owned)).toHaveLength(cards.length - 1); expect(find({ level: "14" })).toHaveLength(cards.length);
  });
  it("counts what a choice would leave", () => {
    expect(countWith(cards, NO_FILTERS, "rarity", "champion")).toBe(find({ rarity: ["champion"] }).length);
    expect(countWith(cards, { ...NO_FILTERS, roles: ["tank"] }, "roles", "splash")).toBe(1);
  });
  it("sorts both ways and keeps cards without a number last", () => {
    const up = sortCards(cards, "elixir", "asc"); const down = sortCards(cards, "elixir", "desc");
    expect(up[0]!.elixir).toBe(1); expect(down[0]!.key).toBe("three-musketeers"); expect(up.at(-1)!.key).toBe("mirror"); expect(down.at(-1)!.key).toBe("mirror");
    expect(sortCards(cards, "name", "desc")[0]!.name).toBe("Zappies"); expect(sortCards(cards, "rarity", "desc")[0]!.rarity).toBe("champion");
  });
  it("adds up how cards do from the decks that use them", () => {
    const deck = (key: string, games: number, winRate: number) => ({ cards: [{ id: id(key), form: "base" }], stat: { games, winRate, usage: 0 } }) as unknown as SiteDeck;
    const numbers = cardNumbers([deck("knight", 300, .6), deck("knight", 100, .4), deck("golem", 100, .9)]);
    expect(numbers.get(id("knight"))!.winRate).toBeCloseTo(.55); expect(numbers.get(id("knight"))!.usage).toBeCloseTo(.8); expect(numbers.get(id("golem"))!.winRate).toBeNull();
  });
});
