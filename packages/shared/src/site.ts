/** Contract between the public site API (/api/site, /api/players) and the web app. Nothing here needs a sign-in. */

export type SiteForm = "base" | "evolution" | "hero";
export interface SiteCard { id: number; form: SiteForm }
export interface OwnedCard { id: number; /** 1–16 on the game's shared scale. */ level: number; evolution: boolean; hero: boolean }

export interface DeckStat { games: number; /** Different people who played it. */ players?: number; /** 0–1. No one player counts for more than a few games, and thin samples are pulled toward even. */ winRate: number; /** Share of decks in the shelf, 0–1. */ usage: number }
export interface SiteDeck {
  /** Card tokens in slot order, e.g. "26000043e-26000018h-…". Also the /deck/:key path. */
  key: string;
  name: string;
  archetype: string;
  /** Slot order: evolution, hero or champion, wild, then the other five. */
  cards: SiteCard[];
  elixir: number;
  stat: DeckStat | null;
  /** Small tags such as "Famous" or "20 wins". */
  labels: string[];
}
/** One league of Ranked, or a stretch of Trophy Road. Its key is also its address and keeps working when thin steps are joined. */
export interface ShelfStep { key: string; label: string; games: number; count: number }
export interface DeckShelf {
  key: string; label: string; kind: "meta" | "event" | "classic" | "challenge";
  /** True while the event is running in the game. */
  live: boolean; games: number; updatedAt: string | null; count: number;
  /** Events played at a fixed level: owning the card matters, its level does not. */
  levelsMatter: boolean;
  /** How far back its numbers go. */
  days?: number;
  /** Highest first. */
  steps?: ShelfStep[];
  /** On a step: the shelf it is part of. */
  parent?: string;
  /** The first three decks, so a shelf can be previewed without loading it. */
  preview: SiteDeck[];
}
/** The best decks of a shelf; `shelf.count` says how many there are, and `?all=1` brings them all. */
export interface ShelfPage { shelf: DeckShelf; decks: SiteDeck[] }
export const LEAGUES = ["Master I", "Master II", "Master III", "Champion", "Grand Champion", "Royal Champion", "Ultimate Champion"] as const;
export interface DeckMatchup { archetype: string; games: number; winRate: number }
export interface DeckPage {
  deck: SiteDeck;
  byShelf: { key: string; label: string; stat: DeckStat }[];
  /** How this kind of deck does in Ranked against other kinds. */
  best: DeckMatchup[]; worst: DeckMatchup[];
  variants: SiteDeck[];
}
/** A friendly mode open in the game now. Decks made here can only be played where `ownDeck` is true. */
export interface FriendlyMode { label: string; duo: boolean; ownDeck: boolean; games: number }
export interface SiteHome { players: number; battles: number; updatedAt: string | null; shelves: DeckShelf[]; friendly: FriendlyMode[] }

/** Marks an answer from what was on record while a newer one is fetched. The same address with `?wait=1` answers once that is done. */
export interface Refreshing { stale?: true }
export interface Tally { games: number; wins: number; losses: number; draws: number }
export interface PlayerCard {
  tag: string; name: string; clan: string | null; trophies: number; bestTrophies: number; kingLevel: number;
  ranked: { league: number; trophies: number; rank: number | null } | null;
  lifetime: { wins: number; losses: number; battles: number; threeCrowns: number };
  cards: OwnedCard[]; currentDeck: SiteCard[]; fetchedAt: string;
}
/** Archived battles between two dates. There is a gap between them and the live record, so they keep their own dates. */
export interface ArchiveSpan { from: string; to: string; tally: Tally }
export type BattleResult = "win" | "loss" | "draw";
export interface BattleSeat { tag: string; name: string; /** Null when only the winner is on record. */ crowns: number | null; cards: SiteCard[]; level: number | null }
export interface BattleRow {
  id: string; at: string; mode: string; friendly: boolean; result: BattleResult; /** Null when only the winner is on record. */ crowns: [number, number] | null; trophyChange: number | null;
  /** From the battle archive, not seen by this site itself. */
  archived?: boolean;
  /** The player first, then any teammate. */
  team: BattleSeat[]; opponents: BattleSeat[];
}
export interface Rival { tag: string; name: string; tally: Tally; /** Positive for a winning run, negative for a losing one. */ streak: number; lastAt: string; /** Newest first, up to ten. Archived battles count in the tally only. */ recent: BattleResult[] }
export interface CardRecord { card: SiteCard; tally: Tally }
export interface PlayedDeck { deck: SiteDeck; tally: Tally; lastAt: string }
export interface PlayerPage extends Refreshing {
  player: PlayerCard;
  /** Date of the oldest battle this site has seen; history grows from there. */
  since: string | null;
  /** Older battles, counted in `overall` and the records below but never in `recent` or a streak. */
  archive: ArchiveSpan | null;
  overall: Tally;
  byMode: { mode: string; tally: Tally }[];
  recent: BattleRow[];
  rivals: Rival[];
  /** Opposing cards with the worst and best record, thin samples left out. */
  nemeses: CardRecord[]; victims: CardRecord[];
  /** Record against each kind of deck. */
  archetypes: { archetype: string; tally: Tally }[];
  decks: PlayedDeck[];
  bestDecks: FitDeck[];
}
export interface BattlePageResult extends Refreshing { battles: BattleRow[]; /** Pass back as `before` for the next page. */ next: string | null }

