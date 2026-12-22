import type { DeckMatchup, DeckPage, DeckShelf, DeckStat, FriendlyMode, ShelfPage, SiteCard, SiteDeck, SiteForm, SiteHome } from "@draft-royale/shared";
import { LEAGUES, siteCardToken, siteDeckKey } from "@draft-royale/shared";
import { ARCHETYPES, LAST_LEAGUE, openFriendlyModes, tokenForm, tokenId, TOP_LEAGUE_STEP, TOP_RATING, TOP_TROPHY_STEP, YOUNG_TROPHIES } from "@draft-royale/ledger";
import type { LedgerGate } from "./ledger-gate.js";
import { archetypeOf, averageElixir, baseKey, deckNames, DeckNames, type CardIndex } from "./names.js";
import { playedOrder, slotOrder, type SeedDeck, type Seeds } from "./seeds.js";

const DAY = 86_400_000;
/** Rows read before other requests get a turn. */
const SLICE = 3000;
const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));
/** No win rate is shown for fewer games, or from fewer players, than this. */
export const MIN_GAMES = 20;
export const MIN_PLAYERS = 10;
/** The most one player counts for in a deck's win rate: a few games, or a twentieth of a much-played deck. */
const PLAYER_GAMES = 5;
const PLAYER_SHARE = 0.05;
/** Games of an even record added to every win rate, so luck in a thin sample does not pass for strength. */
const EVEN_GAMES = 100;
/** Decks known to do worse than this are neither listed nor recommended. */
export const LOSING = 0.48;
/** Players a deck needs to be listed for being popular, before its win rate means anything. */
const SOME_PLAYERS = 3;
const POPULAR = 24;
const WIDE = 1500;
const SHOWN = 80;
const POOL = 400;
/** Leagues and stretches of Trophy Road with fewer proven decks than this are joined to the next one. */
const STEP_DECKS = 12;
const STEP_POOL = 200;
const SNAPSHOT = "site:shelves:5";

/** Steps of Ranked and Trophy Road are kept by player only, so they are counted from there. Several joined ones make one bucket: "ranked:4+ranked:5". */
const isStep = (bucket: string) => /^(ranked|ladder):/.test(bucket);

interface Bucket { key: string; bucket: string; label: string; kind: DeckShelf["kind"]; levelsMatter: boolean }
const META: readonly Bucket[] = [
  { key: "ranked", bucket: "ranked", label: "Ranked", kind: "meta", levelsMatter: true },
  { key: "ladder", bucket: "ladder", label: "Trophy Road", kind: "meta", levelsMatter: true },
  { key: "2v2", bucket: "2v2", label: "2v2", kind: "meta", levelsMatter: false },
  { key: "challenge", bucket: "challenge", label: "Classic & Grand Challenge", kind: "challenge", levelsMatter: false },
  { key: "war", bucket: "war", label: "Clan War", kind: "meta", levelsMatter: true },
  { key: "tournament", bucket: "tournament", label: "Tournaments", kind: "challenge", levelsMatter: false },
];

type Counts = [games: number, wins: number, draws: number];
interface Cell { at: number; total: number; rows: Map<number, Counts> }
interface Window { total: number; days: number; rows: Map<number, Counts> }
/** How a deck does across the people who play it. */
export interface Rating { games: number; players: number; winRate: number }
interface Rated { deck: number; cards: SiteCard[]; rating: Rating }
/** A deck some people play, with a win rate when enough of them do. */
export interface PopularDeck { cards: SiteCard[]; players: number; winRate: number | null }
export interface Shelf { shelf: DeckShelf; decks: SiteDeck[]; /** Further decks worth checking against an account, beyond what the page lists. */ pool: SiteDeck[]; /** Where the numbers come from, and over how many days. */ source: { bucket: string; days: number } | null }
/** A joined run of steps, from the lowest to the highest. */
interface Step { parent: string; from: number; to: number; page: Shelf }
interface Board { shelves: Shelf[]; steps: Step[]; matchups: Record<string, DeckMatchup[]>; /** Decks from every shelf that enough people play, most played first. */ popular: { key: string; players: number; winRate: number | null }[]; home: SiteHome }

