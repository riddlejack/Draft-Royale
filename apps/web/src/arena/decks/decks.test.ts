import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ArenaCard, OwnedCard, SiteCard, SiteDeck } from "@draft-royale/shared";
import { buildClashRoyaleDeckLink, validateDeck } from "@draft-royale/shared";
import { deckGaps, definitionToSite, emptySlots, filled, placeCard, siteToDefinition, swapSlots, toSiteDeck, toSlots, turnCard, type Slots } from "./deckForms";
import { orderedDeckKeys } from "./deckUtils";
import { goesWellWith, nearestDecks } from "../../site/pages/build-math";
import { aroundLocks, faults, payout, planSpin, playableDecks, randomDeck, respinCard } from "./roulette";

const catalog = (JSON.parse(readFileSync(new URL("../../../../../data/catalog/arena-catalog.json", import.meta.url), "utf8")) as { cards: ArenaCard[] }).cards;
const cards = new Map(catalog.map((card) => [card.id, card])); const byKey = new Map(catalog.map((card) => [card.key, card]));
const id = (key: string) => byKey.get(key)!.id;
const deck = (...tokens: string[]): SiteCard[] => tokens.map((token) => { const [key, form] = token.split(":"); return { id: id(key!), form: form === "e" ? "evolution" : form === "h" ? "hero" : "base" }; });
const build = (...keys: string[]) => keys.reduce<Slots>((slots, key) => placeCard(slots, id(key), cards) ?? slots, emptySlots());
const hog = deck("skeletons:e", "ice-golem:h", "cannon:e", "hog-rider", "musketeer", "ice-spirit", "fireball", "the-log");

describe("deck slots", () => {
  it("puts Evolutions, Heroes and Champions where the game keeps them", () => {
    const slots = build("hog-rider", "cannon", "ice-golem", "archer-queen", "fireball");
    expect(slots.map((slot) => slot && `${cards.get(slot.id)!.key}:${slot.form}`)).toEqual(["cannon:evolution", "ice-golem:hero", "archer-queen:base", "hog-rider:base", "fireball:base", null, null, null]);
  });
  it("allows one Champion, and never in a plain or Evolution slot", () => {
    const slots = build("archer-queen", "monk");
    expect(filled(slots)).toEqual([{ id: id("monk"), form: "base" }]);
    expect(placeCard(slots, id("golden-knight"), cards, 5)).toBeNull();
    expect(swapSlots(slots, 1, 0, cards)).toBeNull();
    expect(swapSlots(slots, 1, 2, cards)?.[2]).toEqual({ id: id("monk"), form: "base" });
  });
  it("changes a card's form with its slot", () => {
    const slots = toSlots(hog, cards);
    expect(swapSlots(slots, 0, 4, cards)?.[4]).toEqual({ id: id("skeletons"), form: "base" });
    expect(swapSlots(slots, 0, 4, cards)?.[0]?.form).toBe("evolution");
  });
  it("survives a round trip through a saved deck", () => {
    const saved = siteToDefinition(toSiteDeck(hog, cards, "Hog"), cards)!;
    expect(validateDeck(saved, catalog).valid).toBe(true);
    expect(definitionToSite(saved, byKey, cards)?.cards).toEqual(hog);
  });
  it("spots what a deck is missing", () => {
    expect(deckGaps(hog, cards)).toEqual([]);
    expect(deckGaps(deck("knight", "goblin-barrel"), cards)).toEqual(["air", "spell"]);
  });
});