export interface VersusPage extends Refreshing {
  a: { tag: string; name: string; clan: string | null }; b: { tag: string; name: string; clan: string | null };
  /** All from a's point of view, excluding battles as teammates. */
  tally: Tally; /** Live battles only, as are `since` and `crowns`. */ streak: number; since: string | null; crowns: [number, number];
  /** Older battles, counted in the tally and the records below. */
  archive: ArchiveSpan | null;
  byMode: { mode: string; tally: Tally }[];
  aDecks: PlayedDeck[]; bDecks: PlayedDeck[];
  /** Cards that beat the other player most, for each side. */
  aCards: CardRecord[]; bCards: CardRecord[];
  battles: BattleRow[];
  together: Tally;
}
export interface SearchHit { tag: string; name: string; clan: string | null; trophies: number | null }

export interface CardUpgrade { card: SiteCard; from: number; to: number }
export interface FitDeck extends SiteDeck {
  /** 0–100: how close this account is to playing the deck as it is meant to be played. */
  fit: number;
  /** ready: play it now. close: one or two upgrades or one card short. far: the rest. */
  status: "ready" | "close" | "far";
  averageLevel: number;
  missing: SiteCard[];
  /** Cards owned without the evolution or hero form the deck uses. */
  lockedForms: SiteCard[];
  upgrades: CardUpgrade[];
}
export interface PlayerDecks extends Refreshing { target: number; shelf: string; decks: FitDeck[]; /** Single steps that make the most winning decks ready to play. A card with a form is a form to unlock, with no level to gain. */ upgrades: { card: SiteCard; from: number; to: number; decks: number }[] }
/** Four decks with no repeated card, for duels and clan wars. */
export interface PlayerDuel extends Refreshing { target: number; decks: FitDeck[]; fit: number; /** The decks this player last took into duels and Clan War, up to four without a repeated card. Null when none are on record. */ played: PlayedDuel | null }
export interface PlayedDuel { at: string; decks: SiteCard[][] }

/** Win rates from few games are pulled toward even before decks from different places are compared. Without a win rate a deck comes last. */
export const steadyRate = ({ stat }: Pick<SiteDeck, "stat">) => stat ? (stat.winRate * stat.games + 50) / (stat.games + 100) : 0;

export const siteCardToken = (card: SiteCard) => `${card.id}${card.form === "evolution" ? "e" : card.form === "hero" ? "h" : ""}`;
export const siteDeckKey = (cards: readonly SiteCard[]) => cards.map(siteCardToken).join("-");
export function parseDeckKey(key: string): SiteCard[] | null {
  const parts = key.split("-");
  if (parts.length !== 8 || !parts.every((part) => /^\d{8}[eh]?$/.test(part))) return null;
  const cards = parts.map((part): SiteCard => ({ id: Number.parseInt(part, 10), form: part.endsWith("e") ? "evolution" : part.endsWith("h") ? "hero" : "base" }));
  return new Set(cards.map((card) => card.id)).size === 8 ? cards : null;
}

