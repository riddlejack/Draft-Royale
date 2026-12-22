import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { ArenaCard, SiteCard } from "@draft-royale/shared";
import type { CardIndex, CardInfo } from "./names.js";

export interface SeedDeck { cards: SiteCard[]; name: string | null; labels: string[]; /** False when the listed forms are only a starting point and the version people play now should be shown. */ exact: boolean }
export interface Seeds { classics: SeedDeck[]; twentyWins: SeedDeck[] }

export function cardIndex(catalog: readonly ArenaCard[]): Map<number, CardInfo> {
  return new Map(catalog.map((card): [number, CardInfo] => {
    const forms = new Set(card.forms.map((form) => form.key));
    return [card.id, { id: card.id, key: card.key, name: card.name, elixir: typeof card.elixir === "number" ? card.elixir : null, champion: card.rarity === "champion", evolution: forms.has("evolution"), hero: forms.has("hero") }];
  }));
}

/**
 * Slot order: an evolution, a hero or champion, a third special card, then the rest as listed.
 * A slot whose kind of card is missing gets a plain one, because an evolution does nothing in the hero slot.
 */
export function slotOrder(cards: readonly SiteCard[], index: CardIndex): SiteCard[] {
  const hero = (card: SiteCard) => card.form === "hero" || (card.form === "base" && Boolean(index.get(card.id)?.champion));
  const evolutions = cards.filter((card) => card.form === "evolution"); const heroes = cards.filter(hero);
  const special = [evolutions[0], heroes[0], evolutions[1] ?? heroes[1]];
  const rest = cards.filter((card) => !special.includes(card));
  // The first plain cards step in for the empty slots.
  const last = special.map(Boolean).lastIndexOf(true);
  return [...special.slice(0, last + 1).map((card) => card ?? rest.shift()!), ...rest];
}

/** The order a deck was played in, unless a special card sits in a slot where it does nothing. */
export function playedOrder(cards: readonly SiteCard[], index: CardIndex): SiteCard[] {
  const champion = (card: SiteCard) => Boolean(index.get(card.id)?.champion);
  const works = cards.every((card, slot) => {
    // An evolved champion takes the third slot and moves the evolution to the second.
    if (card.form === "evolution") return slot === 0 || slot === 2 || (slot === 1 && cards[2]?.form === "evolution" && champion(cards[2]));
    return card.form === "hero" || champion(card) ? slot === 1 || slot === 2 : true;
  });
  return works ? [...cards] : slotOrder(cards, index);
}

interface FileDeck { name?: string; cards: string[]; forms?: Record<string, string> }
const read = (root: string, file: string) => {
  const full = path.join(root, "data/catalog", file);
  return existsSync(full) ? JSON.parse(readFileSync(full, "utf8")) as { decks?: FileDeck[]; collections?: { id: string; decks?: FileDeck[] }[] } : {};
};

export function loadSeeds(root: string, index: CardIndex): Seeds {
  const byKey = new Map([...index.values()].map((card) => [card.key, card.id]));
  const convert = (deck: FileDeck, seed: Omit<SeedDeck, "cards" | "name"> & { named?: boolean }): SeedDeck[] => {
    const cards = deck.cards.flatMap((key): SiteCard[] => {
      const id = byKey.get(key); const form = deck.forms?.[key];
      return id === undefined ? [] : [{ id, form: form === "evolution" || form === "hero" ? form : "base" }];
    });
    if (cards.length !== 8 || new Set(cards.map((card) => card.id)).size !== 8) return [];
    return [{ cards: slotOrder(cards, index), name: seed.named ? deck.name ?? null : null, labels: seed.labels, exact: seed.exact }];
  };
  const collections = read(root, "classic-decks.json").collections ?? [];
  return {
    classics: [
      ...(read(root, "famous-decks.json").decks ?? []).flatMap((deck) => convert(deck, { labels: ["Famous"], exact: false, named: true })),
      ...collections.filter((entry) => entry.id !== "20-win-challenge-2026").flatMap((entry) => (entry.decks ?? []).flatMap((deck) => convert(deck, { labels: [], exact: true }))),
    ],
    twentyWins: collections.filter((entry) => entry.id === "20-win-challenge-2026").flatMap((entry) => (entry.decks ?? []).flatMap((deck) => convert(deck, { labels: ["20 wins"], exact: true }))),
  };
}