const [MASTER] = LEAGUES[0].split(" ");
/** "Master I to III", "Champion to Royal Champion", or one league by its name. */
export function leagueLabel(from: number, to: number): string {
  if (from > LAST_LEAGUE) return `Top players, ${TOP_RATING.toLocaleString("en")}+`;
  const [low, high] = [LEAGUES[from - 1]!, LEAGUES[Math.min(to, LAST_LEAGUE) - 1]!];
  return low === high ? low : `${low} to ${high.startsWith(`${MASTER} `) ? high.slice(MASTER!.length + 1) : high}`;
}
/** "Under 8,000", "10,000 to 12,999" or "13,000+". */
export function trophyLabel(from: number, to: number): string {
  const text = (value: number) => value.toLocaleString("en");
  return to >= TOP_TROPHY_STEP ? `${text(from * 1000)}+` : from ? `${text(from * 1000)} to ${text(to * 1000 + 999)}` : `Under ${text((to + 1) * 1000)}`;
}

/** Pulls thin samples toward even, so a deck has to earn a high place. */
const strength = (games: number, rate: number, usual: number) => (rate * games + usual / 2) / (games + usual);
const round = (value: number, places = 4) => Math.round(value * 10 ** places) / 10 ** places;
export const solid = (rating: Rating) => rating.games >= MIN_GAMES && rating.players >= MIN_PLAYERS;
const statOf = (rating: Rating | undefined, total: number): DeckStat | null =>
  rating && solid(rating) ? { games: rating.games, players: rating.players, winRate: round(rating.winRate), usage: round(total ? rating.games / total : 0, 5) } : null;
export const parseTokens = (cards: string): SiteCard[] => cards.split("-").map((token) => ({ id: tokenId(token), form: tokenForm(token) }));
const sortedKey = (cards: readonly SiteCard[]) => cards.map(siteCardToken).sort().join("-");

export interface ShelvesOptions { gate: LedgerGate; index: CardIndex; seeds: Seeds; now?: () => number }

export class Shelves {
  private board: Board;
  private names: DeckNames;
  private readonly cells = new Map<string, Cell>();
  private running: Promise<void> | null = null;
  private ready = false;
  readonly eventTitles = new Map<number, string>();
  readonly modeNames = new Map<number, string>();
  private readonly now: () => number;

  constructor(private readonly options: ShelvesOptions) {
    this.now = options.now ?? Date.now;
    this.names = this.freshNames();
    this.board = { shelves: this.seedShelves(new Map(), new Map(), this.names), steps: [], matchups: {}, popular: [], home: { players: 0, battles: 0, updatedAt: null, shelves: [], friendly: [] } };
    this.board.home.shelves = this.board.shelves.map((entry) => entry.shelf);
    this.restore();
  }

  /** The last board survives a restart, so the first visitor after one does not wait for a full count. */
  private restore() {
    const saved = this.options.gate.use((ledger) => ledger.meta(SNAPSHOT), null);
    if (!saved) return;
    try {
      const { at, board } = JSON.parse(saved) as { at: number; board: Board };
      if (this.now() - at > 3 * DAY || !board.shelves.length) return;
      this.board = board;
      this.names = this.freshNames();
      for (const entry of board.shelves) for (const deck of entry.pool) this.names.claim(deck.cards, deck.name);
      this.ready = true;
    } catch { /* an unreadable snapshot is simply rebuilt */ }
  }
  /** Famous decks take their well-known names before any other deck can. */
  private freshNames() {
    const names = new DeckNames(this.options.index);
    for (const seed of this.options.seeds.classics) if (seed.name) names.claim(seed.cards, seed.name);
    return names;
  }

  async home(): Promise<SiteHome> { await this.settled(); return { ...this.board.home, friendly: this.board.home.friendly ?? [] }; }
  async shelf(key: string, all = false): Promise<ShelfPage | null> {
    await this.settled();
    const found = this.find(key);
    return found ? { shelf: found.shelf, decks: all && found.shelf.count > found.decks.length ? found.pool : found.decks } : null;
  }
  /** A step may have been joined with others, or be too thin to show, since its address was shared. */
  find(key: string): Shelf | null {
    const step = /^(ranked|ladder)-(\d+)$/.exec(key); const at = Math.floor(Number(step?.[2]) / (step?.[1] === "ladder" ? 1000 : 1));
    const joined = step && this.board.steps.filter((entry) => entry.parent === step[1] && at >= entry.from && at <= entry.to).sort((a, b) => (a.to - a.from) - (b.to - b.from))[0];
    return joined?.page ?? this.board.shelves.find((entry) => entry.shelf.key === (step?.[1] ?? key)) ?? null;
  }
  all(): readonly Shelf[] { return this.board.shelves; }
  /** Right after the first start there is nothing to show yet; wait a moment for it. */
  async settled(limit = 2500) {
    if (this.ready) return;
    await Promise.race([this.refresh(), new Promise((resolve) => setTimeout(resolve, limit).unref())]);
  }
  describe(cards: readonly SiteCard[], stat: DeckStat | null = null, labels: string[] = [], names = this.names): SiteDeck {
    return { key: siteDeckKey(cards), name: names.read(cards), archetype: archetypeOf(cards), cards: [...cards], elixir: averageElixir(cards, this.options.index), stat, labels };
  }

