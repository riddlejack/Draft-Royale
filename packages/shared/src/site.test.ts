import { describe, expect, it } from "vitest";
import { fitDeck, parseDeckKey, pickDuel, rankFit, siteDeckKey, targetLevel, type OwnedCard, type SiteDeck } from "./site.js";

const deck = (start: number, over: Partial<SiteDeck> = {}): SiteDeck => ({ key: String(start), name: "Deck", archetype: "Hog Rider", elixir: 3, stat: null, labels: [],
  cards: Array.from({ length: 8 }, (_, index) => ({ id: 26000000 + start + index, form: "base" as const })), ...over });
const own = (start: number, count: number, level: number): OwnedCard[] => Array.from({ length: count }, (_, index) => ({ id: 26000000 + start + index, level, evolution: false, hero: false }));
const map = (cards: OwnedCard[]) => new Map(cards.map((card) => [card.id, card]));

describe("deck fit", () => {
  it("calls a deck at the account's level ready", () => {
    expect(fitDeck(deck(0), map(own(0, 8, 14)), { target: 14 })).toMatchObject({ fit: 100, status: "ready", missing: [], upgrades: [] });
  });
  it("names the upgrade that is holding a deck back", () => {
    const cards = own(0, 8, 14); cards[3]!.level = 11;
    const fit = fitDeck(deck(0), map(cards), { target: 14 });
    expect(fit.status).toBe("close");
    expect(fit.upgrades).toEqual([{ card: { id: 26000003, form: "base" }, from: 11, to: 14 }]);
  });
  it("weighs a weak win condition more than a weak support card", () => {
    const cards = own(0, 8, 14); cards[0]!.level = 11;
    expect(fitDeck(deck(0), map(cards), { target: 14, keyCards: new Set([26000000]) }).fit).toBeLessThan(fitDeck(deck(0), map(cards), { target: 14 }).fit);
  });
  it("ignores levels in fixed-level events but still needs the card", () => {
    const fit = fitDeck(deck(0), map(own(0, 7, 3)), { target: 14, levelsMatter: false });
    expect(fit.upgrades).toEqual([]); expect(fit.missing).toHaveLength(1);
  });
  it("prefers a proven deck when both are playable, but not over an unplayable one", () => {
    const cards = map([...own(0, 8, 14), ...own(8, 8, 14), ...own(16, 8, 8)]);
    const strong = { games: 900, winRate: 0.56, usage: 0.1 };
    const ranked = [fitDeck(deck(0), cards, { target: 14 }), fitDeck(deck(8, { stat: strong }), cards, { target: 14 }), fitDeck(deck(16, { stat: { ...strong, winRate: 0.6 } }), cards, { target: 14 })].sort(rankFit);
    expect(ranked.map((entry) => entry.key)).toEqual(["8", "0", "16"]);
  });
  it("builds duel decks without repeating a card", () => {
    const cards = map(own(0, 40, 14));
    const picked = pickDuel([0, 4, 8, 16, 24].map((start) => fitDeck(deck(start), cards, { target: 14 })));
    expect(picked).toHaveLength(4);
    expect(new Set(picked.flatMap((entry) => entry.cards.map((card) => card.id))).size).toBe(32);
  });
  it("round-trips deck keys and rejects junk", () => {
    const cards = [{ id: 26000043, form: "evolution" as const }, { id: 26000018, form: "hero" as const }, ...deck(1).cards.slice(0, 6)];
    expect(parseDeckKey(siteDeckKey(cards))).toEqual(cards);
    expect(parseDeckKey("1-2-3")).toBeNull();
    expect(targetLevel(own(0, 30, 13))).toBe(13);
  });
});
