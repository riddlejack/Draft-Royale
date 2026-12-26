import {
  fitDeck, parseDeckKey, pickDuel, rankFit, siteCardToken, steadyRate, targetLevel,
  type ArenaCard, type BattlePageResult, type DeckFixes, type DeckPage, type DeckShelf, type FitDeck, type OwnedCard, type PlayerDecks, type PlayerDuel, type PlayerPage, type Rival, type SearchHit, type ShelfPage, type SiteCard, type SiteDeck, type SiteHome, type VersusPage,
} from "@draft-royale/shared";
import { Archive, ClashApi, normalizeTag, plainName, WEB_BUSY, TIER, WIN_CONDITION_IDS, type ApiBattle, type Ledger } from "@draft-royale/ledger";
import { lastDuel, againstArchetypes, archiveSpan, broughtCards, byMode, cardRecords, fromLog, live, overall, page, playedDecks, playerHistory, rivals, sharedHistory, since, streak, toRow, views, type View } from "./history.js";
import { DeckFixer } from "./fixes.js";
import { LedgerGate } from "./ledger-gate.js";
import { baseKey, type CardInfo } from "./names.js";
import { ProfileStore } from "./profiles.js";
import { ownedCards, playerCard, FRESH_MS, Players, SiteError, trophiesOf, type ApiProfile, type Seen } from "./players.js";
import { adapt, distinct, ENOUGH, pickBest, plainForms, playable, varied } from "./recommend.js";
import { cardIndex, loadSeeds, type Seeds } from "./seeds.js";
import { LOSING, Shelves } from "./shelves.js";

export { SiteError } from "./players.js";
export interface SiteServiceOptions {
  catalog: readonly ArenaCard[];
  /** Repository root, for the deck lists in data/catalog. */
  root?: string; seeds?: Seeds;
  ledger: string | Ledger | null;
  /** Older battles in one read-only file; DRAFT_ROYALE_ARCHIVE_PATH when not given. The site works without it. */
  archive?: string | null;
  apiToken?: string | null; apiBaseUrl?: string; fetcher?: typeof fetch; api?: Pick<ClashApi, "get">;
  /** File that keeps the last good profile of every player looked up. Without it they are forgotten on restart. */
  profiles?: string | null;
  /** Requests a second to the game for visitors; DRAFT_ROYALE_LOOKUP_RATE when not given. */
  lookupRate?: number;
  /** Players whose page and search result are taken down, by tag. */
  hiddenTags?: readonly string[];
  now?: () => number;
  /** Zero turns the background refresh off. */
  refreshMs?: number;
}
export type SiteService = ReturnType<typeof createSiteService>;

/** Shelves mixed together when nothing in particular is asked for. */
const EVERYDAY = ["classics", "ranked", "ladder"];
/** Four decks without a repeat need a wide choice. */
const WIDE = [...EVERYDAY, "war", "challenge", "2v2", "tournament", "twenty-wins"];
const CURATED = ["classics", "twenty-wins"];
const HISTORIES = 40;
/** Players on record without their cards wait this long for a complete page before they get what there is. */
const GRACE_MS = 700;
/** A page with no battles yet waits this long for them, then shows the rest. */
const LOG_GRACE_MS = 1200;
/** The longest a page that is already on screen waits for its newer version. */
const SETTLE_MS = 6000;
const NO_LOG: ApiBattle[] = [];
const within = <T, F>(work: Promise<T>, ms: number, late: F): Promise<T | F> => { let timer: NodeJS.Timeout; return Promise.race([work, new Promise<F>((resolve) => { timer = setTimeout(() => resolve(late), ms); })]).finally(() => clearTimeout(timer)); };
/** Shorter ones are nearly always a tag still being typed, and every guess would cost a request to the game. */
const WHOLE_TAG = 7;

