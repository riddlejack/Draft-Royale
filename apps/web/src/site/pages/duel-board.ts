import { useSyncExternalStore } from "react";
import type { ArenaCard, FitDeck, OwnedCard, SiteCard } from "@draft-royale/shared";
import { pickDuel, siteCardToken } from "@draft-royale/shared";
import { storage } from "../../arena/client";
import { deckIdentity, emptySlots, filled, isChampion, placeCard, settle, settleWild, swapSlots, toSlots, type CardsById, type Slots } from "../../arena/decks/deckForms";
import { goesWellWith } from "./build-math";

/* A duel set. Crown Series duels and Clan War both hold four decks with no card twice, in any form; three are enough to enter a duel. */
export const DUEL_DECKS = 4; export const DUEL_ENOUGH = 3;
export interface DuelBoard { /** The saved set this one came from. */ id: string | null; name: string; decks: readonly Slots[] }
export const DUEL_NAME = "Duel set";
export const emptyDuel = (): DuelBoard => ({ id: null, name: DUEL_NAME, decks: Array.from({ length: DUEL_DECKS }, emptySlots) });
export const cardCount = (decks: readonly Slots[]) => decks.reduce((sum, deck) => sum + filled(deck).length, 0);
export const readyDecks = (decks: readonly Slots[]) => decks.filter((deck) => filled(deck).length === 8).length;
/** Which deck holds each card. */
export const holders = (decks: readonly Slots[]) => new Map(decks.flatMap((deck, index) => filled(deck).map((card) => [card.id, index] as const)));
const without = (deck: Slots, id: number): Slots => deck.some((slot) => slot?.id === id) ? deck.map((slot) => slot?.id === id ? null : slot) : deck;
const swapped = (decks: readonly Slots[], at: number, deck: Slots) => decks.map((entry, index) => index === at ? deck : entry);

/** Puts a card in a deck, taking it out of whichever deck had it. Null when it does not fit there. */
export function takeCard(decks: readonly Slots[], at: number, id: number, cards: CardsById, slot?: number): readonly Slots[] | null {
  const placed = placeCard(decks[at]!, id, cards, slot);
  return placed && decks.map((deck, index) => index === at ? placed : without(deck, id));
}
export interface Spot { deck: number; slot: number }
/** Drags a card to any slot of the set. A card already there goes back the other way. */
export function moveCard(decks: readonly Slots[], from: Spot, to: Spot, cards: CardsById): readonly Slots[] | null {
  if (from.deck === to.deck) { const next = swapSlots(decks[from.deck]!, from.slot, to.slot, cards); return next && swapped(decks, from.deck, next); }
  const a = decks[from.deck]?.[from.slot]; const b = decks[to.deck]?.[to.slot]; if (!a) return null;
  const moved = settle(a, to.slot, cards); const back = b ? settle(b, from.slot, cards) : null; if (!moved || (b && !back)) return null;
  const put = (spot: Spot, card: SiteCard | null) => settleWild(decks[spot.deck]!.map((slot, index) => index === spot.slot ? card : slot), cards);
  const next = decks.map((deck, index) => index === from.deck ? put(from, back) : index === to.deck ? put(to, moved) : deck);
  return next.every((deck) => filled(deck).filter((card) => isChampion(cards.get(card.id))).length <= 1) ? next : null;
}

/** Puts a card in a full deck in place of another. If a different deck had it, that deck gets the other card back where it can. */
export function swapIn(decks: readonly Slots[], at: number, id: number, slot: number, cards: CardsById): readonly Slots[] | null {
  const from = decks.findIndex((deck) => deck.some((card) => card?.id === id)); const out = decks[at]![slot]; if (from === at || !out) return null;
  const straight = from >= 0 ? moveCard(decks, { deck: from, slot: decks[from]!.findIndex((card) => card?.id === id) }, { deck: at, slot }, cards) : null; if (straight) return straight;
  const opened = swapped(decks, at, without(decks[at]!, out.id)); const taken = takeCard(opened, at, id, cards, slot) ?? takeCard(opened, at, id, cards); if (!taken || from < 0) return taken;
  return takeCard(taken, from, out.id, cards) ?? taken;
}

