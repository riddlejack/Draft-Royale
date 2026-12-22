import type { ArenaCard, ArenaForm, DeckDefinition, SiteCard, SiteDeck, SiteForm } from "@draft-royale/shared";
import { HITS_AIR, isFixedArenaElixirCost, siteDeckKey } from "@draft-royale/shared";
import { createDeckId, orderedDeckKeys } from "./deckUtils";

export type CardsById = ReadonlyMap<number, ArenaCard>;
export type Slots = readonly (SiteCard | null)[];
/** The game's deck screen: one Evolution slot, one Hero or Champion slot, one that takes either, then five plain ones. */
export const SLOT_KINDS = ["evolution", "hero", "wild", "base", "base", "base", "base", "base"] as const;
export const SLOT_LABELS = ["Evo", "Hero", "Wild"] as const;
export const emptySlots = (): Slots => Array<SiteCard | null>(8).fill(null);

export const isChampion = (card: ArenaCard | undefined) => card?.rarity === "champion";
const has = (card: ArenaCard | undefined, form: ArenaForm) => Boolean(card?.forms.some((entry) => entry.key === form));
/** The forms a card can take in a slot, the special one first. Empty when it cannot sit there. */
export function formsIn(card: ArenaCard | undefined, slot: number): SiteForm[] {
  const kind = SLOT_KINDS[slot];
  // An evolved Champion only fits the Wild slot, and there only by choice.
  if (isChampion(card)) return kind === "wild" && has(card, "evolution") ? ["base", "evolution"] : kind === "hero" || kind === "wild" ? ["base"] : [];
  return [
    ...(kind === "evolution" || kind === "wild" ? has(card, "evolution") ? ["evolution" as const] : [] : []),
    ...(kind === "hero" || kind === "wild" ? has(card, "hero") ? ["hero" as const] : [] : []),
    "base",
  ];
}
const isSpecial = (card: SiteCard | null | undefined, cards: CardsById) => Boolean(card) && (card!.form !== "base" || isChampion(cards.get(card!.id)));
/** An evolved Champion merges the Evo and Hero slots into one, so with both of those in use it goes back to its plain form. */
export const settleWild = (slots: Slots, cards: CardsById): Slots => {
  const wild = slots[2];
  return wild?.form === "evolution" && isChampion(cards.get(wild.id)) && isSpecial(slots[0], cards) && isSpecial(slots[1], cards)
    ? slots.map((slot, index) => index === 2 ? { id: wild.id, form: "base" as const } : slot) : slots;
};
export const settle = (card: SiteCard, slot: number, cards: CardsById): SiteCard | null => {
  const forms = formsIn(cards.get(card.id), slot);
  return forms.length ? { id: card.id, form: forms.includes(card.form) && card.form !== "base" ? card.form : forms[0]! } : null;
};
const plain = (card: SiteCard | null | undefined, cards: CardsById) => Boolean(card) && card!.form === "base" && !isChampion(cards.get(card!.id));

/** Adds a card where it does most good. Returns null when the deck is full or the card cannot go in `target`. */
export function placeCard(slots: Slots, id: number, cards: CardsById, target?: number): Slots | null {
  const card = cards.get(id);
  if (!card || slots.some((slot) => slot?.id === id)) return null;
  const next = [...slots]; const champion = isChampion(card);
  const other = champion ? next.findIndex((slot) => slot && isChampion(cards.get(slot.id))) : -1;
  if (target !== undefined && target !== null) {
    const settled = settle({ id, form: "base" }, target, cards);
    if (!settled) return null;
    if (other >= 0) next[other] = null;
    next[target] = settled; return settleWild(next, cards);
  }
  if (other >= 0) { next[other] = settle({ id, form: "base" }, other, cards); return next; }
  const spare = [3, 4, 5, 6, 7].find((slot) => !next[slot]);
  // A plain card sitting in a special slot moves over when something better comes along.
  const claim = (slot: number) => {
    if (next[slot]) { if (spare === undefined || !plain(next[slot], cards)) return false; next[spare] = next[slot]!; }
    next[slot] = settle({ id, form: "base" }, slot, cards); return true;
  };
  for (const slot of [0, 1, 2]) {
    const wanted = champion ? slot > 0 : formsIn(card, slot)[0] !== "base";
    if (wanted && claim(slot)) return settleWild(next, cards);
  }
  if (champion) return null;
  const free = spare ?? [2, 1, 0].find((slot) => !next[slot]);
  if (free === undefined) return null;
  next[free] = { id, form: "base" }; return next;
}
export function swapSlots(slots: Slots, from: number, to: number, cards: CardsById): Slots | null {
  const next = [...slots]; const [a, b] = [slots[from], slots[to]];
  if (from === to || !a) return null;
  const moved = settle(a, to, cards); const back = b ? settle(b, from, cards) : null;
  if (!moved || (b && !back)) return null;
  next[to] = moved; next[from] = back; return settleWild(next, cards);
}
/** Shows the next form a card can take in its slot. Evolving a Champion frees the slot it needs. */
export function turnCard(slots: Slots, index: number, cards: CardsById): Slots {
  const card = slots[index]; const forms = card ? formsIn(cards.get(card.id), index) : [];
  if (!card || forms.length < 2) return slots;
  const next = [...slots]; next[index] = { id: card.id, form: forms[(forms.indexOf(card.form) + 1) % forms.length]! };
  const legal = settleWild(next, cards);
  if (index !== 2 || legal === next || !next[0]) return legal;
  next[0] = { id: next[0].id, form: "base" }; return next;
}
/** Any list of cards in slot order: Evolution, Hero or Champion, wild, then the rest. */
export function toSlots(deck: readonly SiteCard[], cards: CardsById): Slots {
  const rest = [...deck]; const next: (SiteCard | null)[] = [...emptySlots()];
  const take = (test: (card: SiteCard) => boolean) => { const at = rest.findIndex(test); return at < 0 ? null : rest.splice(at, 1)[0]!; };
  const heroic = (card: SiteCard) => card.form === "hero" || isChampion(cards.get(card.id));
  const evolvedChampion = take((card) => card.form === "evolution" && isChampion(cards.get(card.id)));
  next[0] = take((card) => card.form === "evolution"); next[1] = take(heroic); next[2] = evolvedChampion ?? take((card) => card.form !== "base" || heroic(card));
  for (const card of rest.splice(0)) { const at = [3, 4, 5, 6, 7, 2, 1, 0].find((slot) => !next[slot]); if (at !== undefined) next[at] = { id: card.id, form: "base" }; }
  return settleWild(next, cards);
}
export const filled = (slots: Slots) => slots.filter((slot): slot is SiteCard => slot !== null);