export function createSiteService(options: SiteServiceOptions) {
  const now = options.now ?? Date.now;
  /** Players who asked for their page to be taken down. They are answered for as if they did not exist. */
  const hidden = new Set((options.hiddenTags ?? []).flatMap((value) => normalizeTag(value) ?? []));
  const tagOf = (value: string) => {
    const tag = normalizeTag(value);
    if (!tag) throw new SiteError(400, "BAD_TAG", "That is not a player tag.");
    if (hidden.has(tag)) throw new SiteError(404, "NOT_FOUND", "Player not found.");
    return tag;
  };
  const index: Map<number, CardInfo> = cardIndex(options.catalog);
  const seeds = options.seeds ?? (options.root ? loadSeeds(options.root, index) : { classics: [], twentyWins: [] });
  const champions = new Set([...index.values()].filter((card) => card.champion).map((card) => card.id));
  const gate = new LedgerGate(options.ledger, now);
  const archive = new Archive(options.archive === undefined ? process.env.DRAFT_ROYALE_ARCHIVE_PATH || null : options.archive, now);
  const shelves = new Shelves({ gate, index, seeds, now });
  const fixer = new DeckFixer({ shelves, gate, index, now });
  const lookupRate = options.lookupRate ?? (Number(process.env.DRAFT_ROYALE_LOOKUP_RATE) || 10);
  let notedAt = 0;
  /** Tells the crawler, which uses the same key, that visitors are waiting. */
  const onBusy = (until: number) => {
    if (Date.now() - notedAt < 1000) return;
    notedAt = Date.now();
    void gate.write((ledger) => ledger.setMeta(WEB_BUSY, String(until)));
  };
  const api = options.api ?? (options.apiToken ? new ClashApi({ token: options.apiToken, baseUrl: options.apiBaseUrl, perSecond: lookupRate, maxQueue: 400, timeoutMs: 5000, fetcher: options.fetcher, onBusy }) : null);
  const store = new ProfileStore(options.profiles ?? null);
  const { profiles, logs } = new Players({
    api, now, store,
    onProfile: (tag, profile) => void gate.write((ledger) => { ledger.nameClan(profile.clan?.tag, profile.clan?.name); ledger.see(tag, { name: profile.name, clan: profile.clan?.tag, trophies: trophiesOf(profile), tier: TIER.visited }); }),
    onLog: (tag, log) => {
      histories.delete(tag);
      void gate.write((ledger) => { const result = ledger.ingest(log); ledger.see(tag, { tier: TIER.known }); ledger.polled(tag, result, now()); });
    },
  });
  const refreshMs = options.refreshMs ?? 10 * 60_000;
  const timer = refreshMs > 0 ? setInterval(() => void shelves.refresh(), refreshMs) : null;
  timer?.unref();
  if (refreshMs > 0) void shelves.refresh();

  // The same player is read several times in a row as someone moves between tabs.
  const histories = new Map<string, { log: ApiBattle[]; at: number; list: Promise<View[]> }>();
  function history(tag: string, log: ApiBattle[]): Promise<View[]> {
    const known = histories.get(tag);
    if (known && known.log === log && now() - known.at < 120_000) return known.list;
    const list = playerHistory(gate, tag, fromLog(log, shelves), shelves, archive).then((battles) => views(battles, tag));
    histories.delete(tag); histories.set(tag, { log, at: now(), list });
    list.catch(() => histories.delete(tag));
    while (histories.size > HISTORIES) histories.delete(histories.keys().next().value!);
    return list;
  }
  /** Cards released after the catalog was written still get a name and a cost. */
  function learn(profile: ApiProfile) {
    for (const card of profile.cards ?? []) {
      if (!index.has(card.id) && card.name) index.set(card.id, { id: card.id, key: card.name.toLowerCase().replace(/[^a-z]+/g, "-"), name: card.name, elixir: card.elixirCost ?? null, champion: false, evolution: false, hero: false });
    }
  }
  /** Ranked ratings were once stored as trophies; real counts this low are not worth showing next to a name. */
  const realTrophies = (trophies: number | null) => trophies !== null && trophies >= 4200 ? trophies : null;
  interface OnRecord { name: string; clan: string | null; trophies: number | null; at: number }
  /** What the ledger or the archive says about a player, who then has a page even when the game cannot be asked. */
  function onRecord(tag: string): OnRecord | null {
    const row = gate.use((ledger) => ledger.get<{ name: string | null; clan: string | null; trophies: number | null; polled_at: number | null }>("SELECT p.name,c.name clan,p.trophies,p.polled_at FROM player p LEFT JOIN clan_name c ON c.tag=p.clan WHERE p.tag=? AND p.tier<9", tag), undefined);
    if (row?.name) return { name: plainName(row.name), clan: row.clan && plainName(row.clan), trophies: realTrophies(row.trophies), at: row.polled_at ?? 0 };
    return archive.history(tag).length ? { name: tag, clan: null, trophies: null, at: 0 } : null;
  }
  const learned = new Map<string, number>();
  /** A profile at once when there is one, however old. `bare` allows one without cards, made from the ledger. */
  async function profileOf(tag: string, bare = false): Promise<Seen<ApiProfile>> {
    const known = profiles.held(tag) ? null : onRecord(tag);
    // People on record go first, so that a flood of made-up tags holds up nobody else.
    const seen = known && bare
      ? await within(profiles.get(tag, 0), GRACE_MS, null).catch((error: unknown) => { if (error instanceof SiteError && error.status === 503) return null; throw error; })
      : await profiles.get(tag, known ? 0 : 1);
    if (!seen) return { value: { tag, name: known!.name, trophies: known!.trophies ?? 0, ...(known!.clan && { clan: { name: known!.clan } }) }, at: known!.at, stale: true };
    if (learned.get(tag) !== seen.at) { if (learned.size > 5000) learned.clear(); learned.set(tag, seen.at); learn(seen.value); }
    return seen;
  }
  /** The log on record. The ledger already holds every battle of a player it polled a moment ago. */
  const logOf = (tag: string): Seen<ApiBattle[]> => {
    const held = logs.held(tag);
    if (held && !held.stale) return held;
    const polled = gate.use((ledger) => ledger.player(tag)?.polled_at ?? 0, 0);
    return { value: held?.value ?? NO_LOG, at: held?.at ?? polled, stale: !logs.fresh(tag) && now() - polled >= FRESH_MS };
  };
  /** Battles on record at once, while a newer log is fetched. Only a player this site has never seen play waits a moment for it. */
  async function battlesOf(tag: string): Promise<{ list: View[]; stale: boolean }> {
    const seen = logOf(tag); const list = await history(tag, seen.value);
    if (!seen.stale) return { list, stale: false };
    if (live(list).length) { void logs.refresh(tag); return { list, stale: true }; }
    await within(logs.refresh(tag, { priority: 2, withinMs: SETTLE_MS }), list.length ? GRACE_MS : LOG_GRACE_MS, null);
    const newer = logOf(tag);
    return { list: await history(tag, newer.value), stale: newer.stale };
  }
  const flag = (...parts: { stale: boolean }[]) => parts.some((part) => part.stale) ? { stale: true as const } : {};

  function deckOf(key: string): SiteCard[] {
    const cards = parseDeckKey(key);
    if (!cards) throw new SiteError(400, "BAD_DECK", "That is not a deck.");
    if (cards.some((card) => !index.has(card.id))) throw new SiteError(404, "NOT_FOUND", "Deck not found.");
    return cards;
  }
  const keyCards = (cards: readonly SiteCard[]) => new Set(cards.map((card) => card.id).filter((id) => WIN_CONDITION_IDS.has(id)));
  const describe = (decks: SiteCard[][]): SiteDeck[] => shelves.describeAll(decks);
  function pool(shelf: string, mixed = EVERYDAY): { decks: SiteDeck[]; levelsMatter: boolean } {
    if (shelf !== "all") {
      const found = shelves.find(shelf);
      if (!found) throw new SiteError(404, "NOT_FOUND", "Shelf not found.");
      return { decks: shelf === "classics" ? found.decks : found.pool, levelsMatter: found.shelf.levelsMatter };
    }
    const seen = new Map<string, SiteDeck>();
    for (const key of mixed) for (const deck of shelves.find(key)?.pool ?? []) {
      // Without a win rate, only decks from curated lists are known to be any good.
      if (!deck.stat && !CURATED.includes(key)) continue;
      const base = baseKey(deck.cards); const known = seen.get(base);
      if (!known || (deck.stat?.games ?? 0) > (known.stat?.games ?? 0)) seen.set(base, known ? { ...deck, name: known.name, labels: [...new Set([...known.labels, ...deck.labels])] } : deck);
    }
    return { decks: [...seen.values()].filter((deck) => !deck.stat || deck.stat.winRate >= LOSING), levelsMatter: true };
  }
  let mixed: { of: ReturnType<typeof shelves.all>; first: ShelfPage; all: ShelfPage } | null = null;
  /** Every mode with a deck of your own in one list, each deck with its numbers from where it is played most. */
  function everyShelf(all: boolean): ShelfPage {
    const of = shelves.all();
    if (mixed?.of !== of) {
      const decks = [...pool("all", WIDE).decks].sort((a, b) => steadyRate(b) - steadyRate(a)).slice(0, 400);
      const shelf: DeckShelf = { key: "all", label: "All modes", kind: "meta", live: true, games: 0, updatedAt: shelves.find("ranked")?.shelf.updatedAt ?? null, count: decks.length, levelsMatter: true, preview: decks.slice(0, 3) };
      mixed = { of, first: { shelf, decks: decks.slice(0, 80) }, all: { shelf, decks } };
    }
    return all ? mixed.all : mixed.first;
  }
  const fitAll = (decks: readonly SiteDeck[], owned: ReadonlyMap<number, OwnedCard>, target: number, levelsMatter = true) =>
    decks.map((deck) => fitDeck(deck, owned, { target, levelsMatter, keyCards: keyCards(deck.cards) })).sort(rankFit);
  async function collection(tag: string, wanted?: number) {
    const [{ value: profile, stale }] = await Promise.all([profileOf(tag), shelves.settled()]);
    const cards = ownedCards(profile.cards ?? []);
    const target = wanted && Number.isFinite(wanted) ? Math.max(1, Math.min(16, Math.round(wanted))) : targetLevel(cards);
    return { cards, owned: new Map(cards.map((card) => [card.id, card])), target, trophies: trophiesOf(profile), stale };
  }
  type Account = Pick<Awaited<ReturnType<typeof collection>>, "owned" | "target" | "trophies">;
  /**
   * Decks for one account, best first. When few of the proven ones can be played, usually because the account is young, decks it
   * has every card for join in: its own winners, what players near its trophies win with, anything popular, then known decks with a few cards swapped.
   */
  async function suggest(tag: string, account: Account, mixed = EVERYDAY, played?: readonly View[]): Promise<FitDeck[]> {
    const { owned, target, trophies } = account;
    const proven = fitAll(pool("all", mixed).decks, owned, target);
    if (proven.filter(playable).length >= ENOUGH) return proven;
    const list = played ?? (await battlesOf(tag)).list;
    const mine = playedDecks(list, describe, 30).filter(({ tally }) => tally.games >= 5 && tally.wins > tally.losses).map(({ deck }) => deck.cards);
    const known = [...pool("all", CURATED).decks, ...pool("all", WIDE).decks].map((deck) => deck.cards);
    const whole = distinct([...mine, ...shelves.near(trophies).map((deck) => deck.cards), ...known, ...shelves.popular().map((deck) => deck.cards)]
      .filter((cards) => cards.every((card) => owned.has(card.id))).map((cards) => ({ cards: plainForms(cards, owned, index) })));
    const rated = new Map(proven.map((deck) => [deck.key, deck]));
    const fit = (decks: { cards: SiteCard[] }[]) => fitAll(describe(decks.map((deck) => deck.cards)).filter((deck) => !rated.has(deck.key)), owned, target);
    const extra = varied(fit(whole.slice(0, 200)), 24);
    // Few swaps first; a very small collection needs more.
    for (const most of [3, 5]) {
      const now = [...proven, ...extra].filter(playable);
      if (now.length >= ENOUGH) break;
      const seen = new Set(now.map((deck) => baseKey(deck.cards)));
      const adapted = known.flatMap((cards) => { const deck = adapt(cards, owned, index, target - 2, undefined, most); return deck && !seen.has(baseKey(deck)) ? [{ cards: deck }] : []; });
      extra.push(...varied(fit(distinct(adapted)), 12));
    }
    // A version that can be played today replaces the same cards with something still locked.
    return distinct([...proven, ...extra].sort(rankFit)).sort(rankFit);
  }
  /** Fills a short duel set from the cards that are left. */
  function complete(picked: FitDeck[], { owned, target }: Account): FitDeck[] {
    const out = [...picked]; const known = pool("all", CURATED).decks;
    while (out.length < 4) {
      const taken = new Set(out.flatMap((deck) => deck.cards.map((card) => card.id)));
      const options = [3, 5].map((most) => distinct(known.flatMap(({ cards }) => { const deck = adapt(cards, owned, index, target - 3, taken, most); return deck ? [{ cards: deck }] : []; }))).find((found) => found.length) ?? [];
      const next = fitAll(describe(options.map((option) => option.cards)), owned, target)[0];
      if (!next) break;
      out.push(next);
    }
    return out;
  }
  /** Which single step, a card raised or a form unlocked, turns the most winning decks into ones to play right away. */
  function bestUpgrades(decks: readonly FitDeck[], owned: ReadonlyMap<number, OwnedCard>, target: number, levelsMatter: boolean): PlayerDecks["upgrades"] {
    const found = new Map<string, PlayerDecks["upgrades"][number]>();
    for (const deck of decks) {
      if (deck.status === "ready" || deck.missing.length || deck.lockedForms.length > 1 || !deck.stat || deck.stat.winRate < 0.5) continue;
      const steps = deck.lockedForms.length ? deck.lockedForms.map((card) => ({ card, from: owned.get(card.id)!.level, to: owned.get(card.id)!.level })) : deck.upgrades.map(({ card, from }) => ({ card: { id: card.id, form: "base" as const }, from, to: target }));
      for (const step of steps) {
        const { id, form } = step.card; const have = owned.get(id)!;
        const after = new Map(owned).set(id, { ...have, level: step.to, evolution: have.evolution || form === "evolution", hero: have.hero || form === "hero" });
        if (fitDeck(deck, after, { target, levelsMatter, keyCards: keyCards(deck.cards) }).status !== "ready") continue;
        const entry = found.get(siteCardToken(step.card));
        if (entry) entry.decks += 1; else found.set(siteCardToken(step.card), { ...step, decks: 1 });
      }
    }
    return [...found.values()].sort((a, b) => b.decks - a.decks || a.from - b.from).slice(0, 10);
  }

  return {
    home: (): Promise<SiteHome> => shelves.home(),
    async shelf(key: string, all = false): Promise<ShelfPage> {
      if (key === "all") { await shelves.settled(); return everyShelf(all); }
      const found = await shelves.shelf(key, all);
      if (!found) throw new SiteError(404, "NOT_FOUND", "Shelf not found.");
      return found;
    },
    deck: async (key: string): Promise<DeckPage> => shelves.deck(deckOf(key)),
    /** What would make a deck better, from cards this player has when a tag is given. */
    async fixes(key: string, input?: string): Promise<DeckFixes> {
      const cards = deckOf(key);
      // Without the game's API the answer is still useful, only not fitted to the account.
      const account = input ? await collection(tagOf(input)).then((found) => found.cards.length ? found : null).catch((error: unknown) => { if (error instanceof SiteError && error.status !== 400) return null; throw error; }) : null;
      return { ...await fixer.fix(cards, account), ...(account && flag(account)) };
    },

    async search(query: string): Promise<SearchHit[]> {
      const text = plainName(query.trim()).slice(0, 32);
      const tag = normalizeTag(text);
      if (text.length < 2) return [];
      interface Row { tag: string; name: string | null; clan: string | null; trophies: number | null }
      const select = "SELECT p.tag,p.name,c.name clan,p.trophies FROM player p LEFT JOIN clan_name c ON c.tag=p.clan WHERE";
      const rows = gate.use((ledger) => [
        ...(tag ? ledger.all<Row>(`${select} p.tag=? AND p.tier<9`, tag) : []),
        ...(text.startsWith("#") ? [] : [
          ...ledger.all<Row>(`${select} p.name=? COLLATE NOCASE AND p.tier<9 ORDER BY p.trophies DESC LIMIT 12`, text),
          ...ledger.all<Row>(`${select} p.name>? COLLATE NOCASE AND p.name<? COLLATE NOCASE AND p.tier<9 ORDER BY p.name COLLATE NOCASE LIMIT 200`, text, `${text}\u{10ffff}`).sort((a, b) => (b.trophies ?? 0) - (a.trophies ?? 0)),
        ]),
      ], [] as Row[]);
      const hits = new Map<string, SearchHit>();
      for (const row of rows) if (row.name && !hits.has(row.tag) && !hidden.has(row.tag)) hits.set(row.tag, { tag: row.tag, name: plainName(row.name) || row.tag, clan: row.clan, trophies: realTrophies(row.trophies) });
      if (tag && tag.length > WHOLE_TAG && !hits.has(tag) && !hidden.has(tag) && (text.startsWith("#") || !hits.size)) {
        // Not being able to look is different from nobody being there.
        const found = await profileOf(tag, true).catch((error: unknown) => { if (error instanceof SiteError && (error.status === 404 || hits.size)) return null; throw error; });
        if (found) return [{ tag, name: found.value.name, clan: found.value.clan?.name ?? null, trophies: trophiesOf(found.value) || null }, ...hits.values()].slice(0, 12);
      }
      return [...hits.values()].slice(0, 12);
    },

    async player(input: string): Promise<PlayerPage> {
      const tag = tagOf(input);
      const [who, played] = await Promise.all([profileOf(tag, true), battlesOf(tag), shelves.settled()]); const { list } = played;
      const player = playerCard(tag, who.value, who.at || list[0]?.battle.t || 0, champions);
      const owned = new Map(player.cards.map((card) => [card.id, card]));
      const bestDecks = !player.cards.length ? [] : pickBest(await suggest(tag, { owned, target: targetLevel(player.cards), trophies: player.trophies }, EVERYDAY, list));
      const { nemeses, victims } = cardRecords(list);
      return {
        ...flag(who, played), player, since: since(list), archive: archiveSpan(list), overall: overall(list), byMode: byMode(list), recent: live(list).slice(0, 25).map(toRow), rivals: rivals(list).slice(0, 12),
        nemeses, victims, archetypes: againstArchetypes(list).slice(0, 12), decks: playedDecks(list, describe), bestDecks,
      };
    },
    async playerDecks(input: string, { shelf = "all", target: wanted }: { shelf?: string; target?: number } = {}): Promise<PlayerDecks> {
      const tag = tagOf(input); const account = await collection(tag, wanted); const { owned, target } = account;
      const levelsMatter = shelf === "all" || pool(shelf).levelsMatter;
      const fits = shelf === "all" ? await suggest(tag, account) : fitAll(pool(shelf).decks, owned, target, levelsMatter);
      // Counted on the proven decks as they are played: the list itself may show versions without what is still locked.
      const proven = shelf === "all" ? fitAll(pool(shelf).decks, owned, target) : fits;
      return { ...flag(account), target, shelf, decks: fits.slice(0, 120), upgrades: bestUpgrades(proven, owned, target, levelsMatter) };
    },
    async duel(input: string, { target: wanted }: { target?: number } = {}): Promise<PlayerDuel> {
      const tag = tagOf(input); const account = await collection(tag, wanted); const { target } = account;
      const found = await suggest(tag, account, WIDE); const total = (decks: FitDeck[]) => decks.reduce((sum, deck) => sum + deck.fit, 0);
      // Four decks from the ones that can be played now, or from everything when that makes a stronger set.
      const decks = [found.filter(playable), found].map((from) => complete(pickDuel(from), account)).sort((a, b) => b.length - a.length || total(b) - total(a))[0]!.sort(rankFit);
      const recent = await battlesOf(tag);
      return { ...flag(account, recent), played: lastDuel(recent.list), target, decks, fit: decks.length ? Math.round(decks.reduce((sum, deck) => sum + deck.fit, 0) / decks.length) : 0 };
    },
    async battles(input: string, { before, mode, vs }: { before?: string | null; mode?: string | null; vs?: string | null } = {}): Promise<BattlePageResult> {
      const tag = tagOf(input);
      const time = before ? (/^\d+$/.test(before) ? Number(before) : Date.parse(before)) : null;
      if (time !== null && !Number.isFinite(time)) throw new SiteError(400, "BAD_CURSOR", "That page does not exist.");
      const [, played] = await Promise.all([profileOf(tag, true), battlesOf(tag)]);
      return { ...flag(played), ...page(played.list, { before: time, mode, vs: vs ? tagOf(vs) : null }) };
    },
    async rivals(input: string): Promise<{ rivals: Rival[]; stale?: true }> {
      const tag = tagOf(input);
      const [, played] = await Promise.all([profileOf(tag, true), battlesOf(tag)]);
      return { ...flag(played), rivals: rivals(played.list).slice(0, 100) };
    },

    async versus(first: string, second: string): Promise<VersusPage> {
      const [a, b] = [tagOf(first), tagOf(second)];
      if (a === b) throw new SiteError(400, "SAME_PLAYER", "Pick two different players.");
      const read = async (tag: string) => {
        if (!onRecord(tag) && !logs.held(tag)) return logs.get(tag);
        const seen = logOf(tag); if (seen.stale) void logs.refresh(tag);
        return seen;
      };
      const together = () => sharedHistory(gate, a, b, fromLog([...one.value, ...two.value], shelves), shelves, archive);
      let [one, two] = await Promise.all([read(a), read(b), shelves.settled()]);
      let all = await together();
      if (!all.length && (one.stale || two.stale)) {
        await within(Promise.all([logs.refresh(a), logs.refresh(b)]), LOG_GRACE_MS, null);
        [one, two] = [logOf(a), logOf(b)]; all = await together();
      }
      const identity = async (tag: string, log: ApiBattle[]) => {
        const seat = log[0]?.team?.find((entry) => normalizeTag(entry.tag ?? "") === tag);
        if (seat?.name) return { tag, name: seat.name, clan: seat.clan?.name ?? null };
        const row = onRecord(tag);
        if (row && row.name !== tag) return { tag, name: row.name, clan: row.clan };
        const { value: profile } = await profileOf(tag, true);
        return { tag, name: profile.name, clan: profile.clan?.name ?? null };
      };
      const [playerA, playerB] = await Promise.all([identity(a, one.value), identity(b, two.value)]);
      const against = (tag: string, other: string) => views(all, tag).filter((view) => view.opponents.some((seat) => seat.tag === other));
      const fromA = against(a, b); const fromB = against(b, a); const scored = live(fromA); const counted = scored.filter((view) => !view.battle.duel);
      return {
        ...flag(one, two), a: playerA, b: playerB, tally: overall(fromA), streak: streak(scored.map((view) => view.result)), since: since(fromA), archive: archiveSpan(fromA),
        crowns: [counted.reduce((sum, view) => sum + (view.me.crowns ?? 0), 0), counted.reduce((sum, view) => sum + (view.opponents[0]!.crowns ?? 0), 0)], byMode: byMode(fromA),
        aDecks: playedDecks(fromA, describe, 5), bDecks: playedDecks(fromB, describe, 5), aCards: broughtCards(fromA), bCards: broughtCards(fromB), battles: fromA.slice(0, 50).map(toRow),
        together: overall(views(all, a).filter((view) => view.mates.some((seat) => seat.tag === b))),
      };
    },

    /** The tag a search may have to ask the game about. */
    searchesFor(query: string) { const tag = normalizeTag(query); return tag && tag.length > WHOLE_TAG && !profiles.fresh(tag) ? tag : null; },
    /** True when answering needs no new request to the game's API. */
    isFresh: (tag: string) => profiles.fresh(tag) || profiles.asking(tag),
    isLogFresh: (tag: string) => logs.fresh(tag) || logs.asking(tag),
    /** True when there is something to show without asking the game. */
    isKnown: (tag: string) => profiles.held(tag) !== null || onRecord(tag) !== null,
    /** Waits until what was asked for in the background is there, or for as long as someone would. */
    async settle(tags: readonly string[], logsOnly = false): Promise<void> {
      await within(Promise.all(tags.flatMap((tag) => [...(logsOnly ? [] : [profiles.refresh(tag, { priority: 2, withinMs: SETTLE_MS })]), ...(logOf(tag).stale ? [logs.refresh(tag, { priority: 2, withinMs: SETTLE_MS })] : [])])), SETTLE_MS, null);
    },
    /** Takes in cards the game has released since the server started. */
    updateCatalog(cards: readonly ArenaCard[]) {
      for (const [id, card] of cardIndex(cards)) { index.set(id, card); if (card.champion) champions.add(id); }
    },
    refresh: () => shelves.refresh(),
    close() { if (timer) clearInterval(timer); gate.close(); archive.close(); store.close(); },
  };
}
