import type { CardSwap, DeckCheck, DeckFix, DeckFixes, DeckRecord, DeckStat, OwnedCard, SiteCard, SiteDeck } from "@draft-royale/shared";
import { BIG_SPELLS, DEFENSIVE_BUILDINGS, defendsAir, OTHER_SPELLS, roleKnown, siteCardToken, SMALL_SPELLS } from "@draft-royale/shared";
import { ARCHETYPES, archetypeIndex, WIN_CONDITION_IDS } from "@draft-royale/ledger";
import type { LedgerGate } from "./ledger-gate.js";
import { averageElixir, baseKey, type CardIndex } from "./names.js";
import { MIN_GAMES, solid as enough, type Rating, type Shelf, type Shelves } from "./shelves.js";

const DAY = 86_400_000;
/** A deck is judged and compared by its own rate from here on; under it, decks of the same kind stand in. */
const SOLID_GAMES = 100;
/** Games of an even record added to every rate before comparing, on top of the few a shelf's own rate already has. */
const EVEN_GAMES = 140;
/** How sure a swap must be to beat the deck: one-sided 90%. */
const SURE = 1.28;
const SHOWN = 3;
const MAX_SWAPS = 3;
/** Cards a winning deck must share to be offered when no small change helps; one more when it wins another way. */
const LEAST_SHARED = 2;
/** Where decks are looked for, besides live events this deck is played in. */
const PROVEN = ["ranked", "ladder"];

interface Counts { games: number; wins: number }
export interface Account { owned: ReadonlyMap<number, OwnedCard>; target: number }
interface Candidate { deck: SiteDeck; shelf: Shelf; stat: DeckStat }

const rate = ({ games, wins }: Counts) => games ? wins / games : 0;
const round = (value: number) => Math.round(value * 10_000) / 10_000;
const steady = (winRate: number, games: number, even = EVEN_GAMES) => (winRate * games + even / 2) / (games + even);
const NONE: Rating = { games: 0, players: 0, winRate: 0.5 };
/** Several versions as one, each counting for its games. */
const together = (rows: readonly Rating[]): Rating => {
  const games = rows.reduce((total, row) => total + row.games, 0);
  return games ? { games, players: rows.reduce((total, row) => total + row.players, 0), winRate: rows.reduce((total, row) => total + row.winRate * row.games, 0) / games } : NONE;
};
const place = ({ shelf }: Shelf) => ({ key: shelf.key, label: shelf.label });

export function verdictOf(record: { games: number; winRate: number } | null): DeckFixes["verdict"] {
  if (!record || record.games < SOLID_GAMES) return "rare";
  const lean = steady(record.winRate, record.games, 100) - 0.5; const doubt = 0.5 / Math.sqrt(record.games + 100);
  return lean > doubt ? "winning" : lean < -doubt ? "losing" : "even";
}
/** How much better the second rate is, or null when the games do not show that it is. */
export function realGain(before: { games: number; winRate: number }, after: { games: number; winRate: number }): number | null {
  const gain = steady(after.winRate, after.games) - steady(before.winRate, before.games);
  const doubt = 0.5 * Math.sqrt(1 / (after.games + EVEN_GAMES) + 1 / (before.games + EVEN_GAMES));
  return after.winRate > before.winRate && gain >= 0.01 && gain >= SURE * doubt ? gain : null;
}

/**
 * Faults that cost games, checked against every Ranked and Trophy Road deck on record in December 2026: decks with no win condition won
 * 40% and 43%, with no air defence 49% and 43%, with no small spell 49% and 43%, at 4.6 elixir or more 47% and 43%, without an evolution
 * 37% and 39%, without a hero or champion 44% and 46%. Lacking a big spell or a building costs nothing until there are fewer than two spells as well.
 */