/**
 * The level this account plays at: its 24th-best card, so a few maxed favourites do not set an unfair bar.
 * A small collection is judged by its better third, since that is what its owner puts in a deck.
 */
export function targetLevel(owned: readonly OwnedCard[]): number {
  const levels = owned.map((card) => card.level).sort((a, b) => b - a);
  return levels.length ? levels[Math.min(23, levels.length - 1, Math.max(7, Math.round(levels.length * 0.3) - 1))]! : 1;
}

export interface FitOptions { target: number; levelsMatter?: boolean; /** Win condition ids weigh double: a deck lives or dies on them. */ keyCards?: ReadonlySet<number> }
export function fitDeck(deck: SiteDeck, owned: ReadonlyMap<number, OwnedCard>, options: FitOptions): FitDeck {
  const missing: SiteCard[] = []; const lockedForms: SiteCard[] = []; const upgrades: CardUpgrade[] = [];
  let earned = 0; let possible = 0; let levels = 0;
  for (const card of deck.cards) {
    const weight = options.keyCards?.has(card.id) ? 2 : 1;
    possible += weight;
    const mine = owned.get(card.id);
    if (!mine) { missing.push(card); continue; }
    levels += mine.level;
    const gap = options.levelsMatter === false ? 0 : Math.max(0, options.target - mine.level);
    if (gap > 0) upgrades.push({ card, from: mine.level, to: options.target });
    // One level is roughly a tenth of a card's strength, and small gaps are felt less than large ones.
    let share = Math.max(0, 1 - 0.09 * gap - 0.02 * gap * gap);
    if ((card.form === "evolution" && !mine.evolution) || (card.form === "hero" && !mine.hero)) { lockedForms.push(card); share *= 0.8; }
    earned += weight * share;
  }
  upgrades.sort((a, b) => (b.to - b.from) - (a.to - a.from));
  const fit = Math.max(0, Math.round((earned / possible) * 100 - missing.length * 8));
  const averageLevel = deck.cards.length > missing.length ? Math.round(levels / (deck.cards.length - missing.length) * 10) / 10 : 0;
  // One level short is playable, so only larger gaps count as work to do.
  const steps = missing.length * 2 + lockedForms.length + upgrades.filter(({ from, to }) => to - from > 1).length;
  const status = !missing.length && !lockedForms.length && fit >= 90 && upgrades.every(({ from, to }) => to - from <= 1) ? "ready" : fit >= 75 && missing.length <= 1 && steps <= 3 ? "close" : "far";
  return { ...deck, fit, status, averageLevel, missing, lockedForms, upgrades };
}

const STATUS = { ready: 0, close: 1, far: 2 } as const;
/** Best first: playable now, then playable without a new card, then strong, with win rates pulled toward even until enough games are seen. */
export function rankFit(a: FitDeck, b: FitDeck): number {
  return STATUS[a.status] - STATUS[b.status] || Number(a.missing.length > 0) - Number(b.missing.length > 0) || fitScore(b) - fitScore(a);
}
export function fitScore(deck: FitDeck): number {
  const games = deck.stat?.games ?? 0;
  const strength = deck.stat ? ((deck.stat.winRate * games + 0.5 * 100) / (games + 100) - 0.5) * 100 : 0;
  return deck.fit + deck.averageLevel + Math.max(-12, Math.min(12, strength)) * 1.2 + Math.min(4, Math.log10(1 + games) * 1.3);
}

/** Picks four decks that share no card, trying each strong opener and keeping the best total. */
export function pickDuel(decks: readonly FitDeck[], count = 4): FitDeck[] {
  const pool = decks.filter((deck) => !deck.missing.length).slice(0, 160);
  let best: FitDeck[] = []; let bestScore = -Infinity;
  for (const opener of pool.slice(0, 40)) {
    const picked = [opener]; const used = new Set(opener.cards.map((card) => card.id));
    for (const deck of pool) {
      if (picked.length === count) break;
      if (deck.cards.some((card) => used.has(card.id))) continue;
      picked.push(deck); deck.cards.forEach((card) => used.add(card.id));
    }
    const score = picked.reduce((sum, deck) => sum + fitScore(deck), 0) + picked.length * 200;
    if (score > bestScore) { best = picked; bestScore = score; }
  }
  return best;
}
