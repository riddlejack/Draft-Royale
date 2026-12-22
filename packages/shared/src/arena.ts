import { isChaosBattleMode, isChaosInfiniteElixirBattleMode, isChaosInfiniteElixirSupportedCard, isChaosModifierCard } from "./chaos.js";

/** Public, viewer-specific contract for the rebuilt drafting experience. */
export type ArenaSeat = "a" | "b";
export type ArenaMode = "mega" | "triple" | "classic";
export type ArenaForm = "base" | "evolution" | "hero" | "champion";
export type ArenaRoundKind = "evolution" | "hero_champion" | "base";
export const ARENA_MEGA_MIN_POOL_SIZE = 16;
export const ARENA_MEGA_MAX_POOL_SIZE = 36;
export const ARENA_MIRROR_CARD_KEY = "mirror";
/** One extra rule on top of a board. Blind is a twist to a player, and a setting of its own here. */
export type ArenaTwist = "sabotage" | "steal" | "ban";
export type ArenaTwistChoice = "blind" | ArenaTwist;
/** The twists a board can take. Classic hands the rival a card every round, so it has none. */
export const arenaTwistsFor = (mode: ArenaMode): ArenaTwistChoice[] => mode === "classic" ? [] : ["blind", "sabotage", "steal", "ban"];
/** Bans each player holds in a Ban draft, to use whenever they like. */
export const ARENA_BANS_PER_PLAYER = 3;
/** Sixteen picks, six bans, and enough left over that the last pick is still a choice. */
export const ARENA_BAN_MIN_POOL_SIZE = 24;
/** One clock for all eight blind picks. */
export const ARENA_BLIND_SECONDS = 120;
/** New non-Chaos Mirror drafts include Mirror, then accept seven shared picks. */
export const ARENA_MIRROR_PICK_COUNT = 7;

/** A card either has a fixed cost or a cost derived from the card it copies. */
export type ArenaElixirCost = number | { kind: "previous_card_plus"; surcharge: number };

export const isFixedArenaElixirCost = (cost: ArenaElixirCost): cost is number => typeof cost === "number";
export const arenaElixirDisplay = (cost: ArenaElixirCost): string => isFixedArenaElixirCost(cost) ? String(cost) : "?";
export const arenaElixirAccessibleLabel = (cost: ArenaElixirCost): string => isFixedArenaElixirCost(cost)
  ? `${cost} elixir`
  : `Previous card +${cost.surcharge} elixir`;
/** Variable costs do not match a numeric range; use an explicit manual pool override to include one. */
export const matchesArenaElixirRange = (cost: ArenaElixirCost, min: number, max: number): boolean =>
  isFixedArenaElixirCost(cost) && cost >= min && cost <= max;

export interface ArenaCard {
  key: string;
  id: number;
  name: string;
  elixir: ArenaElixirCost;
  rarity: string;
  kind: string;
  families: string[];
  forms: { key: ArenaForm; label: string; asset: string }[];
}
export interface ArenaElixirRange { min: number; max: number }

export interface ArenaSettings {
  mode: ArenaMode;
  /** Mega board upper cap (16–36); actual board may shrink with card filters. */
  poolSize: number;
  pickSeconds: number;
  timerMode?: "per_pick" | "whole_draft";
  specialForms: boolean;
  /** Triple-only locked-form waves; normalized off for other modes or base-only drafts. */
  groupedSpecialRounds?: boolean;
  /** Shared public draft: alternating picks create one identical deck for both seats. */
  mirrorMode?: boolean;
  /** Triple only: cards in each offer, 3 unless stated. Four is Quad. */
  offerSize?: 3 | 4;
  /** Nothing the rival does shows before both decks are full. On Mega each seat also picks from its own copy of the board. */
  blind?: boolean;
  /** Only kept when it fits the mode; Mirror drafts and blind drafts have none. */
  twist?: ArenaTwist;
  battleMode: string;
  minElixir?: number;
  maxElixir?: number;
  /** Inclusive ranges combined with OR. An explicit empty list allows every cost. */
  elixirRanges?: ArenaElixirRange[];
  includeCards?: string[];
  excludeCards?: string[];
  /** Cards manually restored after semantic filters. Values are Clash card ids. */
  includedCardIds?: number[];
  /** Cards manually removed after semantic filters. Values are Clash card ids. */
  excludedCardIds?: number[];
  cardKinds?: string[];
  rarities?: string[];
  families?: string[];
}
/** null = unrestricted, user-declared availability; never presented as API verified. */
export interface ArenaCollection {
  cards: string[] | null;
  forms: Record<string, ArenaForm[]> | null;
  source: "unrestricted" | "manual" | "api";
  /** Public profile used for the last API import. This does not prove account ownership. */
  profile?: { tag: string; name: string; fetchedAt: string };
}
export interface ArenaCollectionImportResponse {
  collection: ArenaCollection;
  fetchedAt: string;
  expiresAt: string;
  cached: boolean;
  stale: boolean;
  warnings: string[];
}
export interface ArenaEntry {
  cardKey: string;
  form: ArenaForm;
  pickedBy: ArenaSeat;
  received?: boolean;
  /** Server-included deck card; it has no corresponding pick event. */
  preset?: boolean;
  /** Steal drafts: taken from the rival's deck. It cannot be taken back. */
  stolen?: boolean;
}
/**
 * Triple Steal shows both decks, so the board also lists the rival's deck: cells with `selectedBy` set and no `offeredTo`,
 * `position` counting along that deck. Everywhere else a taken cell is a card on the shared board.
 */