  /** A player's own decks: near copies of one another still need names that tell them apart. */
  describeAll(decks: readonly SiteCard[][]): SiteDeck[] {
    const used = new Set<string>();
    return decks.map((cards) => {
      const deck = this.describe(cards);
      const name = [deck.name, ...deckNames(cards, this.options.index)].find((option) => !used.has(option)) ?? deck.name;
      used.add(name);
      return { ...deck, name };
    });
  }

  refresh(): Promise<void> {
    return this.running ??= this.build().then((built) => { if (built) this.ready = true; }).catch((error: unknown) => { console.error("Shelves:", error instanceof Error ? error.message : error); }).finally(() => { this.running = null; });
  }

  // Reading the ledger -------------------------------------------------------------------------------------------

  /** One day of one bucket. Finished days are read again only now and then, for battles that arrive late. */
  private async cell(day: number, bucket: string, today: number): Promise<Cell> {
    const key = `${day}:${bucket}`;
    const known = this.cells.get(key);
    if (known && day < today - 1 && this.now() - known.at < 6 * 3_600_000) return known;
    const rows = new Map<number, Counts>();
    let total = 0; let after = -1; let floor = 1;
    for (;;) {
      const page = this.options.gate.use((ledger) => ledger.all<{ deck: number; n: number; w: number; d: number }>(
        isStep(bucket) ? "SELECT deck,sum(n) n,0 w,0 d FROM deck_pilot WHERE day=? AND bucket=? AND deck>? GROUP BY deck ORDER BY deck LIMIT ?" : "SELECT deck,n,w,d FROM deck_day WHERE day=? AND bucket=? AND deck>? ORDER BY deck LIMIT ?", day, bucket, after, SLICE), null);
      if (!page) return known ?? { at: 0, total, rows };
      for (const row of page) { total += row.n; if (row.n >= floor) rows.set(row.deck, [row.n, row.w, row.d]); }
      // Decks seen once or twice in a busy day cannot reach the minimum, and there are millions of them.
      if (rows.size > 40_000) { floor += 1; for (const [deck, counts] of rows) if (counts[0] < floor) rows.delete(deck); }
      if (page.length < SLICE) break;
      after = page.at(-1)!.deck;
      await breathe();
    }
    const cell = { at: this.now(), total, rows };
    this.cells.set(key, cell);
    await breathe();
    return cell;
  }
  private async window(bucket: string, today: number, days: number): Promise<Window> {
    const rows = new Map<number, Counts>(); let total = 0;
    for (const part of bucket.split("+")) for (let age = 0; age < days; age += 1) {
      const cell = await this.cell(today - age, part, today);
      total += cell.total;
      let step = 0;
      for (const [deck, [n, w, d]] of cell.rows) {
        const sum = rows.get(deck);
        if (sum) { sum[0] += n; sum[1] += w; sum[2] += d; } else rows.set(deck, [n, w, d]);
        if ((step += 1) % 20_000 === 0) await breathe();
      }
    }
    return { total, days, rows };
  }
  /** The last week when it says enough, else further back. */
  private async survey(bucket: string, today: number): Promise<{ window: Window; rated: Rated[] }> {
    for (const days of [7, 14, 30]) {
      const window = await this.window(bucket, today, days); const rated = await this.rated(bucket, today, window);
      const floor = this.floor(window.total);
      if (days === 30 || rated.filter(({ rating }) => solid(rating) && rating.games >= floor).length >= 16) return { window, rated };
    }
    throw new Error("unreachable");
  }
  /** One deck in one bucket, with every player held to a few games' worth so that nobody's streak decides it. */
  private rate(deck: number, bucket: string, today: number, days: number): Rating {
    const row = this.options.gate.use((ledger) => ledger.get<{ games: number | null; players: number; counted: number | null; won: number | null }>(
      `WITH pilot AS MATERIALIZED (SELECT pid,sum(n) n,sum(w) w FROM deck_pilot WHERE day IN (SELECT value FROM json_each(?)) AND bucket IN (SELECT value FROM json_each(?)) AND deck=? GROUP BY pid),
        most AS (SELECT max(${PLAYER_GAMES},${PLAYER_SHARE}*sum(n)) n FROM pilot)
      SELECT sum(p.n) games,count(*) players,sum(min(p.n,m.n)) counted,sum(min(p.n,m.n)*p.w/p.n) won FROM pilot p,most m`,
      JSON.stringify(Array.from({ length: days }, (_, age) => today - age)), JSON.stringify(bucket.split("+")), deck), undefined);
    return { games: row?.games ?? 0, players: row?.players ?? 0, winRate: strength(row?.counted ?? 0, (row?.won ?? 0) / (row?.counted || 1), EVEN_GAMES) };
  }
  /** One version of a deck as this shelf counts it. */
  rating(deck: number, { source }: Shelf): Rating { return source ? this.rate(deck, source.bucket, Math.floor(this.now() / DAY), source.days) : { games: 0, players: 0, winRate: 0.5 }; }
  /** Games a deck needs to be listed: more on busy shelves, where luck has more decks to choose from. */
  private floor(total: number) { return Math.max(MIN_GAMES, Math.min(500, Math.round(total * 0.001))); }