/** "26000043e-0-…" for each deck, joined by dots; an empty deck is nothing between two dots. */
export const encodeDuel = (decks: readonly Slots[]) => decks.map((deck) => filled(deck).length ? deck.map((slot) => slot ? siteCardToken(slot) : "0").join("-") : "").join(".");
export function decodeDuel(value: string): readonly Slots[] | null {
  const parts = value.split("."); const seen = new Set<number>(); if (parts.length > DUEL_DECKS || !value.replace(/\./g, "")) return null;
  const decks: Slots[] = [];
  for (const part of parts) {
    if (!part) { decks.push(emptySlots()); continue; }
    const tokens = part.split("-"); if (tokens.length !== 8 || !tokens.every((token) => /^(0|\d{8}[eh]?)$/.test(token))) return null;
    decks.push(tokens.map((token) => {
      const id = Number.parseInt(token, 10); if (!id || seen.has(id)) return null;
      seen.add(id); return { id, form: token.endsWith("e") ? "evolution" as const : token.endsWith("h") ? "hero" as const : "base" as const };
    }));
  }
  while (decks.length < DUEL_DECKS) decks.push(emptySlots());
  return decks;
}
export const duelPath = (decks: readonly Slots[], name = DUEL_NAME) => { const set = encodeDuel(decks); return set.replace(/\./g, "") ? `/build/duel?set=${set}${name && name !== DUEL_NAME ? `&name=${encodeURIComponent(name)}` : ""}` : "/build/duel"; };

interface Pool { /** Real decks, best for this player first. */ decks: readonly FitDeck[]; cards: CardsById; owned?: ReadonlyMap<number, OwnedCard> }
/** Completes a started deck without touching what is in it: a real deck that has it all, or else the cards real decks play beside it. */
function finish(start: Slots, used: ReadonlySet<number>, { decks, cards, owned }: Pool): Slots {
  const chosen = filled(start); const whole = decks.find((deck) => !deck.cards.some((card) => used.has(card.id)) && chosen.every((card) => deck.cards.some((entry) => entry.id === card.id)));
  if (whole) return toSlots(whole.cards, cards);
  let deck = start; const refused = new Set<number>();
  while (filled(deck).length < 8) {
    const have = filled(deck); const usable = (id: number) => !used.has(id) && !refused.has(id) && (!owned || owned.has(id)) && !have.some((card) => card.id === id);
    const beside = goesWellWith(decks, have, cards).cards.map(({ card }) => card.id).find(usable) ?? goesWellWith(decks, [], cards).cards.map(({ card }) => card.id).find(usable);
    if (beside === undefined) break;
    const next = isChampion(cards.get(beside)) && have.some((card) => isChampion(cards.get(card.id))) ? null : placeCard(deck, beside, cards);
    if (next) deck = next; else refused.add(beside);
  }
  return deck;
}
/** Fills every deck that is not full. Cards already placed stay where they are. */
export function fillDuel(start: readonly Slots[], pool: Pool): readonly Slots[] {
  let decks = start; const { cards } = pool;
  const others = (at: number) => new Set(decks.flatMap((deck, index) => index === at ? [] : filled(deck).map((card) => card.id)));
  const size = (at: number) => filled(decks[at]!).length; const spots = start.map((_, index) => index);
  for (const at of spots.filter((index) => size(index) > 0 && size(index) < 8).sort((a, b) => size(b) - size(a))) decks = swapped(decks, at, finish(decks[at]!, others(at), pool));
  const empty = spots.filter((index) => !size(index)); const used = others(-1);
  for (const deck of pickDuel(pool.decks.filter((entry) => !entry.cards.some((card) => used.has(card.id))), empty.length)) decks = swapped(decks, empty.shift()!, toSlots(deck.cards, cards));
  // Too few untouched decks left: take the one that loses least and put other cards in the gaps.
  for (const at of empty) {
    const taken = others(at); const rest = (deck: FitDeck) => deck.cards.filter((card) => !taken.has(card.id));
    const best = pool.decks.filter((deck) => !deck.missing.length).map(rest).reduce<SiteCard[]>((most, entry) => entry.length > most.length ? entry : most, []);
    if (best.length) decks = swapped(decks, at, finish(toSlots(best, cards), taken, pool));
  }
  return decks;
}
/** The next real deck that fits beside the others, and is more than a card or two away from this one. */
export function anotherDeck(decks: readonly Slots[], at: number, { decks: pool, cards }: Pool): readonly Slots[] | null {
  const now = filled(decks[at]!); const ids = new Set(now.map((card) => card.id)); const taken = new Set(decks.flatMap((deck, index) => index === at ? [] : filled(deck).map((card) => card.id)));
  const free = pool.filter((deck) => !deck.missing.length && !deck.cards.some((card) => taken.has(card.id))); const from = now.length === 8 ? free.findIndex((deck) => deckIdentity(deck.cards) === deckIdentity(now)) : -1;
  const next = [...free.slice(from + 1), ...free.slice(0, Math.max(0, from))].find((deck) => deck.cards.filter((card) => ids.has(card.id)).length < 6);
  return next ? swapped(decks, at, toSlots(next.cards, cards)) : null;
}
/** Decks as they were played, put in their slots; anything the catalog does not know is left out. */
export const fromPlayed = (played: readonly (readonly SiteCard[])[], cards: ReadonlyMap<number, ArenaCard>): readonly Slots[] => Array.from({ length: DUEL_DECKS }, (_, index) => toSlots((played[index] ?? []).filter((card) => cards.has(card.id)), cards));

