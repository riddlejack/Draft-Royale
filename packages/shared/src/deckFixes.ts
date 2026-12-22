import type { DeckStat, Refreshing, SiteCard, SiteDeck } from "./site.js";

/** Contract for GET /api/site/deck/:key/fixes. Every rate in it is a measured win rate with its number of games. */

/** Faults a deck can be told about. Each one costs games in the site's own data; see fixes.ts. */
export type DeckFault = "win" | "air" | "small-spell" | "big-spell" | "elixir" | "evolution" | "hero";
export interface DeckCheck { fault: DeckFault; /** The card whose evolution or hero form sits unused. */ card?: SiteCard }

export interface DeckRecord {
  /** deck: this exact deck. cards: the same eight in any forms. archetype: all decks of this kind, when the deck itself is too rare. */
  of: "deck" | "cards" | "archetype";
  games: number; winRate: number; shelf: { key: string; label: string };
}
export interface CardSwap { from: SiteCard; to: SiteCard }
export interface DeckFix {
  /** The proven deck these changes lead to. */
  deck: SiteDeck; stat: DeckStat; shelf: { key: string; label: string };
  /** What this deck itself does on the same shelf, when it has enough games there to compare. */
  before: { games: number; winRate: number } | null;
  swaps: CardSwap[];
  /** Cards that stay but change form. */
  forms: CardSwap[];
  /** New cards this player has to raise or unlock first. Empty when it can be played now. */
  short: SiteCard[];
}
export interface DeckFixes extends Refreshing {
  /** Judged on measured results only. rare: under 100 games, too few to say. */
  verdict: "winning" | "even" | "losing" | "rare";
  record: DeckRecord | null;
  /** Games on record with these eight cards, in any forms. */
  games: number;
  checks: DeckCheck[];
  /** Best first. Never more than three cards apart from this deck. */
  fixes: DeckFix[];
  /** Decks on record within three cards of this one that were compared with it. */
  compared: number;
  /** For a deck that is not doing well and has no fix: winning decks that share the most cards. */
  closest: { deck: SiteDeck; stat: DeckStat; shelf: { key: string; label: string }; shared: number }[];
  /** True when suggestions were fitted to a player's cards. */
  personal: boolean;
}