  /** Games and wins of decks on one shelf, counted the way the shelf itself counts them. */
  counted(decks: readonly number[], { source }: Shelf): Map<number, { games: number; players: number; wins: number }> {
    if (!source) return new Map();
    const today = Math.floor(this.now() / DAY);
    return new Map(decks.map((deck) => [deck, this.rate(deck, source.bucket, today, source.days)] as const).filter(([, { games }]) => games > 0).map(([deck, { games, players, winRate }]) => [deck, { games, players, wins: winRate * games }]));
  }
  /** The most played version of every eight cards that a few games were played with. */
  private async rated(bucket: string, today: number, window: Window): Promise<Rated[]> {
    const candidates = [...window.rows].filter(([, counts]) => counts[0] >= 8).sort((a, b) => b[1][0] - a[1][0]).slice(0, isStep(bucket) ? 1000 : 3000);
    const found = new Map<string, Rated>();
    for (const [at, [deck]] of candidates.entries()) {
      const row = this.options.gate.use((ledger) => ledger.get<{ cards: string }>("SELECT cards FROM deck WHERE id=?", deck), undefined);
      if (!row) continue;
      const cards = playedOrder(parseTokens(row.cards), this.options.index); const key = baseKey(cards);
      // Candidates come most played first, so the first version met is the one to keep.
      if (!found.has(key)) found.set(key, { deck, cards, rating: this.rate(deck, bucket, today, window.days) });
      if (at % 25 === 24) await breathe();
    }
    return [...found.values()];
  }
  /** Decks that win across enough players, strongest first. A thin shelf is filled with what most people play, without a win rate. */
  private ranking(rated: readonly Rated[], total: number): Rated[] {
    const floor = this.floor(total);
    const score = ({ rating }: Rated) => rating.winRate + 0.004 * Math.log2(rating.games / floor);
    const winning = rated.filter(({ rating }) => solid(rating) && rating.winRate >= LOSING).sort((a, b) => score(b) - score(a));
    // Less played decks follow the well proven ones, so that luck never leads but a filter has more to find.
    const proven = [...winning.filter(({ rating }) => rating.games >= floor), ...winning.filter(({ rating }) => rating.games < floor)];
    if (proven.length >= 12) return proven;
    const popular = rated.filter(({ rating }) => rating.players >= SOME_PLAYERS && !solid(rating)).sort((a, b) => b.rating.players - a.rating.players || b.rating.games - a.rating.games);
    return [...proven, ...popular.slice(0, POPULAR - proven.length)];
  }

  /** Decks people play around this many trophies. Empty above the reach of newer players. */
  near(trophies: number): PopularDeck[] {
    if (trophies <= 0 || trophies >= YOUNG_TROPHIES) return [];
    const today = Math.floor(this.now() / DAY); const band = Math.floor(trophies / 1000);
    const rows = this.options.gate.use((ledger) => ledger.all<{ cards: string; players: number; n: number; w: number }>(
      `SELECT d.cards,count(DISTINCT p.pid) players,sum(p.n) n,sum(p.w) w FROM deck_pilot p JOIN deck d ON d.id=p.deck
      WHERE p.day IN (SELECT value FROM json_each(?)) AND p.bucket IN (?,?,?) GROUP BY p.deck HAVING sum(p.w)*2>=sum(p.n) ORDER BY players DESC,n DESC LIMIT 400`,
      JSON.stringify(Array.from({ length: 30 }, (_, age) => today - age)), ...[band - 1, band, band + 1].map((step) => `ladder:${step}`)), []);
    return rows.filter((row) => row.players >= 2 || row.n >= 5).map((row) => ({ cards: parseTokens(row.cards), players: row.players, winRate: null }));
  }
  /** Decks from every shelf that several people play, most played first. */
  popular(): PopularDeck[] { return (this.board.popular ?? []).map(({ key, players, winRate }) => ({ cards: parseTokens(key), players, winRate })); }

