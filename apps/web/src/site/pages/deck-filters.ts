import type { DeckShelf, FitDeck, SiteDeck } from "@draft-royale/shared";
import { rankFit, steadyRate } from "@draft-royale/shared";
import type { Direction, SortChoice } from "../filters";

/* Filters live in the address, so going back from a deck, or sharing the list, keeps them. */
export const ELIXIR = [["Up to 3.0", 0, 3], ["3.1 to 3.5", 3.05, 3.5], ["3.6 to 4.0", 3.55, 4], ["Over 4.0", 4.05, 20]] as const;
export const GAMES = [50, 100, 500, 1000, 5000] as const;
export const FORMS = { evolution: "Evolution", hero: "Hero", champion: "Champion", none: "None of these" } as const;
export type Form = keyof typeof FORMS;
export const SORTS = [
  { value: "best", label: "Best", start: "desc" }, { value: "wins", label: "Win rate", start: "desc" }, { value: "players", label: "Players", start: "desc" },
  { value: "games", label: "Games", start: "desc" }, { value: "elixir", label: "Elixir", start: "asc" }, { value: "fit", label: "Card levels", start: "desc" },
] as const satisfies readonly SortChoice<string>[];
export type Sort = (typeof SORTS)[number]["value"];
/** `auto` shows what can be played now, or what comes closest when nothing can. */
export type MineView = "" | "auto" | "ready" | "close";
export interface Filters { with: number[]; without: number[]; types: string[]; elixir: number; forms: Form[]; games: number; sort: Sort; direction: Direction; mine: MineView }

const startOf = (sort: Sort) => SORTS.find(({ value }) => value === sort)!.start;
const list = (value: string | null) => (value ?? "").split(",").filter(Boolean);
const ids = (value: string | null) => list(value).map(Number).filter((id) => Number.isInteger(id) && id > 0);
export function readFilters(search: string): Filters {
  const query = new URLSearchParams(search); const elixir = Number(query.get("elixir")); const games = Number(query.get("games")); const mine = query.get("mine") ?? "";
  // "Lowest elixir" was once a sort of its own.
  const asked = query.get("sort") === "cheap" ? "elixir" : query.get("sort"); const sort = SORTS.find(({ value }) => value === asked)?.value ?? "best"; const direction = query.get("dir");
  return {
    with: ids(query.get("with")), without: ids(query.get("without")), types: list(query.get("type")), elixir: ELIXIR[elixir - 1] ? elixir : 0, forms: list(query.get("forms")).filter((form): form is Form => form in FORMS),
    games: Number.isFinite(games) && games > 0 ? Math.round(games) : 0, sort, direction: direction === "asc" || direction === "desc" ? direction : startOf(sort), mine: mine === "ready" || mine === "close" ? mine : mine ? "auto" : "",
  };
}
export function writeFilters(filters: Filters): string {
  const query = new URLSearchParams(); const put = (key: string, value: string | number) => { if (value) query.set(key, String(value)); };
  put("mine", filters.mine === "auto" ? "on" : filters.mine);
  put("with", filters.with.join(",")); put("without", filters.without.join(",")); put("type", filters.types.join(",")); put("elixir", filters.elixir); put("forms", filters.forms.join(",")); put("games", filters.games);
  if (filters.sort !== "best") put("sort", filters.sort);
  if (filters.direction !== startOf(filters.sort)) put("dir", filters.direction);
  const text = query.toString().replaceAll("%2C", ",");
  return text && `?${text}`;
}
export const CLEAR = { with: [], without: [], types: [], elixir: 0, forms: [], games: 0 } satisfies Partial<Filters>;
export const filtering = (filters: Filters) => filters.with.length + filters.without.length + filters.types.length + filters.forms.length + Number(filters.elixir > 0) + Number(filters.games > 0);

type Part = "cards" | "types" | "elixir" | "forms" | "games";
const inBand = (deck: SiteDeck, band: number) => { const [, low, high] = ELIXIR[band - 1]!; return deck.elixir >= low && deck.elixir <= high; };
const uses = (deck: SiteDeck, form: Form, champions: ReadonlySet<number>): boolean =>
  form === "none" ? !deck.cards.some((card) => card.form !== "base" || champions.has(card.id)) : deck.cards.some((card) => form === "champion" ? champions.has(card.id) : card.form === form);