export interface ArenaCell {
  cardKey: string;
  position: number;
  /** Present for private-mode offers so simultaneous lanes can be rendered separately. */
  offeredTo?: ArenaSeat;
  /** Who picked it. In Sabotage the card went to the other player's deck. */
  selectedBy: ArenaSeat | null;
  selectedForm?: ArenaForm;
  /** Ban drafts: the player who removed this card. */
  bannedBy?: ArenaSeat;
  /** Ban drafts: the viewer may ban this card at this moment. */
  bannable?: true;
  /** Public art form for a locked grouped offer; does not grant pick rights. */
  displayForm?: ArenaForm;
  legalForms: ArenaForm[];
}
export interface ArenaRoundMetadata {
  roundNumber: number;
  totalRounds: number;
  kind: ArenaRoundKind;
  /** Includes the current round when it is a special round. */
  remainingSpecialRounds: number;
}
export interface ArenaPickEvent {
  revision: number;
  seat: ArenaSeat;
  cardKey: string;
  form: ArenaForm;
  position: number;
  at: number;
  automatic: boolean;
  /** A card this pick put in the rival's deck: the other half of a Classic pair, or a Triple thief's trade. */
  received?: { seat: ArenaSeat; cardKey: string; form: ArenaForm };
  /** Steal drafts: the card came out of the rival's deck. */
  stolen?: boolean;
}
export interface ArenaBanEvent {
  seat: ArenaSeat;
  cardKey: string;
  at: number;
  revision: number;
}
export interface ArenaParticipant {
  seat: ArenaSeat;
  name: string;
  /** The player tag this seat drafts as, when they gave one. */
  tag?: string;
  ready: boolean;
  loaded: boolean;
  connected: boolean;
  bot: boolean;
  /** Chose to leave. Their picks are made for them at once until they come back. */
  left?: boolean;
  /** Steal drafts only: whether this player's one steal is still to come. */
  canSteal?: boolean;
  /** Ban drafts only: bans this player can still use. */
  bansLeft?: number;
  deck: ArenaEntry[];
  deckCount: number;
  collectionSource: ArenaCollection["source"];
}
export interface ArenaView {
  id: string;
  inviteCode: string;
  revision: number;
  catalogVersion: string;
  phase: "waiting" | "loading" | "drafting" | "complete";
  viewer: ArenaSeat;
  settings: ArenaSettings;
  participants: ArenaParticipant[];
  /** Stable grid for Mega; viewer-visible offers for private modes, partitioned by offeredTo. */
  board: ArenaCell[];
  activeSeat: ArenaSeat | null;
  pickNumber: number;
  totalPicks: number;
  startedAt: number | null;
  interactiveAt: number | null;
  deadlineAt: number | null;
  serverNow: number;
  events: ArenaPickEvent[];
  /** Mega only: the player who opens this round; null until loading completes. */
  megaStarter?: ArenaSeat | null;
  /** Mega only: who takes each remaining turn, the current one first. */
  nextSeats?: ArenaSeat[];
  /** Ban drafts: every ban so far, newest last. */
  bans?: ArenaBanEvent[];
  /** Id of this finished draft. A rematch gets another one, so a shared result never changes. */
  resultId?: string;
  roundSchedule?: ArenaRoundKind[];
  currentRound?: ArenaRoundMetadata;
  /** Null when the deck contains a card whose deployment cost is variable. */
  export?: { url: string; entries: ArenaEntry[]; averageElixir: number | null };
  /** Present instead of export when a preserved completed deck cannot produce a legal copy link. */
  exportError?: string;
}
export interface ArenaCredential {
  roomId: string;
  seat: ArenaSeat;
  token: string;
}
export interface ArenaSessionResponse {
  credential: ArenaCredential;
  room: ArenaView;
}
export interface ArenaCatalogResponse {
  version: string;
  updatedAt: string;
  cards: ArenaCard[];
}

