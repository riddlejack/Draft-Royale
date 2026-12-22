import type { ArenaCard, CardFact, OwnedCard, SiteDeck } from "@draft-royale/shared";
import { cardFacts, cardType, isFixedArenaElixirCost } from "@draft-royale/shared";
import type { Direction, SortChoice } from "./filters";

/** Inside a group any choice is enough; across groups a card has to match all. Roles are the exception: picking two asks for a card that is both. */
export interface CardFilters { text: string; rarity: string[]; type: string[]; elixir: number[]; form: string[]; roles: CardFact[]; spell: CardFact[]; hits: CardFact[]; moves: CardFact[]; range: CardFact[]; level: string }
export const NO_FILTERS: CardFilters = { text: "", rarity: [], type: [], elixir: [], form: [], roles: [], spell: [], hits: [], moves: [], range: [], level: "" };
export type FilterGroup = Exclude<keyof CardFilters, "text" | "level">;

export const RARITIES = [["common", "Common"], ["rare", "Rare"], ["epic", "Epic"], ["legendary", "Legendary"], ["champion", "Champion"]] as const;
export const TYPES = [["troop", "Troops"], ["building", "Buildings"], ["spell", "Spells"]] as const;
export const FORMS = [["evolution", "Evo"], ["hero", "Hero"], ["champion", "Champion"]] as const;
export const TRAITS: readonly { group: "roles" | "spell" | "hits" | "moves" | "range"; label: string; choices: readonly (readonly [CardFact, string])[] }[] = [
  { group: "roles", label: "Role", choices: [["win", "Win condition"], ["tank", "Tank"], ["swarm", "Swarm"], ["splash", "Splash"], ["spawner", "Spawner"]] },
  { group: "moves", label: "Moves", choices: [["ground", "Ground"], ["air", "Air"]] },
  { group: "range", label: "Range", choices: [["melee", "Melee"], ["ranged", "Ranged"]] },
  { group: "hits", label: "Hits", choices: [["hits-air", "Air"], ["hits-ground", "Ground only"], ["hits-buildings", "Buildings"]] },
  { group: "spell", label: "Spell", choices: [["small-spell", "Small"], ["big-spell", "Big"]] },
];
/** Costs from here up share one button. */
export const TOP_COST = 7;
export const costOf = (card: ArenaCard) => isFixedArenaElixirCost(card.elixir) ? card.elixir : null;

const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9 ]/g, "").trim();
/** Lower is better, null is no match: whole name, start of the name, start of a word, first letters ("mk"), anywhere. */
export function nameMatch(name: string, typed: string): number | null {
  const words = plain(typed); const full = plain(name); if (!words) return 0;
  const parts = full.split(" "); const joined = words.replace(/ /g, "");
  if (full === words) return 0; if (full.startsWith(words)) return 1; if (parts.some((part) => part.startsWith(words))) return 2;
  if (parts.length > 1 && parts.map((part) => part[0]).join("") === joined) return 2;
  return joined.length > 1 && full.replace(/ /g, "").includes(joined) ? 3 : null;
}
const any = <T>(wanted: readonly T[], test: (value: T) => boolean) => !wanted.length || wanted.some(test);
const formOf = (card: ArenaCard, form: string) => form === "champion" ? card.rarity === "champion" : card.forms.some((entry) => entry.key === form);
export const levelFits = (level: number, wanted: string) => !wanted || (wanted === "none" ? !level : level >= Number(wanted));