const BOARD = "duel-board"; const SETS = "duel-sets";
interface Kept { id: string | null; name: string; set: string }
/** Null when this browser has never held a set, which is when the last duel is put on the board. */
export function readDuel(): DuelBoard | null {
  const kept = storage.get<Kept | null>(BOARD, null); if (!kept || typeof kept.set !== "string") return null;
  return { id: typeof kept.id === "string" ? kept.id : null, name: String(kept.name || DUEL_NAME).slice(0, 60), decks: decodeDuel(kept.set) ?? emptyDuel().decks };
}
export const keepDuel = ({ id, name, decks }: DuelBoard) => storage.set(BOARD, { id, name, set: encodeDuel(decks) } satisfies Kept);

export interface DuelSet { id: string; name: string; set: string; at: string }
const listeners = new Set<() => void>(); let sets: readonly DuelSet[] | null = null;
const read = () => { const kept = storage.get<unknown>(SETS, []); return Array.isArray(kept) ? kept.filter((entry: Partial<DuelSet> | null): entry is DuelSet => typeof entry?.id === "string" && typeof entry.name === "string" && typeof entry.set === "string" && decodeDuel(entry.set) !== null) : []; };
export const savedDuels = () => sets ??= read();
export function storeDuels(next: readonly DuelSet[]) { sets = next.slice(0, 60); storage.set(SETS, sets); listeners.forEach((listener) => listener()); }
/** Saves over the set with the same id, or as a new one at the top. */
export function saveDuel(board: DuelBoard): string {
  const all = savedDuels(); const id = board.id && all.some((entry) => entry.id === board.id) ? board.id : `duel-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const entry = { id, name: board.name.trim().slice(0, 60) || DUEL_NAME, set: encodeDuel(board.decks), at: new Date().toISOString() };
  storeDuels(all.some((known) => known.id === id) ? all.map((known) => known.id === id ? entry : known) : [entry, ...all]); return id;
}
/** The server does not know what this browser saved. */
const NO_DUELS: ReturnType<typeof savedDuels> = [];
export const useSavedDuels = () => useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, savedDuels, () => NO_DUELS);
