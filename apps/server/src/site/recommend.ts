import type { FitDeck, OwnedCard, SiteCard } from "@draft-royale/shared";
import { WIN_CONDITION_IDS } from "@draft-royale/ledger";
import { pairSwaps } from "./fixes.js";
import { averageElixir, baseKey, type CardIndex } from "./names.js";
import { slotOrder } from "./seeds.js";

/** With this many decks to play, an account needs no help from less proven ones. */
export const ENOUGH = 6;
const MAX_SWAPS = 3;

export const playable = (deck: FitDeck) => deck.status !== "far" && !deck.missing.length;

/** The same deck without the evolutions and heroes this account has not unlocked: what it can play today. */
export function plainForms(cards: readonly SiteCard[], owned: ReadonlyMap<number, OwnedCard>, index: CardIndex): SiteCard[] {
  let changed = false;
  const plain = cards.map((card): SiteCard => {
    const mine = owned.get(card.id);
    if (card.form === "base" || (card.form === "evolution" ? mine?.evolution : mine?.hero)) return card;
    changed = true;
    return { id: card.id, form: "base" };
  });
  return changed ? slotOrder(plain, index) : [...cards];
}

/**
 * A known deck with the cards this account lacks replaced by the most similar ones it has at a playable level.
 * Null when the card the deck wins with is missing or too much would change.
 */
export function adapt(cards: readonly SiteCard[], owned: ReadonlyMap<number, OwnedCard>, index: CardIndex, least: number, taken: ReadonlySet<number> = new Set(), most = MAX_SWAPS): SiteCard[] | null {
  const has = (card: SiteCard) => owned.has(card.id) && !taken.has(card.id);
  const out = cards.filter((card) => !has(card));
  if (!out.length) return plainForms(cards, owned, index);
  if (out.length > most || out.some((card) => WIN_CONDITION_IDS.has(card.id)) || !cards.some((card) => WIN_CONDITION_IDS.has(card.id) && owned.get(card.id)!.level >= least)) return null;
  const inDeck = new Set(cards.map((card) => card.id));
  const spare = [...owned.values()].filter((card) => card.level >= least && !inDeck.has(card.id) && !taken.has(card.id) && !WIN_CONDITION_IDS.has(card.id) && index.has(card.id))
    .sort((a, b) => b.level - a.level).map((card): SiteCard => ({ id: card.id, form: "base" }));
  const swaps = pairSwaps(out.map((card) => ({ id: card.id, form: "base" })), spare, index);
  if (swaps.length < out.length || swaps.some(({ from, to }) => Math.abs((index.get(from.id)?.elixir ?? 4) - (index.get(to.id)?.elixir ?? 4)) > 1)) return null;
  const into = new Map(swaps.map(({ from, to }) => [from.id, to]));
  const deck = plainForms(cards.map((card) => into.get(card.id) ?? card), owned, index);
  return Math.abs(averageElixir(deck, index) - averageElixir(cards, index)) <= 0.5 ? deck : null;
}

/** One version of each eight cards, the first one given. */
export function distinct<T extends { cards: readonly SiteCard[] }>(decks: Iterable<T>): T[] {
  const found = new Map<string, T>();
  for (const deck of decks) { const key = baseKey(deck.cards); if (!found.has(key)) found.set(key, deck); }
  return [...found.values()];
}

/** Leaves out decks that share six cards or more with a better one, so a short list is a real choice. */
export function varied<T extends { cards: readonly SiteCard[] }>(ranked: readonly T[], count: number): T[] {
  const picked: T[] = [];
  for (const deck of ranked) {
    if (picked.length === count) break;
    const ids = new Set(deck.cards.map((card) => card.id));
    if (!picked.some((other) => other.cards.filter((card) => ids.has(card.id)).length >= 6)) picked.push(deck);
  }
  return picked;
}

/** Three different kinds of deck where possible, but never one that needs work while another can be played. */
export function pickBest(ranked: readonly FitDeck[], count = 3): FitDeck[] {
  const picked: FitDeck[] = [];
  const add = (from: readonly FitDeck[], varied: boolean) => {
    for (const deck of from) if (picked.length < count && !picked.includes(deck) && !(varied && picked.some((other) => other.archetype === deck.archetype))) picked.push(deck);
  };
  const now = ranked.filter(playable);
  add(now, true); add(now, false); add(ranked, true);
  return picked.sort((a, b) => ranked.indexOf(a) - ranked.indexOf(b));
}