export function matches(card: ArenaCard, filters: CardFilters, owned?: ReadonlyMap<number, OwnedCard>): boolean {
  const facts = cardFacts(card); const cost = costOf(card); const has = (fact: CardFact) => facts.has(fact);
  return any(filters.rarity, (value) => card.rarity === value) && any(filters.type, (value) => cardType(card) === value)
    && any(filters.elixir, (value) => cost !== null && (value === TOP_COST ? cost >= value : cost === value)) && any(filters.form, (value) => formOf(card, value))
    && filters.roles.every(has) && any(filters.spell, has) && any(filters.hits, has) && any(filters.moves, has) && any(filters.range, has)
    && (!owned || levelFits(owned.get(card.id)?.level ?? 0, filters.level)) && nameMatch(card.name, filters.text) !== null;
}
/** How many cards a choice would leave, with everything else as it is now. */
export function countWith(cards: readonly ArenaCard[], filters: CardFilters, group: FilterGroup, value: string | number, owned?: ReadonlyMap<number, OwnedCard>): number {
  const now = filters[group] as readonly (string | number)[]; const next = group === "roles" ? now.includes(value) ? now : [...now, value] : [value];
  const asked = { ...filters, [group]: next } as CardFilters;
  return cards.reduce((sum, card) => sum + Number(matches(card, asked, owned)), 0);
}
export const activeCount = (filters: CardFilters) => (Object.keys(NO_FILTERS) as (keyof CardFilters)[]).reduce((sum, key) => sum + (key === "text" ? 0 : typeof filters[key] === "string" ? Number(Boolean(filters[key])) : (filters[key] as unknown[]).length), 0);

export type CardSort = "elixir" | "rarity" | "name" | "level" | "popular" | "wins";
export interface CardNumbers { /** Share of the games on record with this card in the deck. */ usage: number; winRate: number | null }
export const sortChoices = ({ levels, numbers }: { levels: boolean; numbers: boolean }): SortChoice<CardSort>[] => [
  { value: "elixir", label: "Elixir", start: "asc" }, { value: "rarity", label: "Rarity", start: "desc" }, { value: "name", label: "Name", start: "asc" },
  ...(levels ? [{ value: "level" as const, label: "My level", start: "desc" as const }] : []),
  ...(numbers ? [{ value: "popular" as const, label: "Popular", start: "desc" as const }, { value: "wins" as const, label: "Win rate", start: "desc" as const }] : []),
];
const RANK = new Map<string, number>(RARITIES.map(([key], index) => [key, index]));
export function sortCards(cards: readonly ArenaCard[], sort: CardSort, direction: Direction, { owned, numbers }: { owned?: ReadonlyMap<number, OwnedCard>; numbers?: ReadonlyMap<number, CardNumbers> } = {}): ArenaCard[] {
  const value = (card: ArenaCard): number | null => sort === "elixir" ? costOf(card) : sort === "rarity" ? RANK.get(card.rarity) ?? null : sort === "level" ? owned?.get(card.id)?.level ?? null
    : sort === "popular" ? numbers?.get(card.id)?.usage ?? null : sort === "wins" ? numbers?.get(card.id)?.winRate ?? null : 0;
  const turn = direction === "asc" ? 1 : -1; const cost = (card: ArenaCard) => costOf(card) ?? 99;
  return cards.map((card) => ({ card, value: value(card) })).sort((a, b) => {
    // Whatever has no number goes last, whichever way round the list is.
    if ((a.value === null) !== (b.value === null)) return a.value === null ? 1 : -1;
    const names = a.card.name.localeCompare(b.card.name);
    return sort === "name" ? names * turn : ((a.value ?? 0) - (b.value ?? 0)) * turn || cost(a.card) - cost(b.card) || names;
  }).map(({ card }) => card);
}
/** Win rates on fewer games than this say nothing about a card. */
const CARD_GAMES = 200;
/** How often each card is played and how it does, from the decks on the shelves. */
export function cardNumbers(decks: readonly SiteDeck[]): Map<number, CardNumbers> {
  const seen = new Map<number, { games: number; wins: number }>(); let total = 0;
  for (const deck of decks) {
    const games = deck.stat?.games ?? 0; if (!games) continue; total += games;
    for (const { id } of deck.cards) { const entry = seen.get(id) ?? { games: 0, wins: 0 }; entry.games += games; entry.wins += games * deck.stat!.winRate; seen.set(id, entry); }
  }
  return new Map([...seen].map(([id, { games, wins }]) => [id, { usage: games / total, winRate: games >= CARD_GAMES ? wins / games : null }]));
}