export const DEFAULT_ARENA_SETTINGS: ArenaSettings = {
  mode: "mega", poolSize: 36, pickSeconds: 15,
  timerMode: "per_pick", specialForms: true, groupedSpecialRounds: false, mirrorMode: false, battleMode: "Friendly 1v1",
};

/** The friendly battle a draft is for, without the word every one of them shares. */
export const battleLabel = (battleMode: string): string => battleMode.replace(/^friendly\s+/i, "").trim() || "1v1";
/** A finished draft as anyone with its link sees it. */
export interface ArenaResult { id: string; settings: Pick<ArenaSettings, "mode" | "offerSize" | "mirrorMode" | "blind" | "twist" | "battleMode">; players: { name: string; cards: { cardKey: string; form: ArenaForm }[] }[] }

/**
 * Which board and twist a draft really has, from settings of any age: Quad was once stored as a twist,
 * and a rule that does not fit the board is dropped. Mirror shares one deck, so it takes no twist.
 */
export const arenaVariant = (settings: { mode: ArenaMode; mirrorMode?: boolean; blind?: boolean; twist?: string; offerSize?: number }): Pick<ArenaSettings, "offerSize" | "blind" | "twist"> => {
  const fits = (twist: ArenaTwistChoice) => !settings.mirrorMode && arenaTwistsFor(settings.mode).includes(twist);
  const twist = (["sabotage", "steal", "ban"] as const).find((key) => key === settings.twist && fits(key));
  return {
    ...(settings.mode === "triple" && (settings.offerSize === 4 || settings.twist === "quad") ? { offerSize: 4 as const } : {}),
    ...(twist ? { twist } : settings.blind === true && fits("blind") ? { blind: true } : {}),
  };
};

/** "Quad", "Blind Mega", "Steal Triple". */
export const arenaDraftName = (settings: Parameters<typeof arenaVariant>[0]): string => {
  const { offerSize, blind, twist } = arenaVariant(settings);
  const board = offerSize === 4 ? "Quad" : { mega: "Mega", triple: "Triple", classic: "Classic" }[settings.mode];
  const extra = blind ? "Blind" : twist && { sabotage: "Sabotage", steal: "Steal", ban: "Ban" }[twist];
  return extra ? `${extra} ${board}` : board;
};

/** Chaos Mirror keeps eight normal picks because the Mirror card is unavailable there. */
export const shouldPresetMirrorCard = (settings: Pick<ArenaSettings, "mirrorMode" | "battleMode">): boolean =>
  settings.mirrorMode === true && !isChaosBattleMode(settings.battleMode);

export const isArenaElixirRanges = (value: unknown): value is ArenaElixirRange[] => Array.isArray(value)
  && value.length <= 32
  && value.every((range: unknown) => {
    if (!range || typeof range !== "object") return false;
    const { min, max } = range as ArenaElixirRange;
    return typeof min === "number" && typeof max === "number" && Number.isFinite(min) && Number.isFinite(max)
      && min >= 0 && max <= 10 && min <= max;
  });

/** Older single-range setups remain usable without a data migration. */
export const arenaElixirRanges = (settings: Pick<ArenaSettings, "elixirRanges" | "minElixir" | "maxElixir">): ArenaElixirRange[] =>
  settings.elixirRanges ?? (settings.minElixir !== undefined || settings.maxElixir !== undefined
    ? [{ min: settings.minElixir ?? 0, max: settings.maxElixir ?? 10 }] : []);

/** Mode invariants that a manual pool edit may never bypass. */
export const isArenaCardHardEligible = (card: ArenaCard, settings: ArenaSettings): boolean => {
  const infiniteElixir = isChaosInfiniteElixirBattleMode(settings.battleMode);
  const otherChaos = !infiniteElixir && isChaosBattleMode(settings.battleMode);
  return (!shouldPresetMirrorCard(settings) || card.key !== ARENA_MIRROR_CARD_KEY)
    && (!infiniteElixir || isChaosInfiniteElixirSupportedCard(card))
    && (!otherChaos || isChaosModifierCard(card))
    && (settings.specialForms || card.forms.some((form) => form.key === "base"));
};