  /** Every version of the same eight cards on record. Deck keys are unique, so this is a handful of exact lookups. */
  versions(cards: readonly SiteCard[]): { id: number; cards: SiteCard[] }[] {
    const options = cards.map((card): SiteForm[] => {
      const info = this.options.index.get(card.id);
      return ["base", ...(info?.evolution || card.form === "evolution" ? ["evolution" as const] : []), ...(info?.hero || card.form === "hero" ? ["hero" as const] : [])];
    });
    const keys: string[] = [];
    const walk = (at: number, special: number, evolutions: number, heroes: number, chosen: SiteCard[]) => {
      if (at === cards.length) { keys.push(sortedKey(chosen)); return; }
      for (const form of options[at]!) {
        if (form !== "base" && (special === 3 || (form === "evolution" ? evolutions : heroes) === 2)) continue;
        walk(at + 1, special + (form === "base" ? 0 : 1), evolutions + (form === "evolution" ? 1 : 0), heroes + (form === "hero" ? 1 : 0), [...chosen, { id: cards[at]!.id, form }]);
      }
    };
    walk(0, 0, 0, 0, []);
    return this.options.gate.use((ledger) => keys.flatMap((key) => {
      const row = ledger.get<{ id: number; cards: string }>("SELECT id,cards FROM deck WHERE key=?", key);
      return row ? [{ id: row.id, cards: parseTokens(row.cards) }] : [];
    }), []);
  }

  /**
   * Ranked by league and Trophy Road by trophies, highest first. A step with too few proven decks to say anything is joined with
   * the next one down, so a quiet week shows fewer, wider steps rather than noise.
   */
  private async steps(parent: "ranked" | "ladder", today: number) {
    const leagues = parent === "ranked";
    const count = async (from: number, to: number) => {
      const { window, rated } = await this.survey(Array.from({ length: to - from + 1 }, (_, at) => `${parent}:${from + at}`).join("+"), today);
      return { from, to, label: leagues ? leagueLabel(from, to) : trophyLabel(from, to), window, ranked: this.ranking(rated, window.total), proven: rated.filter(({ rating }) => solid(rating) && rating.winRate >= LOSING).length };
    };
    const out: Awaited<ReturnType<typeof count>>[] = [];
    if (leagues) for (const from of [TOP_LEAGUE_STEP, LAST_LEAGUE]) { const step = await count(from, TOP_LEAGUE_STEP); if (step.proven >= STEP_DECKS) out.push(step); }
    let to: number | null = null; const top = leagues ? LAST_LEAGUE - 1 : TOP_TROPHY_STEP; const low = leagues ? 1 : 0;
    for (let from = top; from >= low; from -= 1) {
      const step = await count(from, to ??= from);
      if (step.proven >= STEP_DECKS) { out.push(step); to = null; }
    }
    // What is left at the bottom joins the step above, but never the last league: that would no longer be what it is called.
    const last = out.at(-1);
    if (to !== null && last && last.from > low && !(leagues && last.from >= LAST_LEAGUE)) out.splice(-1, 1, await count(low, last.to));
    return leagues || out.length > 1 ? out : [];
  }

  // Building the board -------------------------------------------------------------------------------------------