export function averageElixir(deck: readonly SiteCard[], cards: CardsById) {
  const costs = deck.map((card) => cards.get(card.id)?.elixir).filter((cost): cost is number => cost !== undefined && isFixedArenaElixirCost(cost));
  return costs.length ? costs.reduce((sum, cost) => sum + cost, 0) / costs.length : 0;
}

/** Same order as the server's archetypes: heavier commitments first. */
const WIN_CONDITIONS = ["golem", "lava-hound", "electro-giant", "elixir-golem", "x-bow", "three-musketeers", "goblin-giant", "royal-giant", "graveyard", "balloon", "mortar", "hog-rider", "royal-hogs", "goblin-drill", "ram-rider", "giant", "battle-ram", "goblin-barrel", "sparky", "pekka", "mega-knight", "wall-breakers", "miner", "skeleton-barrel", "elite-barbarians", "royal-recruits", "minion-giant", "rune-giant"];
const NOT_REMOVAL = new Set(["goblin-barrel", "graveyard", "mirror", "clone", "rage"]);
export const isWinCondition = (card: ArenaCard | undefined) => Boolean(card && WIN_CONDITIONS.includes(card.key));
export const hitsAir = (card: ArenaCard | undefined) => Boolean(card && HITS_AIR.has(card.key));
export const isSpell = (card: ArenaCard | undefined) => Boolean(card && card.kind === "spell" && !NOT_REMOVAL.has(card.key));
export type DeckGap = "win" | "air" | "spell";
export function deckGaps(deck: readonly SiteCard[], cards: CardsById): DeckGap[] {
  const infos = deck.map((card) => cards.get(card.id));
  return [...(infos.some(isWinCondition) ? [] : ["win" as const]), ...(infos.some(hitsAir) ? [] : ["air" as const]), ...(infos.some(isSpell) ? [] : ["spell" as const])];
}
export function archetypeOf(deck: readonly SiteCard[], cards: CardsById) {
  const infos = deck.map((card) => cards.get(card.id));
  const key = WIN_CONDITIONS.find((name) => infos.some((card) => card?.key === name));
  return infos.find((card) => card?.key === key && key)?.name ?? null;
}
export const deckName = (deck: readonly SiteCard[], cards: CardsById) => `${archetypeOf(deck, cards) ?? "Mixed"} ${averageElixir(deck, cards).toFixed(1)}`;

export const toSiteDeck = (deck: readonly SiteCard[], cards: CardsById, name = deckName(deck, cards)): SiteDeck => ({
  key: siteDeckKey(deck), name, archetype: archetypeOf(deck, cards) ?? "Other", cards: [...deck], elixir: Math.round(averageElixir(deck, cards) * 10) / 10, stat: null, labels: [],
});
/** Saved decks and old share links name cards by key; the site names them by id. Null when a card is no longer known. */
export function definitionToSite(deck: DeckDefinition, byKey: ReadonlyMap<string, ArenaCard>, cards: CardsById): SiteDeck | null {
  const site = orderedDeckKeys(deck, byKey).map((key): SiteCard | null => { const card = byKey.get(key); const form = deck.forms?.[key]; return card ? { id: card.id, form: form === "evolution" || form === "hero" ? form : "base" } : null; });
  return site.length === 8 && site.every((card) => card !== null) ? toSiteDeck(site as SiteCard[], cards, deck.name) : null;
}
export function siteToDefinition(deck: Pick<SiteDeck, "name" | "cards">, cards: CardsById): DeckDefinition | null {
  const infos = deck.cards.map((card) => cards.get(card.id));
  if (infos.length !== 8 || infos.some((card) => !card)) return null;
  return {
    id: createDeckId(), name: deck.name.trim().slice(0, 80) || "My deck", mode: "custom", cards: infos.map((card) => card!.key),
    forms: Object.fromEntries(infos.map((card, index) => [card!.key, isChampion(card) && deck.cards[index]!.form !== "evolution" ? "champion" as const : has(card, deck.cards[index]!.form) ? deck.cards[index]!.form : isChampion(card) ? "champion" as const : "base" as const])),
    source: { kind: "local", label: "Draft Royale" }, updatedAt: new Date().toISOString(),
  };
}
/** The same eight cards in the same forms, whatever order they are listed in. */
export const deckIdentity = (deck: readonly SiteCard[]) => siteDeckKey([...deck].sort((a, b) => a.id - b.id));