export function deckChecks(cards: readonly SiteCard[], index: CardIndex, owned?: ReadonlyMap<number, OwnedCard>): DeckCheck[] {
  const keys = cards.map((card) => index.get(card.id)?.key ?? ""); const checks: DeckCheck[] = [];
  const count = (group: ReadonlySet<string>) => keys.filter((key) => group.has(key)).length;
  if (cards.every((card) => roleKnown(card.id) && index.has(card.id))) {
    if (!cards.some((card) => WIN_CONDITION_IDS.has(card.id))) checks.push({ fault: "win" });
    if (!keys.some(defendsAir)) checks.push({ fault: "air" });
    if (!count(SMALL_SPELLS)) checks.push({ fault: "small-spell" });
    if (!count(BIG_SPELLS) && !count(DEFENSIVE_BUILDINGS) && count(SMALL_SPELLS) + count(OTHER_SPELLS) < 2) checks.push({ fault: "big-spell" });
  }
  if (averageElixir(cards, index) >= 4.6) checks.push({ fault: "elixir" });
  if (owned) {
    const evolutions = cards.filter((card) => card.form === "evolution").length;
    const heroes = cards.filter((card) => card.form === "hero" || (card.form === "base" && index.get(card.id)?.champion)).length;
    const slots = 3 - evolutions - heroes;
    const mine = [...owned.values()];
    for (const { fault, used, has } of [{ fault: "evolution" as const, used: evolutions, has: (card?: OwnedCard) => card?.evolution }, { fault: "hero" as const, used: heroes, has: (card?: OwnedCard) => card?.hero }]) {
      if (slots <= 0 || used >= 2) continue;
      const idle = cards.find((card) => card.form === "base" && !index.get(card.id)?.champion && has(owned.get(card.id)));
      if (idle) checks.push({ fault, card: { id: idle.id, form: fault } });
      else if (!used && mine.some(has)) checks.push({ fault });
    }
  }
  return checks;
}

/** Puts each card that leaves beside the one most like it: win condition for win condition, spell for spell, then by cost. */
export function pairSwaps(out: readonly SiteCard[], into: readonly SiteCard[], index: CardIndex): CardSwap[] {
  const role = (card: SiteCard) => { const key = index.get(card.id)?.key ?? ""; return WIN_CONDITION_IDS.has(card.id) ? "win" : SMALL_SPELLS.has(key) ? "small" : BIG_SPELLS.has(key) || OTHER_SPELLS.has(key) ? "big" : DEFENSIVE_BUILDINGS.has(key) ? "building" : defendsAir(key) ? "air" : "ground"; };
  const apart = (from: SiteCard, to: SiteCard) => (role(from) === role(to) ? 0 : 5) + Math.abs((index.get(from.id)?.elixir ?? 4) - (index.get(to.id)?.elixir ?? 4));
  const pairs = out.flatMap((from) => into.map((to) => ({ from, to, apart: apart(from, to) }))).sort((a, b) => a.apart - b.apart);
  const picked: CardSwap[] = [];
  for (const { from, to } of pairs) if (!picked.some((pair) => pair.from === from || pair.to === to)) picked.push({ from, to });
  return picked;
}

export interface FixerOptions { shelves: Shelves; gate: LedgerGate; index: CardIndex; now: () => number }
/** Finds proven decks a few cards away from any deck, and says how the deck itself does. */
export class DeckFixer {
  private kinds: { at: number; board: readonly Shelf[]; rates: Map<string, Promise<Counts[]>> } | null = null;
  constructor(private readonly options: FixerOptions) {}