  /** All games of one version, and its numbers where it is played most: the same ones its own page leads with. */
  private total(deck: number, windows: ReadonlyMap<string, Window>, today: number): { games: number; stat: DeckStat | null } {
    const found = [...windows].flatMap(([bucket, window]) => window.rows.has(deck) ? [{ rating: this.rate(deck, bucket, today, window.days), total: window.total }] : []).sort((a, b) => b.rating.games - a.rating.games);
    return { games: found.reduce((sum, entry) => sum + entry.rating.games, 0), stat: found[0] ? statOf(found[0].rating, found[0].total) : null };
  }
  private seedShelves(versions: ReadonlyMap<string, { id: number; cards: SiteCard[] }[]>, totals: ReadonlyMap<number, { games: number; stat: DeckStat | null }>, names: DeckNames): Shelf[] {
    const build = (seeds: readonly SeedDeck[]) => {
      const seen = new Set<string>(); const decks: SiteDeck[] = [];
      for (const seed of seeds) {
        const base = baseKey(seed.cards);
        if (seen.has(base)) continue;
        seen.add(base);
        const played = (versions.get(base) ?? []).map((version) => ({ ...version, ...(totals.get(version.id) ?? { games: 0, stat: null }) })).sort((a, b) => b.games - a.games);
        const wanted = sortedKey(seed.cards);
        const current = seed.exact ? played.find((version) => sortedKey(version.cards) === wanted) : played.find((version) => version.games >= 3);
        const cards = current ? playedOrder(current.cards, this.options.index) : slotOrder(seed.cards, this.options.index);
        names.claim(cards, seed.name ?? undefined);
        decks.push(this.describe(cards, current?.stat ?? null, seed.labels, names));
      }
      return decks;
    };
    const shelf = (key: string, label: string, kind: DeckShelf["kind"], levelsMatter: boolean, pool: SiteDeck[], decks = pool): Shelf => ({
      shelf: { key, label, kind, live: false, games: decks.reduce((sum, deck) => sum + (deck.stat?.games ?? 0), 0), updatedAt: null, count: decks.length, levelsMatter, preview: decks.slice(0, 3) }, decks, pool, source: null,
    });
    const classics = build(this.options.seeds.classics);
    return [
      // The page keeps to decks players know by name; other proven lists still count when matching an account.
      shelf("classics", "Famous decks", "classic", true, classics, classics.filter((deck) => deck.labels.includes("Famous"))),
      shelf("twenty-wins", "20-win decks", "challenge", false, build(this.options.seeds.twentyWins)),
    ].filter((entry) => entry.decks.length > 0);
  }

