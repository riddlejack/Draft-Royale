import type { FitDeck, OwnedCard, SiteCard, SiteDeck } from "@draft-royale/shared";
import { fitDeck, isFixedArenaElixirCost } from "@draft-royale/shared";
import { averageElixir, deckGaps, formsIn, hitsAir, isChampion, isWinCondition, settleWild, type CardsById, type Slots } from "./deckForms";

export type Random = () => number;
const secure: Random = () => crypto.getRandomValues(new Uint32Array(1))[0]! / 0x1_0000_0000;
export const pick = <T,>(list: readonly T[], random: Random = secure): T | undefined => list[Math.floor(random() * list.length)];

/** Decks this account can take into battle now: every card and form unlocked, at or near the level it plays at. */
export function playableDecks(decks: readonly SiteDeck[], owned: ReadonlyMap<number, OwnedCard>, target: number, levelsMatter = true): SiteDeck[] {
  const fits = decks.map((deck) => fitDeck(deck, owned, { target, levelsMatter })).filter((deck) => !deck.missing.length && !deck.lockedForms.length);
  const close = (gap: number) => fits.filter((deck: FitDeck) => deck.upgrades.every(({ from, to }) => to - from <= gap));
  // A deck one level short plays fine. A thin collection still gets something to spin.
  return [1, 2, 3].map(close).find((list) => list.length >= 5) ?? fits;
}

/** Fits a deck around locked cards without moving them. Null when the deck does not have them or the game would not allow it. */
export function aroundLocks(deck: readonly SiteCard[], locked: Slots, cards: CardsById): SiteCard[] | null {
  const next = [...deck];
  for (const [index, card] of locked.entries()) {
    if (!card) continue;
    const at = next.findIndex((entry) => entry.id === card.id && entry.form === card.form);
    if (at < 0) return null;
    if (at === index) continue;
    const other = next[index]!;
    const legal = (entry: SiteCard, slot: number) => entry.form === "base" && !isChampion(cards.get(entry.id)) || formsIn(cards.get(entry.id), slot).includes(entry.form);
    if (locked[at] || !legal(other, at) || !legal(card, index)) return null;
    next[index] = card; next[at] = other;
  }
  return next;
}

export interface RandomDeckOptions { cards: CardsById; owned?: ReadonlyMap<number, OwnedCard>; target?: number; balanced?: boolean; locked?: Slots; /** Cards a respin should not hand straight back. */ avoid?: ReadonlySet<number>; random?: Random }
/** Eight different cards the game would accept. Balanced decks also need a way to win, a spell, answers to air and a sane cost. */
export function randomDeck({ cards, owned, target = 1, balanced = true, locked = [], avoid = new Set(), random = secure }: RandomDeckOptions): SiteCard[] {
  const near = (gap: number) => [...cards.values()].filter((card) => !owned || (owned.get(card.id)?.level ?? 0) >= target - gap);
  const pool = owned ? [1, 2, 4].map(near).find((list) => list.length >= 24) ?? [...cards.values()].filter((card) => owned.has(card.id)) : near(0);
  const unlocked = (id: number, form: SiteCard["form"]) => form === "base" || !owned || Boolean(form === "evolution" ? owned.get(id)?.evolution : owned.get(id)?.hero);
  const attempt = (): SiteCard[] => {
    const deck: (SiteCard | null)[] = Array.from({ length: 8 }, (_, index) => locked[index] ?? null);
    const used = new Set(deck.flatMap((card) => card ? [card.id] : []));
    for (let slot = 0; slot < 8; slot += 1) {
      if (deck[slot]) continue;
      const champion = deck.some((card) => card && isChampion(cards.get(card.id)));
      const options = pool.filter((card) => !used.has(card.id) && (!avoid.has(card.id) || pool.length < 16) && !(champion && isChampion(card))).map((card) => ({ card, forms: formsIn(card, slot).filter((form) => unlocked(card.id, form)) })).filter(({ forms }) => forms.length);
      const special = options.filter(({ card, forms }) => forms[0] !== "base" || isChampion(card));
      const chosen = pick(slot < 3 && special.length ? special : options, random);
      if (!chosen) continue;
      const form = pick(chosen.forms.filter((entry) => entry !== "base"), random) ?? "base";
      deck[slot] = { id: chosen.card.id, form }; used.add(chosen.card.id);
    }
    return settleWild(deck, cards).filter((card): card is SiteCard => card !== null);
  };
  let best = attempt(); if (!balanced) return best;
  let bestFaults = faults(best, cards);
  for (let tries = 0; bestFaults > 0 && tries < 400; tries += 1) { const next = attempt(); const count = faults(next, cards); if (count < bestFaults) { best = next; bestFaults = count; } }
  return best;
}
/** How many ways a deck falls short of being playable. */
export function faults(deck: readonly SiteCard[], cards: CardsById): number {
  const infos = deck.map((card) => cards.get(card.id)); const cost = averageElixir(deck, cards);
  const spells = infos.filter((card) => card?.kind === "spell").length; const wins = infos.filter(isWinCondition).length;
  return deckGaps(deck, cards).length * 2 + Number(infos.filter(hitsAir).length < 2) + Number(spells > 3) + Number(wins > 2) + Number(infos.filter((card) => card?.kind === "building").length > 2)
    + Number(cost < 2.6 || cost > 4.4) + Number(infos.filter((card) => card && isFixedArenaElixirCost(card.elixir) && card.elixir <= 2).length < 1);
}

