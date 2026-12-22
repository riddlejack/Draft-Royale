/** Turning raw Clash Royale API battles into compact, comparable facts. */

export interface ApiCard { id: number; name?: string; level?: number; maxLevel?: number; evolutionLevel?: number; maxEvolutionLevel?: number; rarity?: string; elixirCost?: number }
export interface ApiSeat {
  tag: string; name?: string; crowns?: number; startingTrophies?: number; trophyChange?: number; elixirLeaked?: number;
  clan?: { tag?: string; name?: string }; cards?: ApiCard[]; supportCards?: ApiCard[];
  /** Duels only: one entry a round. */
  rounds?: { crowns?: number; cards?: ApiCard[] }[];
}
export interface ApiBattle {
  type?: string; battleTime: string; deckSelection?: string; leagueNumber?: number; eventTag?: string;
  gameMode?: { id?: number; name?: string }; team?: ApiSeat[]; opponent?: ApiSeat[];
}

/** Every card is shown on the 16-level scale the game uses, whatever its rarity. */
export const LEVEL_CAP = 16;
export const gameLevel = (card: { level?: number; maxLevel?: number }) =>
  Math.max(1, LEVEL_CAP - ((card.maxLevel ?? LEVEL_CAP) - (card.level ?? card.maxLevel ?? LEVEL_CAP)));

/** "20261222T024248.512Z" → epoch milliseconds. */
export function battleTimeMs(value: string): number {
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(?:\.(\d{1,3}))?Z$/.exec(value);
  if (!match) return Number.NaN;
  const [, y, mo, d, h, mi, s, ms] = match;
  return Date.UTC(+y!, +mo! - 1, +d!, +h!, +mi!, +s!, +(ms ?? "0").padEnd(3, "0"));
}

export const normalizeTag = (value: string) => {
  const tag = value.trim().toUpperCase().replace(/^#/, "").replace(/O/g, "0");
  return /^[0289PYLQGRJCUV]{3,14}$/.test(tag) ? `#${tag}` : null;
};

const COLOUR = /<c(?:[0-9a-z]|[0-9a-f]{6}|[0-9a-f]{8})?[\\/]?>|<\/c>|<\/?c[0-9a-z]?$/gi;
/** A name without the game's colour codes, such as "<c9>Name</c>". Long names lose the end of the last code. */
export const plainName = (name: string) => name.includes("<") ? name.replace(COLOUR, "").trim() : name;

/** One card in a deck key: the id plus "e" (evolution) or "h" (hero) when that form was played. */
export const cardToken = (card: ApiCard) => `${card.id}${card.evolutionLevel === 1 ? "e" : card.evolutionLevel === 2 ? "h" : ""}`;
export const tokenId = (token: string) => Number.parseInt(token, 10);
export const tokenForm = (token: string): "base" | "evolution" | "hero" => token.endsWith("e") ? "evolution" : token.endsWith("h") ? "hero" : "base";

export interface DeckFact { key: string; cards: string[]; baseKey: string }
/** Null for duels and other multi-deck or short decks, which cannot be credited to one eight-card deck. */
export function deckOf(cards: ApiCard[] | undefined): DeckFact | null {
  if (!cards || cards.length !== 8 || new Set(cards.map((card) => card.id)).size !== 8) return null;
  // The first three slots are the special ones and their order matters when the deck is opened in the game.
  const tokens = cards.map(cardToken);
  return { key: [...tokens].sort().join("-"), cards: tokens, baseKey: cards.map((card) => card.id).sort((a, b) => a - b).join("-") };
}

const CHOSEN = new Set(["collection", "eventDeck"]);
/**
 * Which popularity table a battle belongs to. Friendlies and battles where the game dealt the deck return null:
 * they say nothing about which decks people choose to win with.
 */
export function modeBucket(battle: Pick<ApiBattle, "type" | "deckSelection" | "gameMode" | "eventTag">): string | null {
  const type = battle.type ?? "";
  const name = battle.gameMode?.name ?? "";
  if (!CHOSEN.has(battle.deckSelection ?? "collection")) return null;
  // Live events reuse modes named "…_Friendly", so only an event tag tells a real one from a clan friendly.
  if (/^(friendly|clanMate)/i.test(type) || (/_Friendly$/i.test(name) && !battle.eventTag)) return null;
  if (type === "pathOfLegend") return "ranked";
  // An attack on a boat meets a fixed defence, so it says nothing about how a deck does against players.
  if (/^boatBattle/i.test(type)) return null;
  if (/^(riverRace|warDay|collectionDay)/i.test(type)) return "war";
  if (type === "tournament") return "tournament";
  if (/^Ladder/i.test(name) || type === "PvP") return "ladder";
  if (/^TeamVsTeam/i.test(name)) return "2v2";
  if (/^Challenge_AllCards/i.test(name)) return "challenge";
  return battle.gameMode?.id ? `mode:${battle.gameMode.id}` : null;
}

/** Below this many trophies players own other cards and need other decks. */
export const YOUNG_TROPHIES = 8000;
/** Trophy Road steps are a thousand trophies wide; everything from here up is the last one. */
export const TOP_TROPHY_STEP = 20;
/** The last league, the only one with a rating, is split in two: its best players are a step of their own. */
export const LAST_LEAGUE = 7;
export const TOP_RATING = 2400;
export const TOP_LEAGUE_STEP = 8;
/**
 * The part of Ranked or Trophy Road one seat belongs to, such as "ranked:3" or "ladder:9". The game reports league 1 for every
 * battle outside Ranked too, so a league means nothing without its bucket. `rebuildDay` says the same in SQL.
 */
export function stepBucket(bucket: string | null, { league, trophies }: { league?: number | null; trophies?: number | null }): string | null {
  if (bucket === "ranked" && league && league <= LAST_LEAGUE) return `ranked:${league === LAST_LEAGUE && (trophies ?? 0) >= TOP_RATING ? TOP_LEAGUE_STEP : league}`;
  return bucket === "ladder" && trophies && trophies > 0 ? `ladder:${Math.min(TOP_TROPHY_STEP, Math.floor(trophies / 1000))}` : null;
}

/** What each side scored: crowns, or rounds won in a duel, where total crowns can name the wrong winner. */
export function battleScore(battle: Pick<ApiBattle, "team" | "opponent">): [number, number] {
  const [mine, theirs] = [battle.team?.[0], battle.opponent?.[0]];
  const rounds = mine?.rounds?.length && mine.rounds.length === theirs?.rounds?.length ? mine.rounds.map((round, at) => (round.crowns ?? 0) - (theirs.rounds![at]!.crowns ?? 0)) : null;
  return rounds ? [rounds.filter((gap) => gap > 0).length, rounds.filter((gap) => gap < 0).length] : [mine?.crowns ?? 0, theirs?.crowns ?? 0];
}
export const isDuel = (type: string, selection: string) => /duel/i.test(type) || /^(quad|war)DeckPick$/i.test(selection);