  private async build(): Promise<boolean> {
    const { gate } = this.options;
    if (!gate.available) return false;
    const today = Math.floor(this.now() / DAY);
    for (const key of this.cells.keys()) if (Number.parseInt(key, 10) < today - 31) this.cells.delete(key);
    const modes = gate.use((ledger) => ledger.all<{ id: number; name: string; bucket: string | null; last_seen: number }>("SELECT * FROM mode"), []);
    const events = gate.use((ledger) => ledger.all<{ title: string | null; mode: number | null; live: number; last_seen: number }>("SELECT title,mode,live,last_seen FROM event ORDER BY last_seen DESC LIMIT 2000"), []);
    for (const mode of modes) this.modeNames.set(mode.id, mode.name);
    for (const event of [...events].reverse()) if (event.mode && event.title) this.eventTitles.set(event.mode, event.title);
    const seen = new Map<string, number>();
    for (const mode of modes) if (mode.bucket) seen.set(mode.bucket, Math.max(seen.get(mode.bucket) ?? 0, mode.last_seen));
    const fixed = await this.fixedLevels();

    const live = new Map<string, Bucket>();
    for (const event of events) {
      const bucket = event.mode === null ? null : modes.find((mode) => mode.id === event.mode)?.bucket;
      if (!event.live || !event.title || !bucket || META.some((meta) => meta.bucket === bucket) || live.has(bucket)) continue;
      live.set(bucket, { key: `event-${event.mode}`, bucket, label: event.title, kind: "event", levelsMatter: !(fixed.get(event.mode!) ?? true) });
    }
    const buckets = [META[0]!, META[1]!, ...live.values(), ...META.slice(2)];
    const windows = new Map<string, Window>(); const popular = new Map<string, { cards: SiteCard[]; players: number; rating: Rating }>();

    const names = this.freshNames();
    const rankings = new Map<string, Rated[]>();
    for (const { bucket } of buckets) {
      const { window, rated } = await this.survey(bucket, today);
      windows.set(bucket, window);
      for (const { cards, rating } of rated) {
        const key = baseKey(cards); const known = popular.get(key);
        if (!known) popular.set(key, { cards, players: rating.players, rating });
        else { known.players += rating.players; if (rating.games > known.rating.games) { known.rating = rating; known.cards = cards; } }
      }
      const ranked = this.ranking(rated, window.total).slice(0, POOL);
      // Anything thinner waits until it has something to say.
      const everyday = bucket === "ranked" || bucket === "ladder";
      if (!ranked.length || (!everyday && rated.filter(({ rating }) => rating.players >= SOME_PLAYERS).length < 6)) continue;
      rankings.set(bucket, ranked);
      // Whatever people play most now gets the plain name, ahead of old lists.
      for (const { cards } of ranked) names.claim(cards);
    }
    const versions = new Map<string, { id: number; cards: SiteCard[] }[]>();
    for (const [index, seed] of [...this.options.seeds.classics, ...this.options.seeds.twentyWins].entries()) {
      const base = baseKey(seed.cards);
      if (!versions.has(base)) versions.set(base, this.versions(seed.cards));
      if (index % 5 === 4) await breathe();
    }
    const counted = new Map([...windows].filter(([bucket]) => rankings.has(bucket)));
    const totals = new Map<number, { games: number; stat: DeckStat | null }>();
    for (const [at, { id }] of [...versions.values()].flat().entries()) { totals.set(id, this.total(id, counted, today)); if (at % 50 === 49) await breathe(); }
    const seeded = this.seedShelves(versions, totals, names);
    const famous = new Set(this.options.seeds.classics.filter((seed) => seed.labels.includes("Famous")).map((seed) => baseKey(seed.cards)));
    const wins = new Set(this.options.seeds.twentyWins.map((seed) => baseKey(seed.cards)));

    const listed = ({ cards, rating }: Rated, total: number) => {
      const base = baseKey(cards);
      return this.describe(cards, statOf(rating, total), [...(famous.has(base) ? ["Famous"] : []), ...(wins.has(base) ? ["20 wins"] : [])], names);
    };

    const shelves: Shelf[] = [];
    for (const entry of buckets) {
      const window = windows.get(entry.bucket)!;
      const pool = rankings.get(entry.bucket)?.map((rated) => listed(rated, window.total));
      if (!pool) continue;
      const decks = pool.slice(0, SHOWN);
      const last = seen.get(entry.bucket);
      shelves.push({ decks, pool, source: { bucket: entry.bucket, days: window.days }, shelf: { key: entry.key, label: entry.label, kind: entry.kind, live: true, games: window.total, updatedAt: last ? new Date(last).toISOString() : null, count: pool.length, days: window.days, levelsMatter: entry.levelsMatter, preview: decks.slice(0, 3) } });
      await breathe();
    }
    const steps: Step[] = [];
    for (const { shelf } of shelves) if (shelf.key === "ranked" || shelf.key === "ladder") {
      const own = (await this.steps(shelf.key, today)).map(({ from, to, label, window, ranked }): Step => {
        const pool = ranked.slice(0, STEP_POOL).map((rated) => listed(rated, window.total)); const decks = pool.slice(0, SHOWN);
        return { parent: shelf.key, from, to, page: { decks, pool, source: null, shelf: { ...shelf, key: `${shelf.key}-${shelf.key === "ladder" ? from * 1000 : from}`, label: `${shelf.label}: ${label}`, parent: shelf.key, games: window.total, count: pool.length, days: window.days, preview: [] } } };
      });
      steps.push(...own);
      if (own.length) shelf.steps = own.map(({ page }) => ({ key: page.shelf.key, label: page.shelf.label.slice(shelf.label.length + 2), games: page.shelf.games, count: page.shelf.count }));
      await breathe();
    }
    const at = shelves.findIndex((entry) => entry.shelf.kind !== "event" && !["ranked", "ladder"].includes(entry.shelf.key));
    shelves.splice(at < 0 ? shelves.length : at, 0, ...seeded);

    const size = gate.use((ledger) => ledger.get<{ players: number | null; battles: number | null }>("SELECT (SELECT max(id) FROM player) players, (SELECT max(id) FROM battle) battles"), undefined);
    const friendly = gate.use((ledger) => openFriendlyModes(ledger), []);
    const latest = Math.max(0, ...modes.map((mode) => mode.last_seen));
    const board: Board = {
      shelves, steps, matchups: this.matchups(today, windows.get("ranked")!.days),
      popular: [...popular.values()].filter(({ players, rating }) => players >= SOME_PLAYERS && rating.winRate >= LOSING).sort((a, b) => b.players - a.players).slice(0, WIDE)
        .map(({ cards, players, rating }) => ({ key: siteDeckKey(cards), players, winRate: solid(rating) ? round(rating.winRate) : null })),
      home: { players: size?.players ?? 0, battles: size?.battles ?? 0, updatedAt: latest ? new Date(latest).toISOString() : null, shelves: shelves.map((entry) => entry.shelf), friendly: friendly.map(({ label, duo, ownDeck, games }): FriendlyMode => ({ label, duo, ownDeck, games })) },
    };
    if (!gate.available) return false;
    this.board = board; this.names = names;
    const saved = JSON.stringify({ at: this.now(), board });
    await breathe();
    await gate.write((ledger) => { ledger.setMeta(SNAPSHOT, saved); ledger.run("DELETE FROM meta WHERE key LIKE 'site:shelves:%' AND key<>?", SNAPSHOT); });
    return true;
  }

