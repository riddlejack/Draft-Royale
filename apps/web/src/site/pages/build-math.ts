import type { SiteCard, SiteDeck } from "@draft-royale/shared";
import { isChampion, type CardsById } from "../../arena/decks/deckForms";

/** Win rates on fewer games than this are left off. */
export const DECIDING_GAMES = 20;
export interface Partner { card: SiteCard; /** Share of the matching decks that use it. */ share: number }
const overlap = (deck: SiteDeck, ids: ReadonlySet<number>) => deck.cards.reduce((count, card) => count + Number(ids.has(card.id)), 0);

/** Cards real decks play beside these. Uses decks with every chosen card, or the closest there are. */
export function goesWellWith(decks: readonly SiteDeck[], chosen: readonly SiteCard[], cards: CardsById): { decks: number; games: number; cards: Partner[] } {
  const ids = new Set(chosen.map((card) => card.id)); const champion = chosen.some((card) => isChampion(cards.get(card.id)));
  let need = ids.size; let matching: SiteDeck[] = [];
  for (; need >= Math.ceil(ids.size / 2); need -= 1) { matching = decks.filter((deck) => overlap(deck, ids) >= need); if (matching.length >= 3 || !need) break; }
  const found = new Map<number, Partner & { weight: number; forms: Map<string, number> }>(); let total = 0;
  for (const deck of matching) {
    // Popular decks say more, but one famous deck should not drown out the rest.
    const weight = 1 + Math.log10(1 + (deck.stat?.games ?? 0)); total += weight;
    for (const card of deck.cards) {
      if (ids.has(card.id) || !cards.has(card.id) || (champion && isChampion(cards.get(card.id)))) continue;
      const entry = found.get(card.id) ?? { card, share: 0, weight: 0, forms: new Map() };
      entry.weight += weight; entry.forms.set(card.form, (entry.forms.get(card.form) ?? 0) + weight); found.set(card.id, entry);
    }
  }
  return {
    decks: matching.length, games: matching.reduce((sum, deck) => sum + (deck.stat?.games ?? 0), 0),
    cards: [...found.values()].sort((a, b) => b.weight - a.weight).map(({ card, weight, forms }) => ({ card: { id: card.id, form: [...forms].sort((a, b) => b[1] - a[1])[0]![0] as SiteCard["form"] }, share: weight / total })),
  };
}
/** Real decks that need the fewest changes, busiest first. */
export function nearestDecks(decks: readonly SiteDeck[], chosen: readonly SiteCard[], limit = 8): { deck: SiteDeck; shared: number }[] {
  const ids = new Set(chosen.map((card) => card.id));
  return decks.map((deck) => ({ deck, shared: overlap(deck, ids) })).filter(({ shared }) => shared >= Math.max(1, Math.ceil(ids.size / 2)))
    .sort((a, b) => b.shared - a.shared || (b.deck.stat?.games ?? 0) - (a.deck.stat?.games ?? 0)).slice(0, limit);
}