/** `except` leaves one filter out, to count what its choices would show. */
function passes(deck: SiteDeck, filters: Filters, champions: ReadonlySet<number>, except?: Part): boolean {
  const has = (id: number) => deck.cards.some((card) => card.id === id);
  return (except === "cards" || (filters.with.every(has) && !filters.without.some(has))) && (except === "types" || !filters.types.length || filters.types.includes(deck.archetype)) && (except === "elixir" || !filters.elixir || inBand(deck, filters.elixir))
    && (except === "forms" || filters.forms.every((form) => uses(deck, form, champions))) && (except === "games" || !filters.games || (deck.stat?.games ?? 0) >= filters.games);
}
const ORDER: Record<Exclude<Sort, "best">, (deck: SiteDeck) => number> = {
  wins: steadyRate, players: (deck) => deck.stat?.players ?? 0, games: (deck) => deck.stat?.games ?? 0, elixir: (deck) => deck.elixir, fit: (deck) => (deck as FitDeck).fit ?? 0,
};
/** The decks themselves come back, never copies, so a tile that stays on the page is not drawn again. */
export function sift<T extends SiteDeck>(decks: readonly T[], filters: Filters, champions: ReadonlySet<number>): T[] {
  const kept = decks.filter((deck) => passes(deck, filters, champions));
  if (filters.sort === "best") return filters.direction === "asc" ? kept.reverse() : kept;
  const value = ORDER[filters.sort]; const way = filters.direction === "asc" ? 1 : -1;
  return kept.sort((a, b) => (value(a) - value(b)) * way);
}
/** What each choice of each menu would leave, with the other filters as they are. */
export function tally(decks: readonly SiteDeck[], filters: Filters, champions: ReadonlySet<number>) {
  const left = (part: Part) => decks.filter((deck) => passes(deck, filters, champions, part));
  const types = new Map<string, number>(); for (const deck of decks) types.set(deck.archetype, 0); for (const { archetype } of left("types")) types.set(archetype, types.get(archetype)! + 1);
  const elixir = left("elixir"); const forms = left("forms"); const games = left("games");
  return {
    types: [...types].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])), elixir: ELIXIR.map((_, index) => elixir.filter((deck) => inBand(deck, index + 1)).length),
    forms: (Object.keys(FORMS) as Form[]).map((form) => [form, forms.filter((deck) => uses(deck, form, champions)).length] as const), games: GAMES.map((least) => games.filter((deck) => (deck.stat?.games ?? 0) >= least).length),
  };
}

/** Decks this account can play now, and decks one or two upgrades away, best first. When there are neither, the nearest few stand in. */
export function forMe(decks: readonly SiteDeck[], fit: (deck: SiteDeck) => FitDeck): { ready: FitDeck[]; close: FitDeck[] } {
  const fits = decks.map(fit).sort(rankFit);
  const ready = fits.filter((deck) => deck.status === "ready"); const close = fits.filter((deck) => deck.status === "close");
  return { ready, close: ready.length || close.length ? close : fits.slice(0, 12) };
}

// Modes ------------------------------------------------------------------------------------------------------------

export type GroupKey = "all" | "ranked" | "ladder" | "events" | "modes" | "famous";
export interface ModeChoice { key: string; label: string; games: number; live: boolean }
export interface ModeGroup { key: GroupKey; label: string; choices: ModeChoice[] }
const GROUPS: readonly [GroupKey, string][] = [["all", "All"], ["ranked", "Ranked"], ["ladder", "Trophy Road"], ["events", "Events"], ["modes", "Other modes"], ["famous", "Famous"]];
const groupOf = (shelf: Pick<DeckShelf, "key" | "kind">): GroupKey => shelf.key === "ranked" || shelf.key === "ladder" ? shelf.key : shelf.kind === "event" ? "events" : shelf.kind === "classic" || shelf.key === "twenty-wins" ? "famous" : "modes";
/** Every list of decks under the kind of thing it is. The six groups are always there, so nothing moves when the choices arrive. */
export function modeGroups(shelves: readonly DeckShelf[]): ModeGroup[] {
  return GROUPS.map(([key, label]) => ({
    key, label, choices: shelves.filter((shelf) => groupOf(shelf) === key).flatMap((shelf): ModeChoice[] => [
      { key: shelf.key, label: shelf.steps ? key === "ranked" ? "All leagues" : "All trophies" : shelf.label, games: shelf.games, live: shelf.live && shelf.kind === "event" },
      ...(shelf.steps ?? []).map((step) => ({ key: step.key, label: step.label, games: step.games, live: false })),
    ]),
  }));
}
/** The group an address belongs to, even before its shelf is known or after its event has ended. */
export function groupFor(key: string, groups: readonly ModeGroup[]): GroupKey {
  return groups.find((group) => group.choices.some((choice) => choice.key === key))?.key ?? (key === "all" ? "all" : /^ranked/.test(key) ? "ranked" : /^ladder/.test(key) ? "ladder" : /^event-/.test(key) ? "events" : /^(classics|twenty-wins)$/.test(key) ? "famous" : "modes");
}