  /** Modes where nearly every deck reports the same level are played at a fixed level. */
  private async fixedLevels(): Promise<Map<number, boolean>> {
    const levels = new Map<number, Map<number, number>>();
    const newest = this.options.gate.use((ledger) => ledger.get<{ id: number | null }>("SELECT max(id) id FROM battle")?.id ?? 0, 0);
    for (let chunk = 0; chunk < 10 && newest - chunk * 2000 > 0; chunk += 1) {
      const rows = this.options.gate.use((ledger) => ledger.all<{ mode: number; level: number; n: number }>(
        "SELECT b.mode, round(s.level) level, count(*) n FROM battle b JOIN seat s ON s.battle=b.id WHERE b.id>? AND b.id<=? AND s.level IS NOT NULL GROUP BY 1,2", newest - (chunk + 1) * 2000, newest - chunk * 2000), []);
      for (const row of rows) { const mode = levels.get(row.mode) ?? new Map<number, number>(); mode.set(row.level, (mode.get(row.level) ?? 0) + row.n); levels.set(row.mode, mode); }
      await breathe();
    }
    return new Map([...levels].map(([mode, counts]) => { const all = [...counts.values()]; return [mode, Math.max(...all) / all.reduce((sum, value) => sum + value, 0) > 0.95]; }));
  }

  private matchups(today: number, days: number): Record<string, DeckMatchup[]> {
    const rows = this.options.gate.use((ledger) => ledger.all<{ a: number; b: number; n: number; w: number }>(
      "SELECT a,b,sum(n) n,sum(w) w FROM matchup_day WHERE day>=? AND day<=? AND bucket='ranked' GROUP BY a,b", today - days + 1, today), []);
    const out: Record<string, DeckMatchup[]> = {};
    for (const { a, b, n, w } of rows) {
      if (a === b || n < 100 || !ARCHETYPES[a] || !ARCHETYPES[b] || ARCHETYPES[b] === "Other") continue;
      (out[ARCHETYPES[a]] ??= []).push({ archetype: ARCHETYPES[b], games: n, winRate: round(w / n) });
    }
    return out;
  }

  // One deck -----------------------------------------------------------------------------------------------------

  async deck(cards: SiteCard[]): Promise<DeckPage> {
    await this.settled();
    const today = Math.floor(this.now() / DAY);
    const versions = this.versions(cards);
    const wanted = sortedKey(cards);
    const own = versions.find((version) => sortedKey(version.cards) === wanted);
    const sources = this.board.shelves.flatMap((entry) => entry.source ? [{ ...entry.source, shelf: entry.shelf }] : []);
    // The same days as the shelf, so a deck's own page agrees with the list it was opened from.
    const read = (deck: number) => sources.map(({ bucket, days, shelf }) => ({ shelf, rating: this.rate(deck, bucket, today, days) }))
      .filter((entry) => entry.rating.games > 0).sort((x, y) => y.rating.games - x.rating.games);
    const byShelf = (own ? read(own.id) : []).flatMap(({ shelf, rating }) => {
      const stat = statOf(rating, shelf.games);
      return stat ? [{ key: shelf.key, label: shelf.label, stat }] : [];
    });
    const known = this.board.shelves.flatMap((entry) => entry.pool).find((deck) => sortedKey(deck.cards) === wanted);
    const stat = byShelf[0]?.stat ?? known?.stat ?? null;
    const labels = [...new Set(this.board.shelves.flatMap((entry) => entry.pool.filter((deck) => baseKey(deck.cards) === baseKey(cards)).flatMap((deck) => deck.labels)))];
    const variants = versions.filter((version) => version !== own).map((version) => {
      const top = read(version.id)[0];
      return { games: top?.rating.games ?? 0, deck: this.describe(version.cards, top ? statOf(top.rating, top.shelf.games) : null, labels) };
    }).filter((entry) => entry.games > 0).sort((a, b) => b.games - a.games).slice(0, 6).map((entry) => entry.deck);
    const matchups = [...this.board.matchups[archetypeOf(cards)] ?? []].map((entry) => ({ ...entry, score: strength(entry.games, entry.winRate, 200) })).sort((a, b) => b.score - a.score);
    const plain = ({ archetype, games, winRate: rate }: DeckMatchup): DeckMatchup => ({ archetype, games, winRate: rate });
    return {
      deck: this.describe(cards, stat, labels), byShelf, variants,
      best: matchups.filter((entry) => entry.winRate > 0.5).slice(0, 5).map(plain), worst: matchups.filter((entry) => entry.winRate < 0.5).reverse().slice(0, 5).map(plain),
    };
  }
}