  async fix(cards: readonly SiteCard[], account: Account | null = null): Promise<DeckFixes> {
    const { shelves, index } = this.options;
    await shelves.settled();
    const board = shelves.all(); const sources = board.filter((entry) => entry.source);
    const wanted = this.identity(cards); const versions = shelves.versions(cards).map((version) => ({ ...version, own: this.identity(version.cards) === wanted }));
    const played = sources.map((shelf) => {
      const rows = versions.map((version) => ({ own: version.own, rating: shelves.rating(version.id, shelf) })).filter(({ rating }) => rating.games > 0);
      return { shelf, exact: rows.find(({ own }) => own)?.rating ?? NONE, all: together(rows.map(({ rating }) => rating)) };
    });
    const compared = played.filter(({ shelf, all }) => PROVEN.includes(shelf.shelf.key) || (shelf.shelf.kind === "event" && all.games >= MIN_GAMES));

    /** This deck on one shelf: exactly as built when that is on record often enough, else in any forms. */
    const on = (shelf: Shelf, least: number): (Rating & { of: "deck" | "cards" }) | null => {
      const row = played.find((entry) => entry.shelf === shelf);
      return !row ? null : row.exact.games >= least && enough(row.exact) ? { ...row.exact, of: "deck" } : row.all.games >= least && enough(row.all) ? { ...row.all, of: "cards" } : null;
    };
    const best = [SOLID_GAMES, MIN_GAMES].flatMap((least) => {
      const found = played.flatMap(({ shelf }) => { const found = on(shelf, least); return found ? [{ shelf, ...found }] : []; });
      // The exact deck is the better answer wherever it has the games.
      return found.sort((a, b) => Number(b.of === "deck") - Number(a.of === "deck") || b.games - a.games).slice(0, 1);
    })[0];
    const record: DeckRecord | null = best ? { of: best.of, games: best.games, winRate: round(best.winRate), shelf: place(best.shelf) } : await this.kind(cards, compared.map((entry) => entry.shelf));
    const measured = record && record.of !== "archetype" ? record : null;
    const verdict = verdictOf(measured);
    const checks = deckChecks(cards, index, account?.owned)
      // A deck that wins without a small spell does not need one.
      .filter(({ fault }) => verdict !== "winning" || fault === "evolution" || fault === "hero");
    const result = { verdict, record, games: played.reduce((total, { all }) => total + all.games, 0), checks, personal: Boolean(account) };

    const solid = compared.filter(({ shelf }) => on(shelf, SOLID_GAMES));
    const places = (solid.length ? solid : compared).map((entry) => entry.shelf);
    const usual = new Map(await Promise.all(places.map(async (shelf) => [shelf, await this.kind(cards, [shelf])] as const)));
    const kind = ARCHETYPES[archetypeIndex(cards.map((card) => card.id))];
    let seen = 0;
    const fixes = this.candidates(cards, places, 8 - MAX_SWAPS).flatMap((candidate) => {
      const change = this.change(cards, candidate.deck, account);
      if (!change) return [];
      seen += 1;
      const mine = on(candidate.shelf, SOLID_GAMES);
      const before = mine ? { games: mine.games, winRate: mine.winRate } : null;
      const gain = realGain(before ?? usual.get(candidate.shelf) ?? { games: 0, winRate: 0.5 }, candidate.stat);
      if (gain === null || verdictOf(candidate.stat) !== "winning") return [];
      // A thin record of the deck's own still counts for something.
      if (measured && !before && steady(candidate.stat.winRate, candidate.stat.games) <= steady(measured.winRate, measured.games)) return [];
      // A new win condition is a new way to play, so it has to promise more.
      const fix: DeckFix = { deck: candidate.deck, stat: candidate.stat, shelf: place(candidate.shelf), before: before && { games: before.games, winRate: round(before.winRate) }, ...change };
      return [{ fix, worth: gain * 100 - 1.5 * Math.max(0, change.swaps.length - 1)  - 0.3 * change.forms.length - (candidate.deck.archetype === kind ? 0 : 4) }];
    }).sort((a, b) => b.worth - a.worth).map(({ fix }) => fix);
    // Something to play now comes before something to unlock or raise first.
    const now = fixes.filter((fix) => !fix.short.length);
    const shown = this.distinct(now.length ? now : fixes.filter((fix) => fix.short.length === 1));
    return { ...result, fixes: shown, compared: seen, closest: shown.length || verdict === "winning" || verdict === "even" ? [] : this.closest(cards, places, account) };
  }

