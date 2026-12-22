import type { OwnedCard, PlayerCard, SiteCard } from "@draft-royale/shared";
import { ClashApiError, gameLevel, plainName, tagPath, type ApiBattle, type ApiCard, type ApiSeat, type AskOptions, type ClashApi } from "@draft-royale/ledger";
import type { ProfileStore } from "./profiles.js";

export class SiteError extends Error { constructor(readonly status: number, readonly code: string, message: string) { super(message); } }
const notFound = () => new SiteError(404, "NOT_FOUND", "Player not found.");
const unavailable = () => new SiteError(503, "OFFLINE", "Clash Royale is not answering right now. Try again in a moment.");
const crowded = () => new SiteError(503, "BUSY", "Many players looking right now. Try again in a moment.");
const siteError = (error: unknown) => error instanceof ClashApiError ? error.status === 404 ? notFound() : error.busy ? crowded() : unavailable() : error;

export interface ApiProfile {
  tag: string; name: string; kingTowerLevel?: number; expLevel?: number; trophies?: number; bestTrophies?: number; wins?: number; losses?: number; battleCount?: number; threeCrownWins?: number;
  clan?: { tag?: string; name?: string }; cards?: ApiCard[]; currentDeck?: ApiCard[];
  currentPathOfLegendSeasonResult?: { leagueNumber?: number; trophies?: number; rank?: number | null } | null;
  progress?: Record<string, { trophies?: number; bestTrophies?: number } | null>;
  /** This season's road past the end of Trophy Road, once a player is on it. */
  seasonal?: { trophies: number; best: number };
}

export const FRESH_MS = 90_000;
const MISSING_MS = 5 * 60_000;
/** After a failed refresh the copy on record is served this long before the game is asked again. */
const COOL_MS = 8000;
/** The longest anyone waits for a player this site knows nothing about. */
const PATIENCE_MS = 5000;
/** Refreshing something already on screen can wait for quieter moments. */
const REFRESH: AskOptions = { priority: 2, withinMs: 20_000 };
const PROFILES = 1000;
const LOGS = 300;

/** `stale` marks an old copy that a newer one has been asked for. */
export interface Seen<T> { value: T; at: number; stale: boolean }
interface Entry<T> { at: number; value: T | null }
interface Source<T> { load: (key: string, options: AskOptions) => Promise<T>; recall?: (key: string) => { value: T; at: number } | null; forget?: (key: string) => void }