/** One slot spun on its own: a card that decks like this one use, or any legal card. */
export function respinCard(deck: readonly SiteCard[], index: number, source: readonly SiteDeck[], options: Omit<RandomDeckOptions, "locked" | "avoid">): SiteCard[] {
  const random = options.random ?? secure; const others = deck.filter((_, at) => at !== index); const ids = new Set(others.map((card) => card.id)); const out = deck[index]!;
  const champion = others.some((card) => isChampion(options.cards.get(card.id)));
  const candidates = source.filter((entry) => entry.cards.filter((card) => ids.has(card.id)).length >= 5).flatMap((entry) => entry.cards)
    .filter((card) => !ids.has(card.id) && card.id !== out.id && !(champion && isChampion(options.cards.get(card.id))) && formsIn(options.cards.get(card.id), index).includes(card.form) && (!options.owned || options.owned.has(card.id)));
  const chosen = pick([...new Map(candidates.map((card) => [card.id, card])).values()], random);
  if (chosen) return deck.map((card, at) => at === index ? chosen : card);
  return randomDeck({ ...options, locked: deck.map((card, at) => at === index ? null : card), avoid: new Set([out.id]) });
}

/** A card worth waiting for: an Evo, a Hero, a champion or a legendary. */
export const isPrize = (card: SiteCard, cards: CardsById) => card.form !== "base" || ["champion", "legendary"].includes(cards.get(card.id)?.rarity ?? "");

const FIRST_STOP = 900; const NEXT_STOP = 185; const TEASE = 1150; const TEASE_AGAIN = 850; const AFTER_TEASE = 380;
export interface SpinPlan { /** Milliseconds from the pull to each reel's stop. Null when the reel holds still. */ stops: (number | null)[]; /** Reels that slow down and creep past the last cards. */ teased: boolean[] }
/** When each reel stops, left to right. The last two run on when one of them hides a prize. */
export function planSpin(moving: readonly boolean[], prizes: readonly boolean[]): SpinPlan {
  const order = moving.flatMap((moves, index) => moves ? [index] : []);
  const from = order.slice(-2).find((index) => prizes[index]) ?? Infinity; let at = FIRST_STOP - NEXT_STOP;
  const stops = moving.map((moves, index) => moves ? at += index < from ? NEXT_STOP : index === from ? TEASE : prizes[index] ? TEASE_AGAIN : AFTER_TEASE : null);
  return { stops, teased: moving.map((moves, index) => moves && index >= from && Boolean(prizes[index])) };
}

export type Payout = "small" | "good" | "big";
/** How much of a show the deck earns: its win rate first, then how many rare cards are in it. */
export function payout(deck: readonly SiteCard[], cards: CardsById, winRate = 0): Payout {
  const rare = deck.filter((card) => ["champion", "legendary"].includes(cards.get(card.id)?.rarity ?? "")).length;
  const score = (winRate >= 0.56 ? 3 : winRate >= 0.53 ? 1 : 0) + (rare >= 4 ? 2 : rare >= 2 ? 1 : 0);
  return score >= 3 ? "big" : score ? "good" : "small";
}