  /** Winning decks to move to: the most shared cards, the same win condition, and little to raise or unlock. */
  private closest(cards: readonly SiteCard[], shelves: readonly Shelf[], account: Account | null): DeckFixes["closest"] {
    const at = archetypeIndex(cards.map((card) => card.id));
    return this.candidates(cards, shelves, LEAST_SHARED).flatMap(({ deck, stat, shelf }) => {
      const change = verdictOf(stat) === "winning" ? this.change(cards, deck, account) : null;
      if (!change || change.short.length > 3) return [];
      const shared = 8 - change.swaps.length; const same = archetypeIndex(deck.cards.map((card) => card.id)) === at;
      if (shared === LEAST_SHARED && !same) return [];
      return [{ deck, stat, shelf: place(shelf), shared, near: shared + 1.5 * Number(same) - 0.7 * change.short.length }];
    }).sort((a, b) => b.near - a.near || steady(b.stat.winRate, b.stat.games) - steady(a.stat.winRate, a.stat.games))
      .filter((entry, at) => at === 0 || (at === 1 && entry.shared > LEAST_SHARED)).map(({ near: _near, ...entry }) => entry);
  }

  private identity(cards: readonly SiteCard[]) { return cards.map(siteCardToken).sort().join("-"); }

  /** Leaves out a longer way to the same change. */
  private distinct(fixes: readonly DeckFix[]): DeckFix[] {
    const picked: DeckFix[] = [];
    for (const fix of fixes) {
      const into = new Set(fix.swaps.map(({ to }) => to.id));
      if (!picked.some((other) => other.swaps.length > 0 && other.swaps.every(({ to }) => into.has(to.id)))) picked.push(fix);
      if (picked.length === SHOWN) break;
    }
    return picked;
  }

  /** The cards and forms that differ, or null when this account does not own them all. */
  private change(cards: readonly SiteCard[], deck: SiteDeck, account: Account | null): Pick<DeckFix, "swaps" | "forms" | "short"> | null {
    const mine = new Map(cards.map((card) => [card.id, card])); const theirs = new Set(deck.cards.map((card) => card.id));
    const out = cards.filter((card) => !theirs.has(card.id)); const into = deck.cards.filter((card) => !mine.has(card.id));
    const forms = deck.cards.flatMap((to) => { const from = mine.get(to.id); return from && from.form !== to.form ? [{ from, to }] : []; });
    const short: SiteCard[] = [];
    if (account) {
      if (into.some((card) => !account.owned.has(card.id))) return null;
      // One level short is playable, and so is anything as high as the lowest card it replaces.
      const least = Math.min(account.target - 1, ...out.flatMap((card) => account.owned.get(card.id)?.level ?? []));
      short.push(...[...into, ...forms.map(({ to }) => to)].filter((card) => {
        const have = account.owned.get(card.id);
        return (card.form === "evolution" && !have?.evolution) || (card.form === "hero" && !have?.hero) || (!forms.some(({ to }) => to === card) && (have?.level ?? 0) < least);
      }));
    }
    return { swaps: pairSwaps(out, into, this.options.index), forms, short };
  }

  /** Decks with real results on these shelves that share at least this many cards, each on the shelf where it is played most. */
  private candidates(cards: readonly SiteCard[], shelves: readonly Shelf[], shared: number): Candidate[] {
    const ids = new Set(cards.map((card) => card.id)); const found = new Map<string, Candidate>();
    const near = (deck: SiteDeck) => deck.cards.filter((card) => ids.has(card.id)).length >= shared && this.identity(deck.cards) !== this.identity(cards);
    const offer = (candidate: Candidate) => { const key = baseKey(candidate.deck.cards); if (candidate.stat.games > (found.get(key)?.stat.games ?? 0)) found.set(key, candidate); };
    for (const shelf of shelves) for (const deck of shelf.pool) if (deck.stat && near(deck)) offer({ deck, shelf, stat: deck.stat });
    for (const deck of this.options.shelves.find("classics")?.pool ?? []) {
      if (!deck.stat || !near(deck)) continue;
      const id = this.options.gate.use((ledger) => ledger.get<{ id: number }>("SELECT id FROM deck WHERE key=?", this.identity(deck.cards))?.id, undefined);
      if (id === undefined) continue;
      for (const shelf of shelves) {
        const rating = this.options.shelves.rating(id, shelf);
        if (enough(rating)) offer({ deck, shelf, stat: { games: rating.games, players: rating.players, winRate: round(rating.winRate), usage: shelf.shelf.games ? Math.round(rating.games / shelf.shelf.games * 1e5) / 1e5 : 0 } });
      }
    }
    return [...found.values()];
  }