/** Applies hard mode rules plus the normal semantic filters, before manual pool edits. */
export const filterArenaCardsBeforeOverrides = (cards: readonly ArenaCard[], settings: ArenaSettings): ArenaCard[] => {
  const includeCards = settings.includeCards === undefined ? null : new Set(settings.includeCards);
  const excludeCards = new Set(settings.excludeCards ?? []);
  const cardKinds = settings.cardKinds?.length ? new Set(settings.cardKinds) : null;
  const rarities = settings.rarities?.length ? new Set(settings.rarities) : null;
  const families = settings.families?.length ? new Set(settings.families) : null;
  const elixirRanges = arenaElixirRanges(settings);
  return cards.filter((card) =>
    isArenaCardHardEligible(card, settings) &&
    (includeCards === null || includeCards.has(card.key)) &&
    !excludeCards.has(card.key) &&
    (!elixirRanges.length || elixirRanges.some(({ min, max }) => matchesArenaElixirRange(card.elixir, min, max))) &&
    (cardKinds === null || cardKinds.has(card.kind)) &&
    (rarities === null || rarities.has(card.rarity)) &&
    (families === null || card.families.some((family) => families.has(family)))
  );
};

/** Applies normal filters, then manual additions/removals, while retaining hard mode legality. */
export const filterArenaCards = (cards: readonly ArenaCard[], settings: ArenaSettings): ArenaCard[] => {
  const filteredIds = new Set(filterArenaCardsBeforeOverrides(cards, settings).map((card) => card.id));
  const includedIds = new Set(settings.includedCardIds ?? []);
  const excludedIds = new Set(settings.excludedCardIds ?? []);
  return cards.filter((card) =>
    isArenaCardHardEligible(card, settings)
    && (filteredIds.has(card.id) || includedIds.has(card.id))
    && !excludedIds.has(card.id)
  );
};

export const collectionOwnsCard = (collection: ArenaCollection, cardKey: string): boolean =>
  collection.cards === null || collection.cards.includes(cardKey);

/** Base ownership is implied by the card list; special and Champion forms must be explicit. */
export const collectionOwnsForm = (collection: ArenaCollection, cardKey: string, form: ArenaForm): boolean =>
  collectionOwnsCard(collection, cardKey)
  && (collection.forms === null || form === "base" || collection.forms[cardKey]?.includes(form) === true);

export const collectionAllowedForms = (collection: ArenaCollection, card: ArenaCard): ArenaForm[] =>
  card.forms.map((form) => form.key).filter((form) => collectionOwnsForm(collection, card.key, form));

/** Resolves Mega's configured upper cap against the currently eligible catalog. */
export const effectiveMegaPoolSize = (settings: Pick<ArenaSettings, "poolSize">, eligibleCount: number): number => {
  const available = Number.isFinite(eligibleCount) ? Math.max(0, Math.floor(eligibleCount)) : 0;
  return Math.min(ARENA_MEGA_MAX_POOL_SIZE, settings.poolSize, available);
};

export const isChampionCard = (card: Pick<ArenaCard, "forms"> | undefined): boolean => card?.forms.some((form) => form.key === "champion") === true;
/** An evolved Champion sits in the Wild slot and merges the other two special slots into one. */
export const specialSlotsFor = (card: Pick<ArenaCard, "forms"> | undefined, form: ArenaForm): number =>
  form === "base" ? 0 : form === "evolution" && isChampionCard(card) ? 2 : 1;

/**
 * Places a deck the way the game does: evolution, hero or champion, wild, then the other five.
 * Plain cards keep the special slots free for as long as they can.
 */
export function deckSlots<T extends { form: ArenaForm }>(deck: readonly T[], isEvolvedChampion: (entry: T) => boolean = () => false): (T | null)[] {
  const slots: (T | null)[] = Array.from({ length: 8 }, () => null);
  const base: T[] = [];
  const evolvedChampion = deck.find((entry) => entry.form === "evolution" && isEvolvedChampion(entry));
  if (evolvedChampion) slots[2] = evolvedChampion;
  const evoHomes = evolvedChampion ? [1] : [0, 2]; const heroHomes = evolvedChampion ? [1] : [1, 2];
  for (const entry of deck) {
    if (entry === evolvedChampion) continue;
    const homes = entry.form === "evolution" ? evoHomes : entry.form === "base" ? [] : heroHomes;
    const slot = homes.find((index) => !slots[index]);
    if (slot === undefined) base.push(entry); else slots[slot] = entry;
  }
  for (const slot of [3, 4, 5, 6, 7, 2, 1, 0]) if (!slots[slot] && base.length) slots[slot] = base.shift() ?? null;
  return slots;
}