/** Remembers recent answers, shares requests already on their way and forgets the least recently used. */
class Remembered<T> {
  private readonly entries = new Map<string, Entry<T>>();
  private readonly pending = new Map<string, Promise<T>>();
  private readonly cooling = new Map<string, number>();
  constructor(private readonly size: number, private readonly now: () => number, private readonly source: Source<T>) {}
  private find(key: string): Entry<T> | null {
    let entry: Entry<T> | null | undefined = this.entries.get(key);
    if (entry) { this.entries.delete(key); this.entries.set(key, entry); return entry; }
    entry = this.source.recall?.(key);
    if (entry) this.put(key, entry);
    return entry ?? null;
  }
  private isFresh(entry: Entry<T>) { return this.now() - entry.at < (entry.value === null ? MISSING_MS : FRESH_MS); }
  fresh(key: string) { const entry = this.find(key); return Boolean(entry && this.isFresh(entry)); }
  asking(key: string) { return this.pending.has(key); }
  /** The copy on record, however old. Null when there is none, or when the player was gone a moment ago. */
  held(key: string): Seen<T> | null { const entry = this.find(key); return entry && entry.value !== null ? { value: entry.value, at: entry.at, stale: !this.isFresh(entry) } : null; }
  /** Asks for a newer copy unless there is one, it is on its way, or asking failed a moment ago. Never rejects. */
  async refresh(key: string, options: AskOptions = REFRESH): Promise<void> {
    if (!this.pending.has(key) && (this.fresh(key) || (this.cooling.get(key) ?? 0) > this.now())) return;
    await this.ask(key, options).catch((error: unknown) => {
      if (this.cooling.size > 2000) this.cooling.clear();
      if (error instanceof SiteError) this.cooling.set(key, this.now() + COOL_MS); else console.error("Player lookup:", error);
    });
  }
  /** What is on record at once, with a refresh under way when it is old. Only a player without a copy is waited for. */
  async get(key: string, priority: 0 | 1 = 1): Promise<Seen<T>> {
    const entry = this.find(key);
    if (entry?.value === null && this.isFresh(entry)) throw notFound();
    const held = this.held(key);
    if (held) { if (held.stale) void this.refresh(key); return held; }
    const value = await this.ask(key, { priority, withinMs: PATIENCE_MS });
    return { value, at: this.now(), stale: false };
  }
  private ask(key: string, options: AskOptions): Promise<T> {
    let request = this.pending.get(key);
    if (!request) {
      request = this.source.load(key, options).then((value) => { this.cooling.delete(key); this.put(key, { value, at: this.now() }); return value; }, (error: unknown) => {
        const reason = siteError(error);
        if (reason instanceof SiteError && reason.status === 404) { this.put(key, { value: null, at: this.now() }); this.source.forget?.(key); }
        throw reason;
      }).finally(() => this.pending.delete(key));
      this.pending.set(key, request);
    }
    return request;
  }
  private put(key: string, entry: Entry<T>) {
    this.entries.delete(key); this.entries.set(key, entry);
    while (this.entries.size > this.size) this.entries.delete(this.entries.keys().next().value!);
  }
}

export interface PlayersOptions {
  api: Pick<ClashApi, "get"> | null; now: () => number; store: ProfileStore;
  onProfile: (tag: string, profile: ApiProfile) => void; onLog: (tag: string, log: ApiBattle[]) => void;
}
export class Players {
  readonly profiles: Remembered<ApiProfile>;
  readonly logs: Remembered<ApiBattle[]>;
  constructor({ api, now, store, onProfile, onLog }: PlayersOptions) {
    const ask = async <T>(path: string, options: AskOptions) => { if (!api) throw unavailable(); return api.get<T>(path, options); };
    this.profiles = new Remembered(PROFILES, now, {
      load: async (tag, options) => {
        const profile = trim(await ask<ApiProfile>(`/players/${tagPath(tag)}`, options));
        store.set(tag, profile, now()); onProfile(tag, profile);
        return profile;
      },
      recall: (tag) => store.get(tag), forget: (tag) => store.delete(tag),
    });
    this.logs = new Remembered(LOGS, now, { load: async (tag, options) => {
      const log = await ask<ApiBattle[]>(`/players/${tagPath(tag)}/battlelog`, options);
      const battles = Array.isArray(log) ? log : [];
      onLog(tag, battles);
      return battles.map(trimBattle);
    } });
  }
}