  /** Games and wins (a draw is half) of decks on one shelf, over the same days the shelf itself counts. */
  private read(decks: readonly number[], { source }: Shelf): Map<number, Counts> {
    if (!source || !decks.length) return new Map();
    const today = Math.floor(this.options.now() / DAY); const days = Array.from({ length: source.days }, (_, age) => today - age);
    const marks = (list: readonly unknown[]) => list.map(() => "?").join(",");
    const rows = this.options.gate.use((ledger) => ledger.all<{ deck: number; n: number; w: number; d: number }>(
      `SELECT deck,sum(n) n,sum(w) w,sum(d) d FROM deck_day WHERE day IN (${marks(days)}) AND bucket=? AND deck IN (${marks(decks)}) GROUP BY deck`, ...days, source.bucket, ...decks), []);
    return new Map(rows.map(({ deck, n, w, d }) => [deck, { games: n, wins: w + d / 2 }]));
  }

  /** How all decks of this kind do, on whichever of the shelves has seen most of them. */
  private async kind(cards: readonly SiteCard[], shelves: readonly Shelf[]): Promise<DeckRecord | null> {
    const at = archetypeIndex(cards.map((card) => card.id));
    const found = (await Promise.all(shelves.map(async (shelf) => ({ shelf, counts: (await this.rates(shelf))[at] ?? { games: 0, wins: 0 } })))).filter(({ counts }) => counts.games >= SOLID_GAMES).sort((a, b) => b.counts.games - a.counts.games)[0];
    return found ? { of: "archetype", games: found.counts.games, winRate: round(rate(found.counts)), shelf: place(found.shelf) } : null;
  }
  private rates(shelf: Shelf): Promise<Counts[]> {
    const { shelves, now } = this.options; const board = shelves.all();
    if (this.kinds?.board !== board || now() - this.kinds.at > 1_800_000) this.kinds = { at: now(), board, rates: new Map() };
    const known = this.kinds.rates;
    if (!known.has(shelf.shelf.key)) known.set(shelf.shelf.key, this.countKinds(shelf));
    return known.get(shelf.shelf.key)!;
  }
  private async countKinds(shelf: Shelf): Promise<Counts[]> {
    const { bucket, days } = shelf.source!; const today = Math.floor(this.options.now() / DAY);
    const rows = this.options.gate.use((ledger) => ledger.all<{ a: number; b: number; n: number; w: number }>("SELECT a,b,sum(n) n,sum(w) w FROM matchup_day WHERE day>=? AND day<=? AND bucket=? GROUP BY a,b", today - days + 1, today, bucket), []);
    const rates = ARCHETYPES.map((): Counts => ({ games: 0, wins: 0 })); const won = new Map(rows.map((row) => [`${row.a}:${row.b}`, row.w]));
    // Only wins are stored; whatever neither side won was a draw.
    for (const { a, b, n, w } of rows) if (rates[a]) { rates[a].games += n; rates[a].wins += a === b ? n / 2 : w + (n - w - (won.get(`${b}:${a}`) ?? 0)) / 2; }
    // Kinds named after the first ledgers were written still sit under "Other" in old matchup rows, so these are counted deck by deck.
    const first = ARCHETYPES.indexOf("Other"); const last = this.options.gate.use((ledger) => ledger.get<{ id: number | null }>("SELECT max(id) id FROM deck")?.id ?? 0, 0);
    for (let at = first; at < rates.length; at += 1) rates[at] = { games: 0, wins: 0 };
    for (let from = 0; from < last; from += 20_000) {
      const decks = new Map(this.options.gate.use((ledger) => ledger.all<{ id: number; arch: number }>("SELECT id,arch FROM deck WHERE id>? AND id<=? AND arch>=?", from, from + 20_000, first), []).map(({ id, arch }) => [id, arch]));
      for (const [id, counts] of this.read([...decks.keys()], shelf)) { const total = rates[decks.get(id)!]; if (total) { total.games += counts.games; total.wins += counts.wins; } }
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    return rates;
  }
}