describe("roulette", () => {
  it("stops the reels left to right and only runs on when one of the last two hides a prize", () => {
    const all = Array<boolean>(8).fill(true); const none = Array<boolean>(8).fill(false); const at = (...where: number[]) => none.map((_, index) => where.includes(index));
    const plain = planSpin(all, at(0, 1, 2)); const teased = planSpin(all, at(0, 7)); const steps = (plan: { stops: (number | null)[] }) => plan.stops.slice(1).map((stop, index) => stop! - plan.stops[index]!);
    expect(new Set(steps(plain)).size).toBe(1); expect(plain.teased).not.toContain(true); expect(steps(plain)[0]).toBeGreaterThan(0);
    expect(teased.teased.indexOf(true)).toBe(7); expect(steps(teased)[6]).toBeGreaterThan(steps(plain)[6]! * 3); expect(planSpin(all, at(6)).teased[7]).toBe(false);
    const one = planSpin(at(3), at(3)); expect(one.stops.filter((stop) => stop !== null)).toHaveLength(1); expect(one.teased[3]).toBe(true);
  });

  it("pays out by win rate and rare cards", () => {
    const rare = [...cards.values()].filter((card) => card.rarity === "legendary").slice(0, 4); const plain = [...cards.values()].filter((card) => card.rarity === "common").slice(0, 8).map((card) => ({ id: card.id, form: "base" as const }));
    const lucky = plain.map((card, index) => rare[index] ? { id: rare[index].id, form: "base" as const } : card);
    expect(payout(plain, cards)).toBe("small"); expect(payout(plain, cards, 0.6)).toBe("big"); if (rare.length === 4) { expect(payout(lucky, cards)).toBe("good"); expect(payout(lucky, cards, 0.54)).toBe("big"); }
  });

  const site = (list: SiteCard[]): SiteDeck => toSiteDeck(list, cards);
  it("always makes decks the game accepts", () => {
    for (let turn = 0; turn < 150; turn += 1) {
      const spun = randomDeck({ cards, balanced: turn % 2 === 0 });
      expect(validateDeck(siteToDefinition(site(spun), cards)!, catalog).errors).toEqual([]);
      expect(() => buildClashRoyaleDeckLink(spun.map((card) => card.id))).not.toThrow();
      if (turn % 2 === 0) expect(faults(spun, cards)).toBe(0);
    }
  });
  it("keeps locked cards in place", () => {
    const locked: Slots = [null, null, null, hog[3]!, null, null, hog[6]!, null];
    const spun = randomDeck({ cards, locked });
    expect([spun[3], spun[6]]).toEqual([hog[3], hog[6]]);
    expect(aroundLocks([...hog.slice(0, 3), hog[6]!, hog[3]!, ...hog.slice(4, 6), hog[7]!], locked, cards)?.[3]).toEqual(hog[3]);
    expect(aroundLocks(hog, [{ id: id("golem"), form: "base" }], cards)).toBeNull();
  });
  it("uses only unlocked cards and forms", () => {
    const owned = new Map(catalog.slice(0, 40).map((card): [number, OwnedCard] => [card.id, { id: card.id, level: 11, evolution: false, hero: false }]));
    for (const card of randomDeck({ cards, owned, target: 11 })) { expect(owned.has(card.id)).toBe(true); expect(card.form).toBe("base"); }
    expect(playableDecks([site(hog)], owned, 11)).toEqual([]);
  });
  it("changes one card when one card is spun", () => {
    const next = respinCard(hog, 4, [site(hog)], { cards });
    expect(next.filter((card, index) => card.id !== hog[index]!.id)).toHaveLength(1);
    expect(next[4]!.id).not.toBe(hog[4]!.id);
  });
});

describe("builder suggestions", () => {
  const played = (list: SiteCard[], games: number): SiteDeck => ({ ...toSiteDeck(list, cards), stat: { games, winRate: .5, usage: .1 } });
  const swapped = hog.map((card) => card.id === id("fireball") ? { id: id("earthquake"), form: "base" as const } : card);
  const other = deck("golem", "night-witch", "baby-dragon", "lightning", "tornado", "mega-minion", "elixir-collector", "lumberjack");
  it("counts only decks that hold the chosen cards", () => {
    const { decks, games, cards: found } = goesWellWith([played(hog, 300), played(hog, 200), played(swapped, 100), played(other, 9000)], deck("hog-rider", "cannon"), cards);
    expect([decks, games]).toEqual([3, 600]);
    expect(found.some(({ card }) => card.id === id("hog-rider") || card.id === id("golem"))).toBe(false);
    expect(found[0]!.share).toBeCloseTo(1); expect(found.find(({ card }) => card.id === id("earthquake"))!.share).toBeLessThan(.4);
  });
  it("puts the deck needing the fewest changes first", () => {
    expect(nearestDecks([played(other, 9000), played(hog, 10), played(swapped, 20)], swapped).map(({ shared }) => shared)).toEqual([8, 7]);
  });
});

describe("an evolved Champion", () => {
  const card = (id: number, key: string, forms: string[], rarity = "common") => ({ id, key, name: key, rarity, kind: "troop", families: [], elixir: 3, forms: forms.map((form) => ({ key: form, label: form, asset: "" })) }) as never as ArenaCard;
  const list = [card(1, "queen", ["champion", "evolution"], "champion"), card(2, "evo", ["base", "evolution"]), card(3, "hero", ["base", "hero"]), ...[4, 5, 6, 7, 8].map((id) => card(id, `plain${id}`, ["base"]))];
  const byId = new Map(list.map((item) => [item.id, item])); const byKey = new Map(list.map((item) => [item.key, item]));
  const deck = (hero: "hero" | "base") => ({ cards: list.map((item) => item.key), forms: { queen: "evolution", evo: "evolution", hero } as const });
  it("goes to the Wild slot and leaves one slot for another form", () => {
    expect(orderedDeckKeys(deck("base"), byKey).indexOf("queen")).toBe(2);
    expect(validateDeck(deck("base"), list).valid).toBe(true); expect(validateDeck(deck("hero"), list).valid).toBe(false);
    const slots = toSlots([{ id: 1, form: "evolution" }, { id: 2, form: "evolution" }, ...[3, 4, 5, 6, 7, 8].map((id) => ({ id, form: "base" as const }))], byId);
    expect(slots[2]).toEqual({ id: 1, form: "evolution" }); expect(slots[0]).toEqual({ id: 2, form: "evolution" });
  });
  it("frees a slot when it is turned on in the builder", () => {
    const slots = [{ id: 2, form: "evolution" as const }, { id: 3, form: "hero" as const }, { id: 1, form: "base" as const }, null, null, null, null, null];
    const turned = turnCard(slots, 2, byId); expect(turned[2]).toEqual({ id: 1, form: "evolution" }); expect(turned[0]).toEqual({ id: 2, form: "base" });
    expect(turnCard(turned, 0, byId)[2]).toEqual({ id: 1, form: "base" });
  });
});