const card = ({ id, name, level, maxLevel, evolutionLevel, elixirCost }: ApiCard): ApiCard => ({ id, name, level, maxLevel, evolutionLevel, elixirCost });
/** Trophy Road ends here. Everyone's seasonal road starts at the same number, so it only says something about players who got this far. */
const ROAD_END = 14_000;
function seasonalOf(profile: ApiProfile): ApiProfile["seasonal"] {
  if ((profile.trophies ?? 0) < ROAD_END) return undefined;
  // Past seasons can stay in the list; the last name is the newest.
  const newest = Object.keys(profile.progress ?? {}).filter((key) => /^seasonal-trophy-road-\d+$/.test(key)).sort().at(-1);
  const road = newest ? profile.progress![newest] : null;
  return road?.trophies ? { trophies: road.trophies, best: road.bestTrophies ?? 0 } : undefined;
}
export const trophiesOf = (profile: ApiProfile) => Math.max(profile.trophies ?? 0, profile.seasonal?.trophies ?? 0);
const clanOf = (clan: { tag?: string; name?: string } | undefined) => clan && { tag: clan.tag, name: clan.name && plainName(clan.name) };
const trimSeat = ({ supportCards: _unused, ...seat }: ApiSeat): ApiSeat => ({ ...seat, name: seat.name && plainName(seat.name), clan: clanOf(seat.clan), cards: seat.cards?.map(card) });
const trimBattle = (battle: ApiBattle): ApiBattle => ({ ...battle, team: battle.team?.map(trimSeat), opponent: battle.opponent?.map(trimSeat) });
/** Card art links and badges are most of a profile and are never shown. */
const trim = (profile: ApiProfile): ApiProfile => ({
  tag: profile.tag, name: plainName(profile.name) || profile.tag, kingTowerLevel: profile.kingTowerLevel, expLevel: profile.expLevel, trophies: profile.trophies, bestTrophies: profile.bestTrophies, wins: profile.wins, losses: profile.losses,
  battleCount: profile.battleCount, threeCrownWins: profile.threeCrownWins, clan: clanOf(profile.clan), currentPathOfLegendSeasonResult: profile.currentPathOfLegendSeasonResult,
  seasonal: seasonalOf(profile), cards: (profile.cards ?? []).map(card), currentDeck: (profile.currentDeck ?? []).map(card),
});

export const ownedCards = (cards: readonly ApiCard[]): OwnedCard[] => cards.map((entry) => {
  const forms = entry.evolutionLevel ?? 0;
  return { id: entry.id, level: gameLevel(entry), evolution: (forms & 1) === 1, hero: (forms & 2) === 2 };
});
/**
 * A profile lists the forms a card has, not the one in use; the slot decides that: evolution, hero or champion, then either.
 * An evolved champion sits in the third slot and pushes the evolution into the second.
 */
export function currentDeck(cards: readonly ApiCard[], champions: ReadonlySet<number>): SiteCard[] {
  const has = (slot: number, bit: number) => ((cards[slot]?.evolutionLevel ?? 0) & bit) === bit;
  const evolvedChampion = Boolean(cards[2]) && champions.has(cards[2]!.id) && has(2, 1);
  const form = (slot: number): SiteCard["form"] => {
    if (slot === 0) return !evolvedChampion && has(0, 1) ? "evolution" : "base";
    if (slot === 1) return has(1, 2) ? "hero" : evolvedChampion && has(1, 1) ? "evolution" : "base";
    return slot === 2 ? (has(2, 1) ? "evolution" : has(2, 2) ? "hero" : "base") : "base";
  };
  return cards.map(({ id }, slot) => ({ id, form: form(slot) }));
}
/** Ultimate Champion, the only league with a rating. */
const LAST_LEAGUE = 7;
export function playerCard(tag: string, profile: ApiProfile, at: number, champions: ReadonlySet<number>): PlayerCard {
  const ranked = profile.currentPathOfLegendSeasonResult;
  // Until a player is back in the last league, the game still reports the rank of the season before.
  const placed = ranked?.leagueNumber === LAST_LEAGUE && (ranked.trophies ?? 0) > 0;
  return {
    tag, name: profile.name, clan: profile.clan?.name ?? null, trophies: trophiesOf(profile), bestTrophies: Math.max(profile.bestTrophies ?? 0, profile.seasonal?.best ?? 0), kingLevel: profile.kingTowerLevel ?? 0,
    ranked: ranked?.leagueNumber ? { league: ranked.leagueNumber, trophies: ranked.trophies ?? 0, rank: placed ? ranked.rank ?? null : null } : null,
    lifetime: { wins: profile.wins ?? 0, losses: profile.losses ?? 0, battles: profile.battleCount ?? 0, threeCrowns: profile.threeCrownWins ?? 0 },
    cards: ownedCards(profile.cards ?? []), currentDeck: currentDeck(profile.currentDeck ?? [], champions), fetchedAt: new Date(at).toISOString(),
  };
}
