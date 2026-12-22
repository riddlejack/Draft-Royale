import { createHash, randomBytes as cryptoRandomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  buildClashRoyaleDeckLink,
  DEFAULT_ARENA_SETTINGS,
  effectiveMegaPoolSize,
  filterArenaCards,
  isFixedArenaElixirCost,
  isChaosInfiniteElixirBattleMode,
  isChaosInfiniteElixirSupportedCard,
  ARENA_BANS_PER_PLAYER,
  ARENA_BAN_MIN_POOL_SIZE,
  ARENA_BLIND_SECONDS,
  ARENA_MEGA_MAX_POOL_SIZE,
  ARENA_MEGA_MIN_POOL_SIZE,
  ARENA_MIRROR_CARD_KEY,
  ARENA_MIRROR_PICK_COUNT,
  arenaVariant,
  isChampionCard,
  specialSlotsFor,
  shouldPresetMirrorCard,
  isArenaElixirRanges,
  type ArenaBanEvent,
  type ArenaCard,
  type ArenaCatalogResponse,
  type ArenaCell,
  type ArenaCollection,
  type ArenaEntry,
  type ArenaForm,
  type ArenaMode,
  type ArenaPickEvent,
  type ArenaResult,
  type ArenaRoundKind,
  type ArenaSeat,
  type ArenaSessionResponse,
  type ArenaSettings,
  type ArenaTwist,
  type ArenaView,
} from "@draft-royale/shared";
import { ARENA_RESULTS_TABLE } from "./room-cleanup.js";
import { bigSpells, essentialsFirst, smallSpells, winConditions } from "./pool.js";

const seats = ["a", "b"] as const;
const forms = ["base", "evolution", "hero", "champion"] as const;
const deckSize = 8;
/** Canonical Mega sequence. `megaPickOrderFor` maps A/B onto the stored starter. */
const megaPickOrder: ArenaSeat[] = ["a", "b", "b", "a", "a", "b", "b", "a", "a", "b", "b", "a", "a", "b", "b", "a"];
const mirrorPickOrder: ArenaSeat[] = ["a", "b", "a", "b", "a", "b", "a", "b"];
const groupedTripleSchedule: ArenaRoundKind[] = ["evolution", "evolution", "hero_champion", "base", "base", "base", "base", "base"];
const presetMirrorGroupedSchedule: ArenaRoundKind[] = ["evolution", "evolution", "hero_champion", "base", "base", "base", "base"];

interface InternalParticipant {
  seat: ArenaSeat;
  name: string;
  ready: boolean;
  loaded: boolean;
  bot: boolean;
  collection: ArenaCollection;
  /** Self-declared public player tag, shown to both seats so a finished draft can link to their record. */
  tag?: string;
  /** Set while this player has chosen to leave; their picks are then made without waiting for the clock. */
  leftAt?: number;
}

/** The card a seat has lifted but not picked. Never leaves the server; a timeout uses it. */
interface Hover { cardKey: string; form: ArenaForm; offerRevision: number }

interface InternalRoom {
  schema: 2;
  id: string;
  inviteCode: string;
  catalogVersion: string;
  catalogUpdatedAt: string;
  catalogCards: ArenaCard[];
  seed: string;
  round: number;
  revision: number;
  phase: ArenaView["phase"];
  settings: ArenaSettings;
  practice: boolean;
  participants: Partial<Record<ArenaSeat, InternalParticipant>>;
  decks: Record<ArenaSeat, ArenaEntry[]>;
  boardKeys: string[];
  selected: Record<string, { seat: ArenaSeat; form: ArenaForm }>;
  remainingPool: string[];
  currentOffers: Record<ArenaSeat, string[]>;
  offerQueues: Record<ArenaSeat, string[][]>;
  sharedOfferQueue: string[][];
  offerRevision: Record<ArenaSeat, number>;
  /** First picker for this Mega round. It is never inferred from host status. */
  megaStarter: ArenaSeat | null;
  /** Ban drafts: cards taken out, in order. */
  bans?: ArenaBanEvent[];
  /** Revision at which a shared board's current turn began. Bans raise the revision without ending the turn. */
  turnRevision?: number;
  /** Steal drafts: who picks when, grown by one replacement turn per steal, and who has used theirs. */
  turns?: ArenaSeat[];
  stole?: ArenaSeat[];
  /** Opaque stable social-pair hash; absent for anonymous invite-code rooms. */
  megaPairKey?: string;
  activeSeat: ArenaSeat | null;
  pickNumber: number;
  totalPicks: number;
  startedAt: number | null;
  interactiveAt: number | null;
  deadlineAt: number | null;
  interactiveAtBySeat: Record<ArenaSeat, number | null>;
  deadlineAtBySeat: Record<ArenaSeat, number | null>;
  wholeDraftDeadlineAt: number | null;
  loadDeadlineAt: number | null;
  events: ArenaPickEvent[];
  hover?: Partial<Record<ArenaSeat, Hover>>;
  /** Seats that asked to play again after the current draft completed. */
  rematch?: ArenaSeat[];
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
}

interface CredentialRow {
  room_id: string;
  seat: ArenaSeat;
}

interface RoomRow {
  state_json: string;
}

interface CommandRow {
  payload_hash: string;
}

interface InvitedOperationRow {
  payload_hash: string;
  room_id: string;
}

interface MegaPairRow {
  next_starter: ArenaSeat;
}

export interface ArenaServiceOptions {
  catalog: ArenaCard[];
  catalogVersion: string;
  catalogUpdatedAt?: string;
  databasePath?: string;
  now?: () => number;
  randomBytes?: (size: number) => Uint8Array;
  roomTtlMs?: number;
  /** Overrides the initial board/offer reveal delay for every mode. */
  initialDealMs?: number;
  presentationDelayMs?: number;
  botDelayMs?: number;
  loadingTimeoutMs?: number;
}

export interface CreateRoomInput {
  name: unknown;
  settings?: unknown;
  practice?: unknown;
  collection?: unknown;
  tag?: unknown;
  /** Take the seat ready to play, so nobody has to press a second button. */
  ready?: unknown;
}

export interface JoinRoomInput {
  inviteCode: unknown;
  name: unknown;
  collection?: unknown;
  tag?: unknown;
  ready?: unknown;
}

/** What an invite shows before anybody joins. */
export interface ArenaInvitePreview {
  roomId: string;
  hostName: string;
  hostTag?: string;
  settings: ArenaSettings;
  open: boolean;
}

export interface InvitedRoomParticipantInput {
  name: string;
  collection: ArenaCollection;
  /** SHA-256 of the participant's independently derived opaque room token. */
  tokenHash: string;
}

export interface CreateInvitedRoomInput {
  operationId: string;
  settings: ArenaSettings;
  host: InvitedRoomParticipantInput;
  guest: InvitedRoomParticipantInput;
  /** Optional opaque, stable social-pair key. Never use a display name or player tag. */
  pairKey?: string;
}

export interface CreateInvitedRoomResult {
  roomId: string;
  hostRoom: ArenaView;
  guestRoom: ArenaView;
}

export interface ArenaService {
  readonly catalog: { version: string; updatedAt: string; cards: ArenaCard[] };
  /** New rooms get this catalog; rooms that exist keep the one they were made with. */
  updateCatalog(next: ArenaCatalogResponse): void;
  normalizeSettings(input: unknown): ArenaSettings;
  normalizeCollection(input: unknown): ArenaCollection;
  createInvitedRoom(input: CreateInvitedRoomInput): CreateInvitedRoomResult;
  rebindInvitedSeat(roomId: string, seat: ArenaSeat, tokenHash: string): void;
  createRoom(input: CreateRoomInput): ArenaSessionResponse;
  joinRoom(input: { inviteCode: unknown; preview: true }): ArenaInvitePreview;
  joinRoom(input: JoinRoomInput): ArenaSessionResponse;
  getRoomCatalog(roomId: string, token: string): ArenaCatalogResponse;
  /** With `peek` the reader is not counted as being in the room. */
  getView(roomId: string, token: string, peek?: boolean): ArenaView;
  setReady(roomId: string, token: string, input: { ready: unknown; commandId: unknown }): ArenaView;
  setLoaded(roomId: string, token: string, input: { commandId: unknown }): ArenaView;
  /** With `hover` the choice is only remembered: it is used if the clock runs out. A null cardKey clears it. */
  pick(roomId: string, token: string, input: { cardKey: unknown; form?: unknown; commandId: unknown; expectedRevision?: unknown; hover?: unknown }): ArenaView;
  /** Ban drafts: takes a card away from the rival at any moment. It uses no turn and leaves the clock alone. */
  ban(roomId: string, token: string, input: { cardKey: unknown; commandId: unknown }): ArenaView;
  setCollection(roomId: string, token: string, input: { collection: unknown; commandId: unknown }): ArenaView;
  setSettings(roomId: string, token: string, input: { settings: unknown; commandId: unknown }): ArenaView;
  rematch(roomId: string, token: string, input: { commandId: unknown }): ArenaView;
  /** A finished draft for anyone with its link. A bare room id means the first round finished there. */
  result(id: string): ArenaResult;
  /** This player walked away. Coming back to the room undoes it. */
  leave(roomId: string, token: string): void;
  subscribe(roomId: string, token: string, send: (view: ArenaView) => void, close: () => void): () => void;
  close(): void;
}

export class ArenaError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

const asRecord = (input: unknown): Record<string, unknown> => {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new ArenaError(400, "A JSON object is required", "INVALID_BODY");
  return input as Record<string, unknown>;
};

const requireString = (value: unknown, label: string, max: number) => {
  if (typeof value !== "string") throw new ArenaError(400, `${label} is required`, "INVALID_INPUT");
  const result = value.trim();
  if (!result || result.length > max) throw new ArenaError(400, `${label} must be 1-${max} characters`, "INVALID_INPUT");
  return result;
};

const requireCommandId = (value: unknown) => requireString(value, "commandId", 100);

const optionalTag = (value: unknown) => {
  if (typeof value !== "string") return undefined;
  const tag = value.trim().toUpperCase();
  return /^#[0289PYLQGRJCUV]{3,14}$/.test(tag) ? tag : undefined;
};

const normalizeCode = (value: unknown) => requireString(value, "inviteCode", 16).replace(/[\s-]/g, "").toUpperCase();

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

const payloadHash = (value: unknown) => sha256(JSON.stringify(value));

const otherSeat = (seat: ArenaSeat): ArenaSeat => (seat === "a" ? "b" : "a");

const clone = <T>(value: T): T => structuredClone(value);

const decodeRoom = (json: string): InternalRoom => {
  try {
    const room = JSON.parse(json) as InternalRoom;
    if (
      room.schema !== 2 ||
      typeof room.id !== "string" ||
      typeof room.revision !== "number" ||
      !["waiting", "loading", "drafting", "complete"].includes(room.phase) ||
      !Array.isArray(room.catalogCards) ||
      !Array.isArray(room.events)
    ) {
      throw new Error("invalid room shape");
    }
    // Schema 2 predates whole-draft timers. Preserve those active rooms with
    // their original per-pick behavior instead of silently changing clocks.
    if (room.catalogUpdatedAt === undefined) room.catalogUpdatedAt = new Date(room.createdAt).toISOString();
    if (room.settings.timerMode === undefined) room.settings.timerMode = "per_pick";
    if (room.settings.mirrorMode === undefined) room.settings.mirrorMode = false;
    if (room.sharedOfferQueue === undefined) room.sharedOfferQueue = [];
    if (room.wholeDraftDeadlineAt === undefined) room.wholeDraftDeadlineAt = null;
    // Quad was once stored as a twist.
    if ((room.settings.twist as string | undefined) === "quad") { delete room.settings.twist; Object.assign(room.settings, { offerSize: 4 }); }
    // Before starter persistence, all active Mega rooms used seat A. Preserve
    // their existing sequence; waiting/loading rooms have not consumed a start.
    if (room.megaStarter !== "a" && room.megaStarter !== "b") {
      room.megaStarter = room.settings.mode === "mega" && !room.settings.mirrorMode && !room.settings.blind
        && (room.phase === "drafting" || room.phase === "complete") ? "a" : null;
    }
    // Bans once came before the first pick, taking turns. Those made still count, and the picks begin with the rest in hand.
    if (room.bans?.some((ban) => ban.at === undefined)) room.bans = room.bans.map((ban) => ({ ...ban, at: ban.at ?? room.startedAt ?? 0, revision: ban.revision ?? 0 }));
    if (room.settings.twist === "ban" && room.settings.mode === "mega" && room.phase === "drafting" && room.events.length === 0 && (room.activeSeat !== room.megaStarter || room.pickNumber !== 1)) {
      room.activeSeat = room.megaStarter;
      room.pickNumber = 1;
    }
    return room;
  } catch {
    throw new ArenaError(500, "Stored room state is invalid", "INVALID_ROOM_STATE");
  }
};

const defaultCollection = (): ArenaCollection => ({ cards: null, forms: null, source: "unrestricted" });

const sanitizeCollection = (input: unknown, catalogKeys: ReadonlySet<string>): ArenaCollection => {
  if (input === undefined || input === null) return defaultCollection();
  const value = asRecord(input);
  let cards: string[] | null = null;
  if (value.cards !== undefined && value.cards !== null) {
    if (!Array.isArray(value.cards) || value.cards.length > catalogKeys.size) {
      throw new ArenaError(400, "collection.cards must be null or a bounded card key list", "INVALID_COLLECTION");
    }
    cards = Array.from(new Set(value.cards.map((key) => requireString(key, "collection card key", 100))));
    if (cards.some((key) => !catalogKeys.has(key))) throw new ArenaError(400, "Collection contains an unknown card", "INVALID_COLLECTION");
  }

  let ownedForms: Record<string, ArenaForm[]> | null = null;
  if (value.forms !== undefined && value.forms !== null) {
    const formRecord = asRecord(value.forms);
    if (Object.keys(formRecord).length > catalogKeys.size) throw new ArenaError(400, "collection.forms is too large", "INVALID_COLLECTION");
    ownedForms = {};
    for (const [cardKey, rawForms] of Object.entries(formRecord)) {
      if (!catalogKeys.has(cardKey) || !Array.isArray(rawForms)) throw new ArenaError(400, "Collection contains invalid form ownership", "INVALID_COLLECTION");
      const normalized = Array.from(new Set(rawForms.map((form) => requireString(form, "form", 20)))) as ArenaForm[];
      if (normalized.some((form) => !forms.includes(form))) throw new ArenaError(400, "Collection contains an unknown form", "INVALID_COLLECTION");
      ownedForms[cardKey] = normalized;
    }
  }

  const unrestricted = cards === null && ownedForms === null;
  if (unrestricted) return defaultCollection();
  if (value.source === "api" && value.profile !== undefined) {
    const profile = asRecord(value.profile);
    const tag = requireString(profile.tag, "collection profile tag", 20).toUpperCase();
    const name = requireString(profile.name, "collection profile name", 80);
    const fetchedAt = requireString(profile.fetchedAt, "collection profile fetchedAt", 40);
    if (!/^#[0289PYLQGRJCUV]{3,15}$/.test(tag) || !Number.isFinite(Date.parse(fetchedAt))) {
      throw new ArenaError(400, "Collection contains invalid API profile metadata", "INVALID_COLLECTION");
    }
    return { cards, forms: ownedForms, source: "api", profile: { tag, name, fetchedAt: new Date(fetchedAt).toISOString() } };
  }
  return { cards, forms: ownedForms, source: "manual" };
};

const stringList = (value: unknown, label: string, knownValues: ReadonlySet<string>) => {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > knownValues.size) throw new ArenaError(400, `${label} must be a bounded string list`, "INVALID_SETTINGS");
  const result = Array.from(new Set(value.map((item) => requireString(item, label, 100))));
  if (result.some((item) => !knownValues.has(item))) throw new ArenaError(400, `${label} contains an unknown value`, "INVALID_SETTINGS");
  return result;
};

const cardIdList = (value: unknown, label: string, knownValues: ReadonlySet<number>) => {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > knownValues.size) throw new ArenaError(400, `${label} must be a bounded card id list`, "INVALID_SETTINGS");
  if (value.some((item) => !Number.isSafeInteger(item) || (item as number) <= 0)) {
    throw new ArenaError(400, `${label} must contain positive integer card ids`, "INVALID_SETTINGS");
  }
  const result = Array.from(new Set(value as number[]));
  if (result.some((item) => !knownValues.has(item))) throw new ArenaError(400, `${label} contains an unknown card id`, "INVALID_SETTINGS");
  return result;
};

const optionalSetting = (value: Record<string, unknown>, key: string, base: unknown) =>
  value[key] === null ? undefined : value[key] === undefined ? base : value[key];

const sanitizeSettings = (input: unknown, base: ArenaSettings, catalog: readonly ArenaCard[]): ArenaSettings => {
  const value = input === undefined ? {} : asRecord(input);
  const catalogKeys = new Set(catalog.map((card) => card.key));
  const catalogIds = new Set(catalog.map((card) => card.id));
  const catalogKinds = new Set(catalog.map((card) => card.kind));
  const catalogRarities = new Set(catalog.map((card) => card.rarity));
  const catalogFamilies = new Set(catalog.flatMap((card) => card.families));
  const mode = value.mode ?? base.mode;
  if (mode !== "mega" && mode !== "triple" && mode !== "classic") throw new ArenaError(400, "Unknown arena mode", "INVALID_SETTINGS");
  const mirrorMode = value.mirrorMode ?? base.mirrorMode ?? false;
  if (typeof mirrorMode !== "boolean") throw new ArenaError(400, "mirrorMode must be boolean", "INVALID_SETTINGS");
  const requestedBlind = value.blind ?? base.blind ?? false;
  if (typeof requestedBlind !== "boolean") throw new ArenaError(400, "blind must be boolean", "INVALID_SETTINGS");
  const requestedTwist = value.twist === null ? undefined : value.twist ?? base.twist;
  if (requestedTwist !== undefined && !["quad", "sabotage", "steal", "ban"].includes(requestedTwist as string)) throw new ArenaError(400, "Unknown draft format", "INVALID_SETTINGS");
  // Naming a mode names the whole board, so an offer size left out of it is the usual one.
  const requestedOffer = value.offerSize ?? (value.mode === undefined && value.offerSize === undefined ? base.offerSize : undefined);
  if (requestedOffer !== undefined && requestedOffer !== 3 && requestedOffer !== 4) throw new ArenaError(400, "offerSize must be 3 or 4", "INVALID_SETTINGS");
  const { offerSize, blind = false, twist } = arenaVariant({ mode, mirrorMode, blind: requestedBlind, twist: requestedTwist as string | undefined, offerSize: requestedOffer });
  const modeChanged = (value.mode !== undefined && mode !== base.mode) || (mode === "mega" && blind !== (base.blind ?? false));
  const nativeTimerMode = mode === "mega" && !blind ? "per_pick" : "whole_draft";
  const timerMode = value.timerMode ?? (modeChanged ? nativeTimerMode : base.timerMode ?? nativeTimerMode);
  if (timerMode !== "per_pick" && timerMode !== "whole_draft") throw new ArenaError(400, "Unknown timer mode", "INVALID_SETTINGS");
  const rawPoolSize = value.poolSize ?? base.poolSize;
  if (!Number.isInteger(rawPoolSize) || (rawPoolSize as number) < ARENA_MEGA_MIN_POOL_SIZE || (rawPoolSize as number) > 96) {
    throw new ArenaError(400, "poolSize must be an integer from 16 to 96", "INVALID_SETTINGS");
  }
  const poolSize = Math.max(twist === "ban" && mode === "mega" ? ARENA_BAN_MIN_POOL_SIZE : 0, Math.min(rawPoolSize as number, ARENA_MEGA_MAX_POOL_SIZE));
  const rawPickSeconds = value.pickSeconds ?? (modeChanged ? (mode !== "mega" ? 60 : blind ? ARENA_BLIND_SECONDS : 15) : base.pickSeconds);
  if (!Number.isInteger(rawPickSeconds) || (rawPickSeconds as number) < 1 || (rawPickSeconds as number) > 120) {
    throw new ArenaError(400, "pickSeconds must be an integer from 1 to 120", "INVALID_SETTINGS");
  }
  const requestedSpecialForms = value.specialForms ?? base.specialForms;
  if (typeof requestedSpecialForms !== "boolean") throw new ArenaError(400, "specialForms must be boolean", "INVALID_SETTINGS");
  const requestedGrouping = value.groupedSpecialRounds ?? (modeChanged ? false : base.groupedSpecialRounds ?? false);
  if (typeof requestedGrouping !== "boolean") throw new ArenaError(400, "groupedSpecialRounds must be boolean", "INVALID_SETTINGS");
  const battleMode = requireString(value.battleMode ?? base.battleMode, "battleMode", 80);
  const specialForms = isChaosInfiniteElixirBattleMode(battleMode) ? false : requestedSpecialForms;
  const groupedSpecialRounds = mode === "triple" && specialForms ? requestedGrouping : false;
  const readElixir = (raw: unknown, label: string) => {
    if (raw === undefined) return undefined;
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw > 10) throw new ArenaError(400, `${label} must be from 0 to 10`, "INVALID_SETTINGS");
    return raw;
  };
  const minElixir = readElixir(optionalSetting(value, "minElixir", base.minElixir), "minElixir");
  const maxElixir = readElixir(optionalSetting(value, "maxElixir", base.maxElixir), "maxElixir");
  const rawElixirRanges = optionalSetting(value, "elixirRanges", base.elixirRanges);
  if (rawElixirRanges !== undefined && !isArenaElixirRanges(rawElixirRanges)) {
    throw new ArenaError(400, "elixirRanges must contain at most 32 inclusive ranges from 0 to 10", "INVALID_SETTINGS");
  }
  const elixirRanges = rawElixirRanges as ArenaSettings["elixirRanges"];
  if (minElixir !== undefined && maxElixir !== undefined && minElixir > maxElixir) {
    throw new ArenaError(400, "minElixir cannot exceed maxElixir", "INVALID_SETTINGS");
  }
  const includeCards = stringList(optionalSetting(value, "includeCards", base.includeCards), "includeCards", catalogKeys);
  const excludeCards = stringList(optionalSetting(value, "excludeCards", base.excludeCards), "excludeCards", catalogKeys);
  const includedCardIds = cardIdList(optionalSetting(value, "includedCardIds", base.includedCardIds), "includedCardIds", catalogIds);
  const excludedCardIds = cardIdList(optionalSetting(value, "excludedCardIds", base.excludedCardIds), "excludedCardIds", catalogIds);
  const cardKinds = stringList(optionalSetting(value, "cardKinds", base.cardKinds), "cardKinds", catalogKinds);
  const rarities = stringList(optionalSetting(value, "rarities", base.rarities), "rarities", catalogRarities);
  const families = stringList(optionalSetting(value, "families", base.families), "families", catalogFamilies);
  return {
    mode: mode as ArenaMode,
    poolSize,
    pickSeconds: rawPickSeconds as number,
    timerMode,
    specialForms,
    groupedSpecialRounds,
    mirrorMode,
    ...(offerSize ? { offerSize } : {}),
    ...(blind ? { blind } : {}),
    ...(twist ? { twist } : {}),
    battleMode,
    ...(elixirRanges !== undefined ? { elixirRanges: elixirRanges.map(({ min, max }) => ({ min, max })) } : {
      ...(minElixir === undefined ? {} : { minElixir }),
      ...(maxElixir === undefined ? {} : { maxElixir }),
    }),
    ...(includeCards === undefined ? {} : { includeCards }),
    ...(excludeCards === undefined ? {} : { excludeCards }),
    ...(includedCardIds === undefined ? {} : { includedCardIds }),
    ...(excludedCardIds === undefined ? {} : { excludedCardIds }),
    ...(cardKinds === undefined ? {} : { cardKinds }),
    ...(rarities === undefined ? {} : { rarities }),
    ...(families === undefined ? {} : { families }),
  };
};

const seededShuffle = <T>(values: readonly T[], seed: string): T[] => {
  const bytes = createHash("sha256").update(seed).digest();
  let state = bytes.readUInt32LE(0) || 0x9e3779b9;
  const next = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x1_0000_0000;
  };
  const result = [...values];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(next() * (index + 1));
    [result[index], result[swap]] = [result[swap] as T, result[index] as T];
  }
  return result;
};

const validCatalog = (cards: readonly ArenaCard[]) => {
  const keys = new Set<string>();
  const ids = new Set<number>();
  for (const card of cards) {
    if (!card.key || keys.has(card.key) || !Number.isSafeInteger(card.id) || card.id <= 0 || ids.has(card.id)) {
      throw new Error("Arena catalog cards require unique keys and positive unique ids");
    }
    keys.add(card.key);
    ids.add(card.id);
  }
};

const cardMaps = new WeakMap<ArenaCard[], Map<string, ArenaCard>>();
/** A room's card list never changes, so its index is built once per loaded room. */
const cardMap = (room: InternalRoom) => {
  let map = cardMaps.get(room.catalogCards);
  if (!map) cardMaps.set(room.catalogCards, map = new Map(room.catalogCards.map((card) => [card.key, card])));
  return map;
};
const isMirrorRoom = (room: InternalRoom) => room.settings.mirrorMode === true;
/** Neither seat learns anything of the other's offers or picks before the end. */
const isBlindRoom = (room: InternalRoom) => room.settings.blind === true && room.settings.mode !== "classic" && !isMirrorRoom(room);
/** Both seats draft from their own copy of one board. */
const isBlindMega = (room: InternalRoom) => isBlindRoom(room) && room.settings.mode === "mega";
/** Mega with turns, where a picked card is gone for both. */
const isSnakeRoom = (room: InternalRoom) => room.settings.mode === "mega" && !isMirrorRoom(room) && !isBlindRoom(room);
const isPublicDraft = (room: InternalRoom) => isSnakeRoom(room) || isMirrorRoom(room);
const hasTwist = (room: InternalRoom, twist: ArenaTwist) => room.settings.twist === twist && !isMirrorRoom(room);
/** Each player builds the other's deck. `decks` holds what a seat is building until the last pick, when the two change hands. */
const isSabotageRoom = (room: InternalRoom) => hasTwist(room, "sabotage");
/** A thief has to see what there is to take, so Triple Steal is played with both decks open. */
const isOpenTriple = (room: InternalRoom) => room.settings.mode === "triple" && hasTwist(room, "steal");
const isBanned = (room: InternalRoom, cardKey: string) => room.bans?.some((ban) => ban.cardKey === cardKey) === true;
const bansLeft = (room: InternalRoom, seat: ArenaSeat) => ARENA_BANS_PER_PLAYER - (room.bans?.filter((ban) => ban.seat === seat).length ?? 0);
const offerSizeFor = (room: InternalRoom) => room.settings.offerSize ?? 3;
/** What a seat may still pick from. A banned card stays in the offer, crossed out. */
const liveOffer = (room: InternalRoom, seat: ArenaSeat) => room.bans?.length ? room.currentOffers[seat].filter((key) => !isBanned(room, key)) : room.currentOffers[seat];
/** Everything a round adds beyond the ordinary modes. */
const clearRound = (room: InternalRoom) => { delete room.bans; delete room.turnRevision; delete room.turns; delete room.stole; delete room.hover; };
const totalPicksFor = (settings: ArenaSettings) => settings.mirrorMode
  ? shouldPresetMirrorCard(settings) ? ARENA_MIRROR_PICK_COUNT : deckSize
  : settings.mode === "classic" ? 8 : 16;
const mirrorRoundSchedule = (room: InternalRoom) => room.totalPicks === ARENA_MIRROR_PICK_COUNT
  ? presetMirrorGroupedSchedule
  : groupedTripleSchedule;
const mirrorPickedCount = (deck: readonly ArenaEntry[]) => deck.filter((entry) => !entry.preset).length;

const participantOwnsCard = (room: InternalRoom, seat: ArenaSeat, cardKey: string) => {
  const collection = room.participants[seat]?.collection;
  return !!collection && (collection.cards === null || collection.cards.includes(cardKey));
};

const catalogForms = (card: ArenaCard): ArenaForm[] => {
  const result = new Set<ArenaForm>();
  for (const form of card.forms) result.add(form.key);
  return forms.filter((form) => result.has(form));
};

const lockedFormForRound = (card: ArenaCard, kind: ArenaRoundKind): ArenaForm | null => {
  const available = catalogForms(card);
  // Rounds by form fill all three special slots, which a Champion's Evolution does not leave open.
  if (kind === "evolution") return available.includes("evolution") && !isChampionCard(card) ? "evolution" : null;
  if (kind === "hero_champion") {
    if (available.includes("hero")) return "hero";
    return available.includes("champion") ? "champion" : null;
  }
  return available.includes("base") ? "base" : null;
};

const ownedFormsCache = new WeakMap<ArenaCollection, Map<string, ArenaForm[]>>();
/** Looked up thousands of times per view. A collection is replaced, never edited, and belongs to one room with one card list. */
const ownedForms = (room: InternalRoom, seat: ArenaSeat, card: ArenaCard): ArenaForm[] => {
  // In Sabotage the rival plays this deck, so their cards decide.
  const holder = isSabotageRoom(room) ? otherSeat(seat) : seat;
  const collection = room.participants[holder]?.collection;
  if (!collection) return [];
  let known = ownedFormsCache.get(collection);
  if (!known) ownedFormsCache.set(collection, known = new Map());
  const key = `${room.settings.specialForms ? "" : "base:"}${card.key}`;
  let found = known.get(key);
  if (!found) known.set(key, found = readOwnedForms(room, holder, card));
  return found;
};
const readOwnedForms = (room: InternalRoom, holder: ArenaSeat, card: ArenaCard): ArenaForm[] => {
  if (!participantOwnsCard(room, holder, card.key)) return [];
  const available = catalogForms(card);
  if (!room.settings.specialForms) return available.includes("base") ? ["base"] : [];
  const ownership = room.participants[holder]?.collection.forms;
  if (ownership === null || ownership === undefined) return available;
  const allowed = new Set<ArenaForm>(["base", ...(ownership[card.key] ?? [])]);
  return available.filter((form) => allowed.has(form));
};

const formCounts = (deck: readonly ArenaEntry[], cards: ReadonlyMap<string, ArenaCard>) => {
  let evolution = 0;
  let heroChampion = 0;
  let champion = 0;
  let special = 0;
  for (const entry of deck) {
    special += specialSlotsFor(cards.get(entry.cardKey), entry.form);
    if (entry.form === "evolution") evolution += 1;
    if (entry.form === "hero" || entry.form === "champion") heroChampion += 1;
    if (entry.form === "champion") champion += 1;
  }
  return { evolution, heroChampion, champion, special };
};

type SlotCounts = ReturnType<typeof formCounts>;
const noForms: SlotCounts = { evolution: 0, heroChampion: 0, champion: 0, special: 0 };

const nextCounts = (counts: SlotCounts, card: ArenaCard, form: ArenaForm): SlotCounts | null => {
  const next = { ...counts };
  next.special += specialSlotsFor(card, form);
  if (form === "evolution") next.evolution += 1;
  if (form === "hero" || form === "champion") next.heroChampion += 1;
  if (form === "champion") next.champion += 1;
  if (next.evolution > 2 || next.heroChampion > 2 || next.champion > 1 || next.special > 3) return null;
  return next;
};

const countsKey = (counts: SlotCounts) => `${counts.evolution}${counts.heroChampion}${counts.champion}${counts.special}`;

const baseLegalForms = (room: InternalRoom, seat: ArenaSeat, cardKey: string, deck: readonly ArenaEntry[] = room.decks[seat]) => {
  const cards = cardMap(room);
  const card = cards.get(cardKey);
  if (!card || deck.some((entry) => entry.cardKey === cardKey)) return [];
  const counts = formCounts(deck, cards);
  return ownedForms(room, seat, card).filter((form) => nextCounts(counts, card, form));
};

const formStatesFor = (room: InternalRoom, seat: ArenaSeat, cardKey: string, counts: SlotCounts) => {
  const card = cardMap(room).get(cardKey);
  if (!card) return [];
  const seen = new Set<string>();
  return ownedForms(room, seat, card).flatMap((form) => {
    const next = nextCounts(counts, card, form);
    if (!next) return [];
    const key = countsKey(next);
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ form, counts: next }];
  });
};

const tripleFormStatesFor = (room: InternalRoom, seat: ArenaSeat, cardKey: string, counts: SlotCounts, roundIndex: number) => {
  const states = formStatesFor(room, seat, cardKey, counts);
  if (!room.settings.groupedSpecialRounds) return states;
  const kind = groupedTripleSchedule[roundIndex];
  const card = cardMap(room).get(cardKey);
  if (!kind || !card) return [];
  const locked = lockedFormForRound(card, kind);
  return locked ? states.filter((state) => state.form === locked) : [];
};

const commonOwnedForms = (room: InternalRoom, card: ArenaCard): ArenaForm[] => {
  const guestForms = new Set(ownedForms(room, "b", card));
  return ownedForms(room, "a", card).filter((form) => guestForms.has(form));
};

const mirrorLockedFormForRound = (room: InternalRoom, card: ArenaCard, kind: ArenaRoundKind): ArenaForm | null => {
  const available = commonOwnedForms(room, card);
  if (kind === "evolution") return available.includes("evolution") && !isChampionCard(card) ? "evolution" : null;
  if (kind === "hero_champion") {
    if (available.includes("hero")) return "hero";
    return available.includes("champion") ? "champion" : null;
  }
  return available.includes("base") ? "base" : null;
};

const mirrorFormStatesFor = (room: InternalRoom, cardKey: string, counts: SlotCounts, roundIndex: number) => {
  const card = cardMap(room).get(cardKey);
  if (!card) return [];
  const grouped = room.settings.mode === "triple" && room.settings.groupedSpecialRounds;
  const roundKind = grouped ? mirrorRoundSchedule(room)[roundIndex] : undefined;
  if (grouped && !roundKind) return [];
  const locked = roundKind ? mirrorLockedFormForRound(room, card, roundKind) : null;
  const seen = new Set<string>();
  return commonOwnedForms(room, card).flatMap((form) => {
    if (grouped && form !== locked) return [];
    const next = nextCounts(counts, card, form);
    if (!next) return [];
    const key = `${form}:${countsKey(next)}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ form, counts: next }];
  });
};

const mirrorDeck = (room: InternalRoom) => {
  const left = room.decks.a;
  const right = room.decks.b;
  if (left.length !== right.length || left.some((entry, index) => JSON.stringify(entry) !== JSON.stringify(right[index]))) {
    throw new ArenaError(409, "Mirror room decks are no longer identical", "INVALID_MIRROR_STATE");
  }
  return left;
};

const findMirrorCompletion = (
  room: InternalRoom,
  deck: readonly ArenaEntry[],
  availableKeys: readonly string[],
): string[] | null => {
  const needed = deckSize - deck.length;
  if (needed < 0) return null;
  if (needed === 0) return [];
  const used = new Set(deck.map((entry) => entry.cardKey));
  const candidates = Array.from(new Set(availableKeys)).filter((key) => !used.has(key));
  if (candidates.length < needed) return null;
  const completedPicks = mirrorPickedCount(deck);
  const failed = new Set<string>();
  const walk = (index: number, remaining: number, counts: SlotCounts): string[] | null => {
    if (remaining === 0) return [];
    if (candidates.length - index < remaining) return null;
    const memo = `${index}|${remaining}|${countsKey(counts)}`;
    if (failed.has(memo)) return null;
    const cardKey = candidates[index] as string;
    for (const state of mirrorFormStatesFor(room, cardKey, counts, completedPicks + (needed - remaining))) {
      const tail = walk(index + 1, remaining - 1, state.counts);
      if (tail) return [cardKey, ...tail];
    }
    const skipped = walk(index + 1, remaining, counts);
    if (skipped) return skipped;
    failed.add(memo);
    return null;
  };
  return walk(0, needed, formCounts(deck, cardMap(room)));
};

const mirrorOffersCanComplete = (room: InternalRoom, deck: readonly ArenaEntry[], offers: readonly (readonly string[])[]) => {
  if (deck.length + offers.length !== deckSize) return false;
  const completedPicks = mirrorPickedCount(deck);
  const used = new Set(deck.map((entry) => entry.cardKey));
  const failed = new Set<string>();
  const walk = (index: number, counts: SlotCounts): boolean => {
    if (index === offers.length) return true;
    const memo = `${index}|${countsKey(counts)}`;
    if (failed.has(memo)) return false;
    for (const cardKey of offers[index] ?? []) {
      if (used.has(cardKey)) continue;
      used.add(cardKey);
      for (const state of mirrorFormStatesFor(room, cardKey, counts, completedPicks + index)) {
        if (walk(index + 1, state.counts)) {
          used.delete(cardKey);
          return true;
        }
      }
      used.delete(cardKey);
    }
    failed.add(memo);
    return false;
  };
  return walk(0, formCounts(deck, cardMap(room)));
};

interface CompletionAllocation {
  a: string[];
  b: string[];
}

/** Exact form-aware allocation. It returns the card identities that witness feasibility. */
const findCompletionAllocation = (
  room: InternalRoom,
  decks: Record<ArenaSeat, ArenaEntry[]>,
  availableKeys: readonly string[],
  needA = deckSize - decks.a.length,
  needB = deckSize - decks.b.length,
): CompletionAllocation | null => {
  if (needA < 0 || needB < 0) return null;
  const used = new Set([...decks.a, ...decks.b].map((entry) => entry.cardKey));
  const unique = Array.from(new Set(availableKeys)).filter(
    (key) => !used.has(key),
  );
  const initialA = formCounts(decks.a, cardMap(room));
  const initialB = formCounts(decks.b, cardMap(room));
  const forA = unique.filter((key) => formStatesFor(room, "a", key, initialA).length > 0);
  const forB = unique.filter((key) => formStatesFor(room, "b", key, initialB).length > 0);
  if (forA.length < needA || forB.length < needB) return null;
  const union = new Set([...forA, ...forB]);
  if (union.size < needA + needB) return null;
  const setA = new Set(forA);
  const setB = new Set(forB);
  const candidates = unique
    .filter((key) => union.has(key))
    .map((key, index) => ({ key, index, seats: Number(setA.has(key)) + Number(setB.has(key)) }))
    .sort((left, right) => left.seats - right.seats || left.index - right.index)
    .map(({ key }) => key);
  const failed = new Set<string>();
  const walk = (
    index: number,
    aNeeded: number,
    bNeeded: number,
    countsA: SlotCounts,
    countsB: SlotCounts,
  ): CompletionAllocation | null => {
    if (aNeeded === 0 && bNeeded === 0) return { a: [], b: [] };
    if (candidates.length - index < aNeeded + bNeeded) return null;
    const memo = `${index}|${aNeeded}|${bNeeded}|${countsKey(countsA)}|${countsKey(countsB)}`;
    if (failed.has(memo)) return null;
    const cardKey = candidates[index] as string;
    if (aNeeded > 0) {
      for (const state of formStatesFor(room, "a", cardKey, countsA)) {
        const tail = walk(index + 1, aNeeded - 1, bNeeded, state.counts, countsB);
        if (tail) return { a: [cardKey, ...tail.a], b: tail.b };
      }
    }
    if (bNeeded > 0) {
      for (const state of formStatesFor(room, "b", cardKey, countsB)) {
        const tail = walk(index + 1, aNeeded, bNeeded - 1, countsA, state.counts);
        if (tail) return { a: tail.a, b: [cardKey, ...tail.b] };
      }
    }
    const skipped = walk(index + 1, aNeeded, bNeeded, countsA, countsB);
    if (skipped) return skipped;
    failed.add(memo);
    return null;
  };
  return walk(0, needA, needB, initialA, initialB);
};

/** Plain cards take no special slot, so enough of them that every open seat may use always finish the decks. */
const plainCardsSuffice = (room: InternalRoom, openSeats: readonly ArenaSeat[], used: readonly ArenaEntry[], availableKeys: readonly string[], needed: number) => {
  const cards = cardMap(room); const taken = new Set(used.map((entry) => entry.cardKey)); let left = needed;
  for (const key of availableKeys) {
    if (left <= 0) break;
    const card = cards.get(key);
    if (card && !taken.has(key) && openSeats.every((seat) => ownedForms(room, seat, card).includes("base"))) left -= 1;
  }
  return left <= 0;
};

const canComplete = (room: InternalRoom, decks: Record<ArenaSeat, ArenaEntry[]>, availableKeys: readonly string[]) =>
  plainCardsSuffice(room, seats, [...decks.a, ...decks.b], availableKeys, deckSize * 2 - decks.a.length - decks.b.length)
  || findCompletionAllocation(room, decks, availableKeys) !== null;

const filteredCatalogKeys = (room: InternalRoom) => {
  return filterArenaCards(room.catalogCards, room.settings).map((card) => card.key);
};

const allocateOfferCards = (room: InternalRoom, shuffled: readonly string[], quota: number): CompletionAllocation | null => {
  const emptyCounts = noForms;
  const forA = shuffled.filter((key) => formStatesFor(room, "a", key, emptyCounts).length > 0);
  const forB = shuffled.filter((key) => formStatesFor(room, "b", key, emptyCounts).length > 0);
  const setA = new Set(forA);
  const setB = new Set(forB);
  const hasBase = (seat: ArenaSeat, key: string) => {
    const card = cardMap(room).get(key);
    return !!card && ownedForms(room, seat, card).includes("base");
  };
  const onlyA = shuffled.filter((key) => setA.has(key) && !setB.has(key)).sort((left, right) => Number(hasBase("a", right)) - Number(hasBase("a", left)));
  const onlyB = shuffled.filter((key) => setB.has(key) && !setA.has(key)).sort((left, right) => Number(hasBase("b", right)) - Number(hasBase("b", left)));
  const both = shuffled.filter((key) => setA.has(key) && setB.has(key));
  const aOverlap = Math.max(0, quota - onlyA.length);
  const bOverlap = Math.max(0, quota - onlyB.length);
  if (forA.length < quota || forB.length < quota || aOverlap + bOverlap > both.length) return null;
  const bothForA = [...both].sort((left, right) => Number(hasBase("a", right)) - Number(hasBase("a", left)));
  const chosenAOverlap = bothForA.slice(0, aOverlap);
  const usedByA = new Set(chosenAOverlap);
  const bothForB = both.filter((key) => !usedByA.has(key)).sort((left, right) => Number(hasBase("b", right)) - Number(hasBase("b", left)));
  return {
    a: [...onlyA.slice(0, quota - aOverlap), ...chosenAOverlap],
    b: [...onlyB.slice(0, quota - bOverlap), ...bothForB.slice(0, bOverlap)],
  };
};

interface GroupedTripleSlot {
  id: number;
  seat: ArenaSeat;
  roundIndex: number;
  position: number;
  kind: ArenaRoundKind;
  candidates: string[];
}

/** Exact bipartite allocation of unique cards into both locked Triple schedules. */
const groupedTripleOffers = (room: InternalRoom, shuffled: readonly string[]): Record<ArenaSeat, string[][]> | null => {
  const cards = cardMap(room);
  const slots: GroupedTripleSlot[] = [];
  for (const seat of seats) {
    for (let roundIndex = 0; roundIndex < groupedTripleSchedule.length; roundIndex += 1) {
      const kind = groupedTripleSchedule[roundIndex] as ArenaRoundKind;
      for (let position = 0; position < offerSizeFor(room); position += 1) {
        const candidates = shuffled.filter((cardKey) => {
          const card = cards.get(cardKey);
          if (!card) return false;
          const locked = lockedFormForRound(card, kind);
          return locked !== null && ownedForms(room, seat, card).includes(locked);
        });
        slots.push({ id: slots.length, seat, roundIndex, position, kind, candidates });
      }
    }
  }
  if (slots.some((slot) => slot.candidates.length === 0)) return null;
  const cardToSlot = new Map<string, number>();
  const slotToCard = new Map<number, string>();
  const byId = new Map(slots.map((slot) => [slot.id, slot]));
  const assign = (slotId: number, seenCards: Set<string>): boolean => {
    const slot = byId.get(slotId);
    if (!slot) return false;
    for (const cardKey of slot.candidates) {
      if (seenCards.has(cardKey)) continue;
      seenCards.add(cardKey);
      const previousSlot = cardToSlot.get(cardKey);
      if (previousSlot === undefined || assign(previousSlot, seenCards)) {
        cardToSlot.set(cardKey, slotId);
        slotToCard.set(slotId, cardKey);
        return true;
      }
    }
    return false;
  };
  const constrainedFirst = [...slots].sort((left, right) => left.candidates.length - right.candidates.length || left.id - right.id);
  for (const slot of constrainedFirst) if (!assign(slot.id, new Set())) return null;
  const offers: Record<ArenaSeat, string[][]> = {
    a: groupedTripleSchedule.map(() => []),
    b: groupedTripleSchedule.map(() => []),
  };
  for (const slot of slots) {
    const cardKey = slotToCard.get(slot.id);
    if (!cardKey) return null;
    offers[slot.seat][slot.roundIndex]![slot.position] = cardKey;
  }
  return offers;
};

interface GroupedMirrorSlot {
  id: number;
  roundIndex: number;
  position: number;
  candidates: string[];
}

/** Exact allocation of unique, commonly owned cards into the shared locked Triple schedule. */
const groupedMirrorOffers = (room: InternalRoom, shuffled: readonly string[]): string[][] | null => {
  const cards = cardMap(room);
  const schedule = mirrorRoundSchedule(room);
  const slots: GroupedMirrorSlot[] = [];
  for (let roundIndex = 0; roundIndex < schedule.length; roundIndex += 1) {
    const kind = schedule[roundIndex] as ArenaRoundKind;
    for (let position = 0; position < offerSizeFor(room); position += 1) {
      const candidates = shuffled.filter((cardKey) => {
        const card = cards.get(cardKey);
        return !!card && mirrorLockedFormForRound(room, card, kind) !== null;
      });
      slots.push({ id: slots.length, roundIndex, position, candidates });
    }
  }
  if (slots.some((slot) => slot.candidates.length === 0)) return null;
  const cardToSlot = new Map<string, number>();
  const slotToCard = new Map<number, string>();
  const byId = new Map(slots.map((slot) => [slot.id, slot]));
  const assign = (slotId: number, seenCards: Set<string>): boolean => {
    const slot = byId.get(slotId);
    if (!slot) return false;
    for (const cardKey of slot.candidates) {
      if (seenCards.has(cardKey)) continue;
      seenCards.add(cardKey);
      const previous = cardToSlot.get(cardKey);
      if (previous === undefined || assign(previous, seenCards)) {
        cardToSlot.set(cardKey, slotId);
        slotToCard.set(slotId, cardKey);
        return true;
      }
    }
    return false;
  };
  for (const slot of [...slots].sort((left, right) => left.candidates.length - right.candidates.length || left.id - right.id)) {
    if (!assign(slot.id, new Set())) return null;
  }
  const offers = schedule.map(() => [] as string[]);
  for (const slot of slots) {
    const cardKey = slotToCard.get(slot.id);
    if (!cardKey) return null;
    offers[slot.roundIndex]![slot.position] = cardKey;
  }
  return mirrorOffersCanComplete(room, room.decks.a, offers) ? offers : null;
};

const normalMirrorOffers = (room: InternalRoom, shuffled: readonly string[], offerSize: number): string[][] | null => {
  const emptyCounts = noForms;
  const commonKeys = shuffled.filter((key) => mirrorFormStatesFor(room, key, emptyCounts, 0).length > 0);
  const pickCount = deckSize - room.decks.a.length;
  const offerCardCount = pickCount * offerSize;
  if (commonKeys.length < offerCardCount) return null;
  const witness = findMirrorCompletion(room, room.decks.a, commonKeys);
  if (!witness || witness.length !== pickCount) return null;
  const witnessSet = new Set(witness);
  const fillers = commonKeys.filter((key) => !witnessSet.has(key)).slice(0, offerCardCount - pickCount);
  if (fillers.length !== offerCardCount - pickCount) return null;
  const offers = witness.map((cardKey, roundIndex) => seededShuffle(
    [cardKey, ...fillers.slice(roundIndex * (offerSize - 1), (roundIndex + 1) * (offerSize - 1))],
    `${room.seed}:${room.round}:mirror-offer:${roundIndex}`,
  ));
  return mirrorOffersCanComplete(room, room.decks.a, offers) ? offers : null;
};

const megaPickOrderFor = (starter: ArenaSeat): ArenaSeat[] =>
  megaPickOrder.map((canonicalSeat) => canonicalSeat === "a" ? starter : otherSeat(starter));

const availableAfterMegaPick = (room: InternalRoom, cardKey: string) =>
  room.boardKeys.filter((key) => key !== cardKey && !room.selected[key] && !isBanned(room, key));

/** Whether this card sits in the rival's deck and this seat may still take it. A stolen card stays where it is. */
const canSteal = (room: InternalRoom, seat: ArenaSeat, cardKey: string) => hasTwist(room, "steal") && !room.stole?.includes(seat)
  && room.decks[otherSeat(seat)].some((entry) => entry.cardKey === cardKey && !entry.stolen);

/** Whether a seat can finish a legal deck alone from this board. The other seat's picks do not matter and are not looked at. */
const canCompleteAlone = (room: InternalRoom, seat: ArenaSeat, deck: ArenaEntry[], board: readonly string[]) =>
  plainCardsSuffice(room, [seat], deck, board, deckSize - deck.length)
  || findCompletionAllocation(room, { a: [], b: [], [seat]: deck }, board, seat === "a" ? deckSize - deck.length : 0, seat === "b" ? deckSize - deck.length : 0) !== null;

const legalMegaForms = (room: InternalRoom, seat: ArenaSeat, cardKey: string) => {
  if (isBlindMega(room)) {
    return baseLegalForms(room, seat, cardKey).filter((form) => canCompleteAlone(room, seat, [...room.decks[seat], { cardKey, form, pickedBy: seat }], room.boardKeys));
  }
  if (isBanned(room, cardKey)) return [];
  const stealing = room.selected[cardKey] !== undefined;
  if (stealing && !canSteal(room, seat, cardKey)) return [];
  return baseLegalForms(room, seat, cardKey).filter((form) => {
    const decks = { a: [...room.decks.a], b: [...room.decks.b] };
    if (stealing) decks[otherSeat(seat)] = decks[otherSeat(seat)].filter((entry) => entry.cardKey !== cardKey);
    decks[seat].push({ cardKey, form, pickedBy: seat });
    return canComplete(room, decks, availableAfterMegaPick(room, cardKey));
  });
};

const tripleLaneCanComplete = (room: InternalRoom, seat: ArenaSeat, deck: readonly ArenaEntry[], offers: readonly string[][]) => {
  if (deck.length + offers.length !== deckSize) return false;
  const failed = new Set<string>();
  const walk = (index: number, counts: SlotCounts): boolean => {
    if (index === offers.length) return true;
    const memo = `${index}|${countsKey(counts)}`;
    if (failed.has(memo)) return false;
    for (const cardKey of offers[index] ?? []) {
      for (const state of tripleFormStatesFor(room, seat, cardKey, counts, deck.length + index)) {
        if (walk(index + 1, state.counts)) return true;
      }
    }
    failed.add(memo);
    return false;
  };
  return walk(0, formCounts(deck, cardMap(room)));
};

const legalOfferForms = (room: InternalRoom, seat: ArenaSeat, cardKey: string, held: readonly ArenaEntry[] = room.decks[seat]) => {
  const kind = room.settings.groupedSpecialRounds ? groupedTripleSchedule[held.length] : undefined;
  const card = cardMap(room).get(cardKey);
  const locked = kind && card ? lockedFormForRound(card, kind) : null;
  return baseLegalForms(room, seat, cardKey, held).filter((form) => (!kind || form === locked)
    && tripleLaneCanComplete(room, seat, [...held, { cardKey, form, pickedBy: seat }], room.offerQueues[seat]));
};

/** Every offer a seat has still to pick from, the open one first. */
const offersLeft = (room: InternalRoom, seat: ArenaSeat) => [...(room.currentOffers[seat].length ? [liveOffer(room, seat)] : []), ...room.offerQueues[seat]];

/** The ways a Triple thief's offer can fill the gap they leave in the rival's deck. */
function* stealTrades(room: InternalRoom, seat: ArenaSeat, cardKey: string): Generator<{ entry: ArenaEntry; deck: ArenaEntry[] }> {
  const victim = otherSeat(seat); const held = room.decks[victim]; const rest = held.filter((entry) => entry.cardKey !== cardKey); const lane = offersLeft(room, victim);
  for (const given of room.currentOffers[seat]) {
    for (const form of baseLegalForms(room, victim, given, rest)) {
      const entry: ArenaEntry = { cardKey: given, form, pickedBy: seat, received: true };
      const deck = held.map((item) => item.cardKey === cardKey ? entry : item);
      if (tripleLaneCanComplete(room, victim, deck, lane)) yield { entry, deck };
    }
  }
}

/** The card and form that serve the rival best, but never one that shuts a choice they are looking at right now. */
const bestTrade = (room: InternalRoom, seat: ArenaSeat, cardKey: string) => {
  const cards = cardMap(room); const victim = otherSeat(seat); const offer = room.currentOffers[victim];
  const rest = room.decks[victim].flatMap((entry) => entry.cardKey === cardKey ? [] : cards.get(entry.cardKey) ?? []);
  const open = offer.flatMap((key) => legalOfferForms(room, victim, key).map((form) => ({ key, form })));
  return [...stealTrades(room, seat, cardKey)]
    .map((trade) => ({ ...trade, score: automaticPickScore(cards.get(trade.entry.cardKey)!, trade.entry.form, rest) - open.filter(({ key, form }) => !legalOfferForms(room, victim, key, trade.deck).includes(form)).length * 1_000 }))
    .sort((left, right) => right.score - left.score)[0] ?? null;
};

const legalTripleForms = (room: InternalRoom, seat: ArenaSeat, cardKey: string) => {
  if (isBanned(room, cardKey)) return [];
  if (!room.currentOffers[seat].includes(cardKey) && (!canSteal(room, seat, cardKey) || stealTrades(room, seat, cardKey).next().done)) return [];
  return legalOfferForms(room, seat, cardKey);
};

/** Whether this seat may ban this card now. On a shared board that is any card still there; in Triple one card of the rival's open offer. */
const canBan = (room: InternalRoom, seat: ArenaSeat, cardKey: string) => {
  if (!hasTwist(room, "ban") || room.phase !== "drafting" || bansLeft(room, seat) <= 0 || isBanned(room, cardKey)) return false;
  if (room.settings.mode === "mega") return room.boardKeys.includes(cardKey) && !room.selected[cardKey] && canComplete(room, room.decks, availableAfterMegaPick(room, cardKey));
  const rival = otherSeat(seat); const offer = room.currentOffers[rival];
  return offer.length > 2 && offer.includes(cardKey) && !offer.some((key) => isBanned(room, key))
    && tripleLaneCanComplete(room, rival, room.decks[rival], [offer.filter((key) => key !== cardKey), ...room.offerQueues[rival]]);
};

const legalMirrorForms = (room: InternalRoom, cardKey: string) => {
  const deck = mirrorDeck(room);
  if (deck.some((entry) => entry.cardKey === cardKey) || room.selected[cardKey]) return [];
  return mirrorFormStatesFor(room, cardKey, formCounts(deck, cardMap(room)), mirrorPickedCount(deck)).flatMap((state) => {
    const nextDeck = [...deck, { cardKey, form: state.form, pickedBy: room.activeSeat ?? "a" } satisfies ArenaEntry];
    const completable = room.settings.mode === "mega"
      ? findMirrorCompletion(room, nextDeck, availableAfterMegaPick(room, cardKey)) !== null
      : mirrorOffersCanComplete(room, nextDeck, room.sharedOfferQueue);
    return completable ? [state.form] : [];
  });
};

interface ClassicDirection {
  selectedForms: ArenaForm[];
  receivedBySelectedForm: Map<ArenaForm, ArenaForm>;
}

interface ClassicDecision {
  picker: ArenaSeat;
  offer: string[];
}

const unresolvedClassicDecisions = (room: InternalRoom, excludeCurrent?: ArenaSeat): ClassicDecision[] =>
  seats.flatMap((seat) => [
    ...(seat !== excludeCurrent && room.currentOffers[seat].length ? [{ picker: seat, offer: room.currentOffers[seat] }] : []),
    ...room.offerQueues[seat].map((offer) => ({ picker: seat, offer })),
  ]);

const classicCanComplete = (room: InternalRoom, decks: Record<ArenaSeat, ArenaEntry[]>, decisions: readonly ClassicDecision[]) => {
  if (decks.a.length + decisions.length !== deckSize || decks.b.length + decisions.length !== deckSize) return false;
  const failed = new Set<string>();
  const walk = (index: number, countsA: SlotCounts, countsB: SlotCounts): boolean => {
    if (index === decisions.length) return true;
    const memo = `${index}|${countsKey(countsA)}|${countsKey(countsB)}`;
    if (failed.has(memo)) return false;
    const decision = decisions[index] as ClassicDecision;
    const [first, second] = decision.offer;
    if (!first || !second) return false;
    for (const [selectedKey, receivedKey] of [[first, second], [second, first]] as const) {
      const opponent = otherSeat(decision.picker);
      const pickerCounts = decision.picker === "a" ? countsA : countsB;
      const opponentCounts = opponent === "a" ? countsA : countsB;
      for (const selected of formStatesFor(room, decision.picker, selectedKey, pickerCounts)) {
        for (const received of formStatesFor(room, opponent, receivedKey, opponentCounts)) {
          const nextA = decision.picker === "a" ? selected.counts : received.counts;
          const nextB = decision.picker === "b" ? selected.counts : received.counts;
          if (walk(index + 1, nextA, nextB)) return true;
        }
      }
    }
    failed.add(memo);
    return false;
  };
  return walk(0, formCounts(decks.a, cardMap(room)), formCounts(decks.b, cardMap(room)));
};

const classicDirection = (room: InternalRoom, picker: ArenaSeat, selectedKey: string, receivedKey: string): ClassicDirection => {
  const opponent = otherSeat(picker);
  const selectedForms: ArenaForm[] = [];
  const receivedBySelectedForm = new Map<ArenaForm, ArenaForm>();
  for (const selectedForm of baseLegalForms(room, picker, selectedKey)) {
    for (const receivedForm of baseLegalForms(room, opponent, receivedKey)) {
      const decks = { a: [...room.decks.a], b: [...room.decks.b] };
      decks[picker].push({ cardKey: selectedKey, form: selectedForm, pickedBy: picker });
      decks[opponent].push({ cardKey: receivedKey, form: receivedForm, pickedBy: picker, received: true });
      if (classicCanComplete(room, decks, unresolvedClassicDecisions(room, picker))) {
        selectedForms.push(selectedForm);
        receivedBySelectedForm.set(selectedForm, receivedForm);
        break;
      }
    }
  }
  return { selectedForms, receivedBySelectedForm };
};

const dealRoundRobin = (keys: readonly string[], offerCount: number, offerSize: number) => {
  const offers = Array.from({ length: offerCount }, () => [] as string[]);
  keys.forEach((key, index) => offers[index % offerCount]?.push(key));
  if (offers.some((offer) => offer.length !== offerSize)) throw new ArenaError(409, "Private offer deal is incomplete", "POOL_INFEASIBLE");
  return offers;
};

const nicheCards = new Set(["elixir-collector", "mirror", "clone", "rage", "heal-spirit"]);

/** How much a card and form help this deck: missing roles first, then curve, then an open special slot. */
export const automaticPickScore = (card: ArenaCard, form: ArenaForm, deck: readonly ArenaCard[]): number => {
  const have = (test: (item: ArenaCard) => boolean) => deck.filter(test).length;
  const airDefence = (item: ArenaCard) => item.kind !== "spell" && item.families.includes("anti-air");
  const urgency = 1 + deck.length / 10;
  let score = 0;
  if (winConditions.has(card.key)) score += [30 * urgency, 0, -16][Math.min(2, have((item) => winConditions.has(item.key)))]!;
  if (smallSpells.has(card.key)) score += [20 * urgency, -8, -24][Math.min(2, have((item) => smallSpells.has(item.key)))]!;
  if (bigSpells.has(card.key)) score += have((item) => bigSpells.has(item.key)) ? -16 : 16 * urgency;
  if (airDefence(card)) score += [16 * urgency, 9, 3, 0][Math.min(3, have(airDefence))]!;
  if (card.kind === "building" && !winConditions.has(card.key)) score += have((item) => item.kind === "building") ? -14 : 12 * urgency;
  if (nicheCards.has(card.key)) score -= 24;
  if (isFixedArenaElixirCost(card.elixir)) {
    const costs = [...deck.map((item) => item.elixir).filter(isFixedArenaElixirCost), card.elixir];
    const average = costs.reduce((sum, cost) => sum + cost, 0) / costs.length;
    score -= Math.abs(average - 3.6) * 1.5 * costs.length;
    if (card.elixir <= 2 && !have((item) => isFixedArenaElixirCost(item.elixir) && item.elixir <= 2)) score += 8;
  }
  return score + (form === "base" ? 0 : 12);
};

const seededUnit = (seed: string) => createHash("sha256").update(seed).digest().readUInt32LE(0) / 0x1_0000_0000;

const seatPickCount = (room: InternalRoom, seat: ArenaSeat) => room.events.filter((event) => event.seat === seat).length;

/** A Sabotage draft ends with each deck going to the player it was built for. */
const handOver = (room: InternalRoom) => {
  if (!isSabotageRoom(room)) return;
  const handed = (seat: ArenaSeat) => room.decks[otherSeat(seat)].map((entry) => ({ ...entry, received: true }));
  room.decks = { a: handed("a"), b: handed("b") };
};

const completePrivateIfDone = (room: InternalRoom) => {
  const target = room.settings.mode === "classic" ? 4 : 8;
  if (seats.every((seat) => seatPickCount(room, seat) >= target)) {
    room.phase = "complete";
    handOver(room);
    room.currentOffers = { a: [], b: [] };
    room.interactiveAtBySeat = { a: null, b: null };
    room.deadlineAtBySeat = { a: null, b: null };
    room.wholeDraftDeadlineAt = null;
    return true;
  }
  return false;
};

const deadlineFor = (room: InternalRoom, interactiveAt: number) =>
  room.settings.timerMode === "whole_draft"
    ? room.wholeDraftDeadlineAt
    : interactiveAt + room.settings.pickSeconds * 1_000;

const advanceSeat = (room: InternalRoom, seat: ArenaSeat, now: number, presentationDelayMs: number) => {
  if (completePrivateIfDone(room)) return;
  const target = room.settings.mode === "classic" ? 4 : 8;
  if (seatPickCount(room, seat) >= target) {
    room.currentOffers[seat] = [];
    room.interactiveAtBySeat[seat] = null;
    room.deadlineAtBySeat[seat] = null;
    return;
  }
  const offer = isBlindMega(room) ? room.boardKeys : room.offerQueues[seat].shift();
  if (!offer) throw new ArenaError(409, "Private offer queue ended early", "INVALID_STATE");
  room.currentOffers[seat] = offer;
  room.offerRevision[seat] = room.revision;
  room.interactiveAtBySeat[seat] = now + presentationDelayMs;
  room.deadlineAtBySeat[seat] = deadlineFor(room, room.interactiveAtBySeat[seat]!);
};

const preparePrivateLanes = (room: InternalRoom) => {
  room.activeSeat = null;
  room.interactiveAt = null;
  room.deadlineAt = null;
  for (const seat of seats) {
    const offer = isBlindMega(room) ? [...room.boardKeys] : room.offerQueues[seat].shift();
    if (!offer) throw new ArenaError(409, "Private offer queue ended early", "INVALID_STATE");
    room.currentOffers[seat] = offer;
    room.interactiveAtBySeat[seat] = null;
    room.deadlineAtBySeat[seat] = null;
  }
};

const activatePreparedDraft = (room: InternalRoom, now: number, initialDealMs: number) => {
  room.phase = "drafting";
  room.startedAt = now;
  room.loadDeadlineAt = null;
  room.wholeDraftDeadlineAt = room.settings.timerMode === "whole_draft"
    ? now + initialDealMs + room.settings.pickSeconds * 1_000
    : null;
  if (isMirrorRoom(room)) {
    room.activeSeat = mirrorPickOrder[0] as ArenaSeat;
    room.pickNumber = 1;
    room.interactiveAt = now + initialDealMs;
    room.deadlineAt = deadlineFor(room, room.interactiveAt);
    return;
  }
  if (isSnakeRoom(room)) {
    advanceMega(room, now, initialDealMs);
    return;
  }
  for (const seat of seats) {
    room.offerRevision[seat] = room.revision + 1;
    room.interactiveAtBySeat[seat] = now + initialDealMs;
    room.deadlineAtBySeat[seat] = deadlineFor(room, room.interactiveAtBySeat[seat]!);
  }
};

const advanceMirror = (room: InternalRoom, now: number, presentationDelayMs: number) => {
  if (room.events.length >= room.totalPicks) {
    room.phase = "complete";
    room.activeSeat = null;
    room.pickNumber = room.totalPicks;
    room.interactiveAt = null;
    room.deadlineAt = null;
    room.wholeDraftDeadlineAt = null;
    return;
  }
  if (room.settings.mode !== "mega") {
    const offer = room.sharedOfferQueue.shift();
    if (!offer) throw new ArenaError(409, "Shared offer queue ended early", "INVALID_MIRROR_STATE");
    room.boardKeys = offer;
  }
  const nextSeat = mirrorPickOrder[room.events.length];
  if (!nextSeat) throw new ArenaError(409, "Mirror pick order ended early", "INVALID_MIRROR_STATE");
  room.activeSeat = nextSeat;
  room.pickNumber = room.events.length + 1;
  room.interactiveAt = now + presentationDelayMs;
  room.deadlineAt = deadlineFor(room, room.interactiveAt);
};

const megaTurns = (room: InternalRoom) => room.turns ?? megaPickOrderFor(room.megaStarter ?? "a");
/** Who still has a turn, the current one first. */
const nextSeatsFor = (room: InternalRoom) => megaTurns(room).slice(room.events.length);

const advanceMega = (room: InternalRoom, now: number, presentationDelayMs: number) => {
  const order = megaTurns(room);
  room.totalPicks = order.length;
  if (room.events.length >= order.length) {
    room.phase = "complete";
    handOver(room);
    room.activeSeat = null;
    room.pickNumber = room.totalPicks;
    room.interactiveAt = null;
    room.deadlineAt = null;
    room.wholeDraftDeadlineAt = null;
    return;
  }
  room.turnRevision = room.revision;
  room.activeSeat = order[room.events.length] as ArenaSeat;
  room.pickNumber = room.events.length + 1;
  room.interactiveAt = now + presentationDelayMs;
  room.deadlineAt = deadlineFor(room, room.interactiveAt);
};

const prepareDraft = (room: InternalRoom, now: number, loadingTimeoutMs: number) => {
  const filtered = filteredCatalogKeys(room).filter((key) => !isMirrorRoom(room) || key !== ARENA_MIRROR_CARD_KEY);
  const shuffled = seededShuffle(filtered, `${room.seed}:${room.round}:${room.settings.mode}`);
  clearRound(room);
  room.decks = { a: [], b: [] };
  room.events = [];
  room.selected = {};
  room.currentOffers = { a: [], b: [] };
  room.offerQueues = { a: [], b: [] };
  room.sharedOfferQueue = [];
  room.offerRevision = { a: room.revision + 1, b: room.revision + 1 };
  room.interactiveAtBySeat = { a: null, b: null };
  room.deadlineAtBySeat = { a: null, b: null };
  room.totalPicks = totalPicksFor(room.settings);
  room.startedAt = null;
  room.phase = "loading";
  room.loadDeadlineAt = now + loadingTimeoutMs;
  room.activeSeat = null;
  room.pickNumber = 0;
  room.interactiveAt = null;
  room.deadlineAt = null;
  room.wholeDraftDeadlineAt = null;
  for (const participant of Object.values(room.participants)) if (participant) participant.loaded = participant.bot;
  if (isMirrorRoom(room)) {
    const cards = cardMap(room);
    if (shouldPresetMirrorCard(room.settings)) {
      const mirror = cards.get(ARENA_MIRROR_CARD_KEY);
      if (!mirror || !catalogForms(mirror).includes("base")) {
        throw new ArenaError(409, "Mirror mode requires the base Mirror card in this room's catalog", "MIRROR_CARD_UNAVAILABLE");
      }
      if (seats.some((seat) => !ownedForms(room, seat, mirror).includes("base"))) {
        throw new ArenaError(409, "Both players must own the base Mirror card for Mirror mode", "MIRROR_CARD_NOT_OWNED");
      }
      const preset = { cardKey: ARENA_MIRROR_CARD_KEY, form: "base" as const, pickedBy: "a" as const, preset: true };
      room.decks = { a: [{ ...preset }], b: [{ ...preset }] };
    }
    const common = shuffled.filter((key) => {
      const card = cards.get(key);
      return !!card && commonOwnedForms(room, card).length > 0;
    });
    if (room.settings.mode === "mega") {
      const poolSize = effectiveMegaPoolSize(room.settings, common.length);
      if (poolSize < ARENA_MEGA_MIN_POOL_SIZE) {
        throw new ArenaError(409, "Mirror Mega requires at least sixteen commonly owned eligible cards", "MIRROR_POOL_TOO_SMALL");
      }
      const ordered = essentialsFirst(common, cards, poolSize, () => 2);
      const fair = ordered.slice(0, poolSize);
      const witness = findMirrorCompletion(room, room.decks.a, fair) ? fair : findMirrorCompletion(room, room.decks.a, ordered);
      if (!witness) throw new ArenaError(409, "The shared collection cannot complete a legal Mirror deck", "MIRROR_POOL_INFEASIBLE");
      const selected = new Set(witness);
      for (const key of ordered) {
        if (selected.size >= poolSize) break;
        selected.add(key);
      }
      room.boardKeys = common.filter((key) => selected.has(key));
      if (room.boardKeys.length !== poolSize || findMirrorCompletion(room, room.decks.a, room.boardKeys) === null) {
        throw new ArenaError(409, "Mirror Mega pool cannot complete a shared legal deck", "MIRROR_POOL_INFEASIBLE");
      }
    } else {
      const offerSize = room.settings.mode === "triple" ? offerSizeFor(room) : 2;
      const offers = room.settings.mode === "triple" && room.settings.groupedSpecialRounds
        ? groupedMirrorOffers(room, common)
        : normalMirrorOffers(room, common, offerSize);
      if (!offers) {
        const required = room.totalPicks * offerSize;
        throw new ArenaError(
          409,
          `Mirror ${room.settings.mode === "triple" ? "Triple" : "Classic"} requires ${required} unique commonly owned, form-compatible offer cards`,
          room.settings.groupedSpecialRounds ? "GROUPED_MIRROR_POOL_INFEASIBLE" : "MIRROR_POOL_INFEASIBLE",
        );
      }
      room.boardKeys = offers[0] as string[];
      room.sharedOfferQueue = offers.slice(1);
    }
    return;
  }
  if (room.settings.mode === "mega") {
    const poolSize = effectiveMegaPoolSize(room.settings, shuffled.length);
    const fewest = hasTwist(room, "ban") ? ARENA_BAN_MIN_POOL_SIZE : ARENA_MEGA_MIN_POOL_SIZE;
    if (poolSize < fewest) throw new ArenaError(409, `${hasTwist(room, "ban") ? "Ban" : "Mega"} requires at least ${fewest === 16 ? "sixteen" : "twenty-four"} eligible cards`, "POOL_TOO_SMALL");
    const blind = isBlindRoom(room);
    const cards = cardMap(room);
    const usableBy = (key: string) => seats.filter((seat) => ownedForms(room, seat, cards.get(key) as ArenaCard).length > 0).length;
    const ordered = essentialsFirst(shuffled, cards, poolSize, usableBy, blind);
    // Blind decks may share cards, so each seat only has to be able to finish on its own.
    const playable = (keys: readonly string[]) => blind ? seats.every((seat) => canCompleteAlone(room, seat, [], keys)) : canComplete(room, room.decks, keys);
    const supportFor = (keys: readonly string[]) => {
      if (!blind) { const found = findCompletionAllocation(room, room.decks, keys); return found && [...found.a, ...found.b]; }
      const own = seats.map((seat) => findCompletionAllocation(room, room.decks, keys, seat === "a" ? deckSize : 0, seat === "b" ? deckSize : 0)?.[seat]);
      return own[0] && own[1] ? [...own[0], ...own[1]] : null;
    };
    const fair = ordered.slice(0, poolSize);
    const support = playable(fair) ? fair : supportFor(ordered);
    if (!support) throw new ArenaError(409, "The two declared collections cannot both complete a legal deck", "COLLECTION_INFEASIBLE");
    const selected = new Set(support);
    for (const key of ordered) {
      if (selected.size >= poolSize) break;
      selected.add(key);
    }
    room.boardKeys = shuffled.filter((key) => selected.has(key));
    room.remainingPool = [];
    if (room.boardKeys.length !== poolSize || !playable(room.boardKeys)) {
      throw new ArenaError(409, "Mega pool cannot support both declared collections", "POOL_INFEASIBLE");
    }
    if (blind) preparePrivateLanes(room);
  } else if (room.settings.mode === "triple") {
    room.boardKeys = [];
    room.remainingPool = [];
    if (room.settings.groupedSpecialRounds) {
      const groupedOffers = shuffled.length >= deckSize * 2 * offerSizeFor(room) ? groupedTripleOffers(room, shuffled) : null;
      if (!groupedOffers) {
        throw new ArenaError(
          409,
          "Grouped Triple requires enough owned Evolution, Hero or Champion, and base cards for both players",
          "GROUPED_POOL_INFEASIBLE",
        );
      }
      room.offerQueues = groupedOffers;
    } else {
      const offerSize = offerSizeFor(room); const needed = deckSize * 2 * offerSize;
      if (shuffled.length < needed) throw new ArenaError(409, `${offerSize === 4 ? "Quad" : "Triple"} requires at least ${needed} filtered cards`, "POOL_TOO_SMALL");
      const allocation = allocateOfferCards(room, shuffled, deckSize * offerSize);
      if (!allocation) throw new ArenaError(409, "The declared collections cannot support two private Triple lanes", "POOL_INFEASIBLE");
      const priority = (seat: ArenaSeat, key: string) => ownedForms(room, seat, cardMap(room).get(key) as ArenaCard).includes("base") ? 1 : 0;
      room.offerQueues = {
        a: dealRoundRobin([...allocation.a].sort((left, right) => priority("a", left) - priority("a", right)), deckSize, offerSize),
        b: dealRoundRobin([...allocation.b].sort((left, right) => priority("b", left) - priority("b", right)), deckSize, offerSize),
      };
    }
    if (!tripleLaneCanComplete(room, "a", [], room.offerQueues.a) || !tripleLaneCanComplete(room, "b", [], room.offerQueues.b)) {
      throw new ArenaError(409, "Triple offers cannot satisfy intrinsic form slots", "POOL_INFEASIBLE");
    }
    preparePrivateLanes(room);
    room.offerRevision = { a: room.revision + 1, b: room.revision + 1 };
  } else {
    room.boardKeys = [];
    room.remainingPool = [];
    const shared = shuffled.filter((key) => {
      const card = cardMap(room).get(key) as ArenaCard;
      return ownedForms(room, "a", card).length > 0 && ownedForms(room, "b", card).length > 0;
    }).sort((left, right) => {
      const leftCard = cardMap(room).get(left) as ArenaCard;
      const rightCard = cardMap(room).get(right) as ArenaCard;
      const leftBase = Number(ownedForms(room, "a", leftCard).includes("base") && ownedForms(room, "b", leftCard).includes("base"));
      const rightBase = Number(ownedForms(room, "a", rightCard).includes("base") && ownedForms(room, "b", rightCard).includes("base"));
      return rightBase - leftBase;
    });
    const allocation = findCompletionAllocation(room, room.decks, shared);
    if (!allocation || allocation.a.length !== 8 || allocation.b.length !== 8) {
      throw new ArenaError(409, "Classic requires sixteen form-compatible shared cards", "POOL_INFEASIBLE");
    }
    const forcedRank = (seat: ArenaSeat, key: string) => ownedForms(room, seat, cardMap(room).get(key) as ArenaCard).includes("base") ? 1 : 0;
    allocation.a.sort((left, right) => forcedRank("a", left) - forcedRank("a", right));
    allocation.b.sort((left, right) => forcedRank("b", left) - forcedRank("b", right));
    const pairs = allocation.a.map((key, index) => [key, allocation.b[index] as string]);
    room.offerQueues = { a: pairs.slice(0, 4), b: pairs.slice(4) };
    if (!classicCanComplete(room, room.decks, unresolvedClassicDecisions(room))) {
      throw new ArenaError(409, "Classic offers cannot satisfy intrinsic form slots", "POOL_INFEASIBLE");
    }
    preparePrivateLanes(room);
    room.offerRevision = { a: room.revision + 1, b: room.revision + 1 };
  }
};

const safeExportEntries = (entries: readonly ArenaEntry[], cards: ReadonlyMap<string, ArenaCard>) => {
  const remaining = [...entries];
  const take = (predicate: (entry: ArenaEntry) => boolean) => {
    const index = remaining.findIndex(predicate);
    return index < 0 ? undefined : remaining.splice(index, 1)[0];
  };
  const takeBase = () => take((entry) => entry.form === "base");
  const evolvedChampion = take((entry) => entry.form === "evolution" && isChampionCard(cards.get(entry.cardKey)));
  if (evolvedChampion) {
    const other = take((entry) => entry.form !== "base");
    return [takeBase(), other ?? takeBase(), evolvedChampion, ...remaining].filter((entry): entry is ArenaEntry => !!entry);
  }
  const evolution = take((entry) => entry.form === "evolution");
  const heroChampion = take((entry) => entry.form === "hero" || entry.form === "champion");
  const wild = take((entry) => entry.form !== "base");
  return [evolution ?? takeBase(), heroChampion ?? takeBase(), wild ?? takeBase(), ...remaining].filter((entry): entry is ArenaEntry => !!entry);
};

const exportIssueForDeck = (entries: readonly ArenaEntry[], cards: ReadonlyMap<string, ArenaCard>, settings: ArenaSettings): string | null => {
  if (entries.length !== deckSize) return "A completed deck must contain exactly eight cards before it can be exported.";
  if (new Set(entries.map((entry) => entry.cardKey)).size !== deckSize) return "A completed deck cannot export duplicate card identities.";
  const ids = new Set<number>();
  for (const entry of entries) {
    const card = cards.get(entry.cardKey);
    if (!card) return `The completed deck contains unavailable card ${entry.cardKey}.`;
    if (!card.forms.some((form) => form.key === entry.form)) return `${card.name} does not support its saved ${entry.form} form.`;
    if (ids.has(card.id)) return "A completed deck cannot export duplicate card ids.";
    ids.add(card.id);
  }
  if (isChaosInfiniteElixirBattleMode(settings.battleMode)) {
    const unavailable = entries.flatMap((entry) => {
      const card = cards.get(entry.cardKey);
      return card && !isChaosInfiniteElixirSupportedCard(card) ? [card.name] : [];
    });
    const special = entries.flatMap((entry) => {
      const card = cards.get(entry.cardKey);
      return entry.form !== "base" ? [`${card?.name ?? entry.cardKey} (${entry.form})`] : [];
    });
    const conflicts = [
      ...(unavailable.length ? [`unavailable cards: ${unavailable.join(", ")}`] : []),
      ...(special.length ? [`non-base forms: ${special.join(", ")}`] : []),
    ];
    if (conflicts.length) {
      return `C.H.A.O.S Infinite Elixir cannot export this preserved deck because it contains ${conflicts.join("; ")}. Draft again with the current 51-card, base-only rules.`;
    }
  }
  const counts = formCounts(entries, cards);
  if (counts.champion > 1) return "A deck can contain at most one Champion. Draft again to create a legal export.";
  if (counts.heroChampion > 2) return "A deck can contain at most two Hero or Champion forms combined. Draft again to create a legal export.";
  if (counts.evolution > 2) return "A deck can contain at most two Evolution forms. Draft again to create a legal export.";
  if (counts.special > 3) return "A deck can contain at most three special forms. Draft again to create a legal export.";
  return null;
};

export const createArenaService = (options: ArenaServiceOptions): ArenaService => {
  if (!options.catalogVersion.trim()) throw new Error("catalogVersion is required");
  validCatalog(options.catalog);
  let current = { version: options.catalogVersion, updatedAt: options.catalogUpdatedAt ?? new Date((options.now ?? Date.now)()).toISOString(), cards: clone(options.catalog) };
  let catalogKeys: ReadonlySet<string> = new Set(current.cards.map((card) => card.key));
  const updateCatalog = (next: ArenaCatalogResponse) => {
    validCatalog(next.cards);
    current = { version: next.version, updatedAt: next.updatedAt, cards: clone(next.cards) };
    catalogKeys = new Set(current.cards.map((card) => card.key));
  };
  /** Cards released after a room was made are left out of a collection brought to it. */
  const roomCollection = (input: unknown, room: InternalRoom) => {
    const keys = new Set(room.catalogCards.map((card) => card.key));
    const known = (key: unknown) => typeof key !== "string" || keys.has(key) || !catalogKeys.has(key);
    if (!input || typeof input !== "object") return sanitizeCollection(input, keys);
    const { cards, forms: owned, ...rest } = input as { cards?: unknown; forms?: unknown };
    return sanitizeCollection({
      ...rest, cards: Array.isArray(cards) ? cards.filter(known) : cards,
      forms: owned && typeof owned === "object" && !Array.isArray(owned) ? Object.fromEntries(Object.entries(owned).filter(([key]) => known(key))) : owned,
    }, keys);
  };
  const now = options.now ?? Date.now;
  const random = options.randomBytes ?? cryptoRandomBytes;
  const roomTtlMs = options.roomTtlMs ?? 7 * 24 * 60 * 60 * 1_000;
  const presentationDelayMs = options.presentationDelayMs ?? 250;
  const initialDealMsFor = (mode: ArenaMode) => options.initialDealMs ?? (mode === "mega" ? 2_400 : 600);
  // A person takes a moment to look; the same turn always waits equally long, so rescheduling never shifts it.
  const botDelayFor = (room: InternalRoom, seat: ArenaSeat) => {
    if (options.botDelayMs !== undefined) return options.botDelayMs;
    const pace = seededUnit(`${room.seed}:${room.round}:${seat}:${room.decks[seat].length}:pace`);
    if (isBlindRoom(room) && room.settings.timerMode === "whole_draft") {
      // Against one shared clock it drafts alongside the player, and hurries once they are done.
      return room.currentOffers[otherSeat(seat)].length === 0 ? 350 : Math.floor(room.settings.pickSeconds * 1_000 / deckSize * (0.25 + pace * 0.4));
    }
    // Against bans in Triple it dwells on its offer, or nobody could ban from it in time.
    if (room.settings.mode === "triple" && hasTwist(room, "ban") && bansLeft(room, otherSeat(seat)) > 0) return 2_600 + Math.floor(pace * 2_400);
    return 1_100 + Math.floor(pace * 1_700);
  };
  /** When the bot means to ban next, if it does. Worked out from the state alone, so rescheduling never shifts it. */
  const botBanFor = (room: InternalRoom): { seat: ArenaSeat; moment: string; at: number } | null => {
    const seat = seats.find((candidate) => room.participants[candidate]?.bot);
    if (!seat || room.phase !== "drafting" || !hasTwist(room, "ban") || bansLeft(room, seat) <= 0) return null;
    const rival = otherSeat(seat); const shared = room.settings.mode === "mega";
    const opens = shared ? room.interactiveAt : room.interactiveAtBySeat[rival];
    if (opens === null || (shared ? room.bans?.some((ban) => ban.seat === seat && ban.revision > (room.turnRevision ?? 0)) : !room.currentOffers[rival].length)) return null;
    const moment = `${shared ? room.events.length : seatPickCount(room, rival)}`;
    const roll = (what: string) => seededUnit(`${room.seed}:${room.round}:ban:${moment}:${what}`);
    if (roll("chance") >= (shared ? 0.3 : 0.45)) return null;
    // On its own turn it bans just before it picks; on the player's, while they are choosing.
    const wait = options.botDelayMs ?? (shared && room.activeSeat === seat ? 600 : 1_300 + Math.floor(roll("pace") * 2_200));
    return { seat, moment, at: opens + wait };
  };
  const loadingTimeoutMs = options.loadingTimeoutMs ?? 180_000;
  const databasePath = options.databasePath ?? path.resolve(process.cwd(), "data/private/arena.sqlite");
  if (databasePath !== ":memory:") fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  const db = new DatabaseSync(databasePath);
  db.exec("PRAGMA busy_timeout = 5000;");
  // With a write-ahead log, NORMAL only risks the last moments of a draft in a power cut, and spares every tap a wait for the disk.
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS arena_rooms (
      id TEXT PRIMARY KEY,
      invite_code TEXT NOT NULL UNIQUE,
      state_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS arena_credentials (
      room_id TEXT NOT NULL,
      seat TEXT NOT NULL CHECK (seat IN ('a','b')),
      token_hash TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (room_id, seat),
      FOREIGN KEY (room_id) REFERENCES arena_rooms(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS arena_commands (
      room_id TEXT NOT NULL,
      seat TEXT NOT NULL,
      command_id TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      result_revision INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (room_id, seat, command_id),
      FOREIGN KEY (room_id) REFERENCES arena_rooms(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS arena_invited_operations (
      operation_id TEXT PRIMARY KEY,
      payload_hash TEXT NOT NULL,
      room_id TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (room_id) REFERENCES arena_rooms(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS arena_mega_starter_pairs (
      pair_key TEXT PRIMARY KEY,
      next_starter TEXT NOT NULL CHECK (next_starter IN ('a','b')),
      updated_at INTEGER NOT NULL
    );
    ${ARENA_RESULTS_TABLE}
    CREATE INDEX IF NOT EXISTS arena_rooms_expiry ON arena_rooms(expires_at);
  `);

  let closed = false;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const subscribers = new Map<string, Map<ArenaSeat, Set<{ send: (view: ArenaView) => void; close: () => void }>>>();

  const ensureOpen = () => {
    if (closed) throw new ArenaError(503, "Arena service is closed", "SERVICE_CLOSED");
  };

  /**
   * Rooms read or written lately, with the exact text they were stored as. The database stays the authority:
   * a room is only taken from here when its row still holds that text, which saves parsing the whole card list.
   */
  const parsedRooms = new Map<string, { json: string; room: InternalRoom }>();
  const remember = (roomId: string, json: string, room: InternalRoom) => {
    parsedRooms.delete(roomId);
    parsedRooms.set(roomId, { json, room });
    if (parsedRooms.size > 256) parsedRooms.delete(parsedRooms.keys().next().value as string);
  };
  /** A copy to work on. The card list and the collections never change in place, so the copy shares them. */
  const copyRoom = ({ catalogCards, participants, ...rest }: InternalRoom): InternalRoom => ({
    ...clone(rest), catalogCards, participants: Object.fromEntries(Object.entries(participants).map(([seat, participant]) => [seat, { ...participant }])),
  });

  const loadRoom = (roomId: string): InternalRoom => {
    const row = db.prepare("SELECT state_json FROM arena_rooms WHERE id = ?").get(roomId) as unknown as RoomRow | undefined;
    if (!row) throw new ArenaError(404, "Room not found", "ROOM_NOT_FOUND");
    const known = parsedRooms.get(roomId);
    const master = known?.json === row.state_json ? known.room : decodeRoom(row.state_json);
    if (master !== known?.room) remember(roomId, row.state_json, master);
    if (master.expiresAt <= now()) throw new ArenaError(410, "Room expired", "ROOM_EXPIRED");
    return copyRoom(master);
  };

  const catalogText = new WeakMap<ArenaCard[], string>();
  const saveRoom = (room: InternalRoom) => {
    const { catalogCards, ...rest } = room;
    let cards = catalogText.get(catalogCards);
    if (cards === undefined) catalogText.set(catalogCards, cards = JSON.stringify(catalogCards));
    const json = `{"catalogCards":${cards},${JSON.stringify(rest).slice(1)}`;
    db.prepare("UPDATE arena_rooms SET state_json = ?, updated_at = ?, expires_at = ? WHERE id = ?").run(json, room.updatedAt, room.expiresAt, room.id);
    remember(room.id, json, copyRoom(room));
  };

  /**
   * Commit a Mega starter exactly when a round becomes interactive. A failed
   * load, a retry, or a duplicate command never reaches this function's commit.
   * A pair cursor is deliberately opaque and only supplied by authenticated
   * social identity; anonymous names/tags are not an identity signal.
   */
  const commitMegaStarter = (room: InternalRoom) => {
    if (!isSnakeRoom(room)) return;
    if (room.megaStarter === null) {
      const pair = room.megaPairKey
        ? db.prepare("SELECT next_starter FROM arena_mega_starter_pairs WHERE pair_key = ?").get(room.megaPairKey) as unknown as MegaPairRow | undefined
        : undefined;
      room.megaStarter = pair?.next_starter ?? ((random(1)[0] ?? 0) % 2 === 0 ? "a" : "b");
    }
    if (room.megaPairKey) {
      db.prepare(`INSERT INTO arena_mega_starter_pairs(pair_key, next_starter, updated_at) VALUES(?,?,?)
        ON CONFLICT(pair_key) DO UPDATE SET next_starter=excluded.next_starter, updated_at=excluded.updated_at`)
        .run(room.megaPairKey, otherSeat(room.megaStarter), now());
    }
  };

  const credentialSeat = (roomId: string, token: string): ArenaSeat => {
    if (!token || token.length > 256) throw new ArenaError(401, "Valid room credentials are required", "UNAUTHORIZED");
    const row = db.prepare("SELECT room_id, seat FROM arena_credentials WHERE room_id = ? AND token_hash = ?").get(roomId, sha256(token)) as unknown as CredentialRow | undefined;
    if (!row) throw new ArenaError(401, "Valid room credentials are required", "UNAUTHORIZED");
    return row.seat;
  };

  // Browsers that cannot stream poll every second, so a recent read counts as present.
  const lastRead = new Map<string, number>();
  const leftDelayMs = 900;
  /** Any sign of the player being back ends their absence. */
  const returned = (room: InternalRoom, seat: ArenaSeat) => {
    const participant = room.participants[seat];
    if (participant?.leftAt === undefined) return false;
    delete participant.leftAt;
    return true;
  };
  const resultIdFor = (room: InternalRoom) => `${room.id}-${room.round}`;
  /** A finished draft is kept apart from its room, because a rematch deals over the room. */
  const saveResult = (room: InternalRoom) => {
    if (room.phase !== "complete") return;
    const drafted = new Set([...room.decks.a, ...room.decks.b].map((entry) => entry.cardKey));
    db.prepare("INSERT OR IGNORE INTO arena_results(id, room_id, state_json, finished_at) VALUES(?,?,?,?)").run(resultIdFor(room), room.id, JSON.stringify({
      phase: room.phase, settings: { mode: room.settings.mode, offerSize: room.settings.offerSize, mirrorMode: room.settings.mirrorMode, blind: room.settings.blind, twist: room.settings.twist, battleMode: room.settings.battleMode },
      participants: Object.fromEntries(seats.map((seat) => [seat, { name: room.participants[seat]?.name ?? "" }])),
      decks: Object.fromEntries(seats.map((seat) => [seat, room.decks[seat].map(({ cardKey, form }) => ({ cardKey, form }))])),
      catalogCards: room.catalogCards.filter((card) => drafted.has(card.key)).map(({ key, elixir, forms: cardForms }) => ({ key, elixir, forms: cardForms.map((form) => ({ key: form.key })) })),
    }), room.updatedAt);
  };
  const result = (id: string): ArenaResult => {
    ensureOpen();
    const [, roomId, round] = id.toLowerCase().match(/^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(-\d{1,6})?$/) ?? [];
    const kept = roomId ? (round ? db.prepare("SELECT id, state_json FROM arena_results WHERE id = ?").get(`${roomId}${round}`)
      : db.prepare("SELECT id, state_json FROM arena_results WHERE room_id = ? ORDER BY rowid LIMIT 1").get(roomId)) as unknown as (RoomRow & { id: string }) | undefined : undefined;
    const row = kept ?? (roomId && !round ? db.prepare("SELECT id, state_json FROM arena_rooms WHERE id = ?").get(roomId) as unknown as (RoomRow & { id: string }) | undefined : undefined);
    const room = row && JSON.parse(row.state_json) as Pick<InternalRoom, "phase" | "settings" | "participants" | "decks" | "catalogCards">;
    if (!row || room?.phase !== "complete") throw new ArenaError(404, "This result is gone", "RESULT_NOT_FOUND");
    const cards = new Map(room.catalogCards.map((card) => [card.key, card]));
    const { mode, mirrorMode, battleMode } = room.settings;
    return { id: row.id, settings: { mode, mirrorMode, ...arenaVariant(room.settings), battleMode }, players: seats.map((seat) => ({
      name: room.participants[seat]?.name ?? "",
      cards: safeExportEntries(room.decks[seat], cards).map(({ cardKey, form }) => ({ cardKey, form })),
    })) };
  };
  const connected = (roomId: string, seat: ArenaSeat) => (subscribers.get(roomId)?.get(seat)?.size ?? 0) > 0
    || now() - (lastRead.get(`${roomId}:${seat}`) ?? -Infinity) < 5_000;

  const viewFor = (room: InternalRoom, viewer: ArenaSeat): ArenaView => {
    const cards = cardMap(room);
    const publicDraft = isPublicDraft(room);
    const privateMode = !publicDraft;
    const blind = isBlindRoom(room);
    const ownBoard = isBlindMega(room);
    const rival = otherSeat(viewer);
    const viewerOffer = room.currentOffers[viewer];
    const viewerActive = room.phase === "drafting" && (privateMode ? viewerOffer.length > 0 : room.activeSeat === viewer);
    const boardItems: Array<{ cardKey: string; position: number; offeredTo?: ArenaSeat }> =
      room.phase !== "drafting" && room.phase !== "loading"
        ? []
        : publicDraft || ownBoard
          ? room.boardKeys.map((cardKey, position) => ({ cardKey, position }))
          : [
              ...viewerOffer.map((cardKey, position) => ({ cardKey, position, offeredTo: viewer })),
              ...(room.settings.mode === "triple" && !isSabotageRoom(room) && !blind
                ? room.currentOffers[rival].map((cardKey, position) => ({ cardKey, position, offeredTo: rival }))
                : []),
              ...(isOpenTriple(room) ? room.decks[rival].map(({ cardKey }, position) => ({ cardKey, position })) : []),
            ];
    const board: ArenaCell[] = boardItems.map(({ cardKey, position, offeredTo }) => {
      const ownPick = ownBoard ? room.decks[viewer].find((entry) => entry.cardKey === cardKey) : undefined;
      const held = privateMode && !ownBoard && !offeredTo ? room.decks[rival].find((entry) => entry.cardKey === cardKey) : undefined;
      const selected = ownBoard ? ownPick && { seat: viewer, form: ownPick.form } : held ? { seat: rival, form: held.form } : room.selected[cardKey];
      const banned = room.bans?.find((ban) => ban.cardKey === cardKey);
      const offeredSeat = offeredTo ?? viewer;
      const groupedRoundKind = room.settings.mode === "triple" && room.settings.groupedSpecialRounds
        ? isMirrorRoom(room)
          ? mirrorRoundSchedule(room)[room.events.length]
          : groupedTripleSchedule[seatPickCount(room, offeredSeat)]
        : undefined;
      const offeredCard = cards.get(cardKey);
      const displayForm = groupedRoundKind && offeredCard && !held
        ? isMirrorRoom(room)
          ? mirrorLockedFormForRound(room, offeredCard, groupedRoundKind)
          : lockedFormForRound(offeredCard, groupedRoundKind)
        : null;
      let legalForms: ArenaForm[] = [];
      const ownOffer = offeredTo === undefined || offeredTo === viewer;
      if (ownOffer && (viewerActive || room.phase === "loading") && !banned && (!selected || canSteal(room, viewer, cardKey))) {
        legalForms =
          isMirrorRoom(room)
            ? legalMirrorForms(room, cardKey)
            : room.settings.mode === "mega"
            ? legalMegaForms(room, viewer, cardKey)
            : room.settings.mode === "triple"
              ? legalTripleForms(room, viewer, cardKey)
              : classicDirection(room, viewer, cardKey, viewerOffer.find((key) => key !== cardKey) as string).selectedForms;
      }
      return {
        cardKey,
        position,
        ...(offeredTo ? { offeredTo } : {}),
        selectedBy: selected?.seat ?? null,
        ...(selected ? { selectedForm: selected.form } : {}),
        ...(banned ? { bannedBy: banned.seat } : {}),
        ...(canBan(room, viewer, cardKey) ? { bannable: true as const } : {}),
        ...(displayForm ? { displayForm } : {}),
        legalForms,
      };
    });
    const participants = seats.flatMap((seat) => {
      const participant = room.participants[seat];
      if (!participant) return [];
      // While a Sabotage draft runs, `decks` holds what a seat is building; the tray it fills is the rival's.
      const swapped = isSabotageRoom(room) && room.phase !== "complete";
      // Finished decks are shown side by side to both players.
      const visibleDeck = swapped
        ? publicDraft || seat !== viewer ? room.decks[otherSeat(seat)] : []
        : !privateMode || room.phase === "complete" || isOpenTriple(room)
        ? room.decks[seat]
        : seat === viewer
          ? room.settings.mode === "triple"
            ? room.decks[seat]
            : room.decks[seat].filter((entry) => entry.pickedBy === viewer)
          : room.settings.mode === "classic"
            ? room.decks[seat].filter((entry) => entry.pickedBy === viewer)
            : [];
      return [{
        seat,
        name: participant.name,
        ...(participant.tag ?? participant.collection.profile?.tag ? { tag: participant.tag ?? participant.collection.profile?.tag } : {}),
        // Once a draft is complete, ready means "wants to play again".
        ready: room.phase === "complete" ? participant.bot || (room.rematch ?? []).includes(seat) : participant.ready,
        loaded: participant.loaded,
        connected: participant.bot || connected(room.id, seat),
        bot: participant.bot,
        ...(participant.leftAt !== undefined ? { left: true } : {}),
        ...(hasTwist(room, "steal") ? { canSteal: !room.stole?.includes(seat) } : {}),
        ...(hasTwist(room, "ban") ? { bansLeft: bansLeft(room, seat) } : {}),
        deck: clone(visibleDeck),
        deckCount: privateMode ? room.decks[swapped ? otherSeat(seat) : seat].length : visibleDeck.length,
        collectionSource: participant.collection.source,
      }];
    });
    const result: ArenaView = {
      id: room.id,
      inviteCode: room.inviteCode,
      revision: room.revision,
      catalogVersion: room.catalogVersion,
      phase: room.phase,
      viewer,
      settings: clone(room.settings),
      participants,
      board,
      activeSeat: privateMode ? (room.phase === "drafting" && viewerOffer.length ? viewer : null) : room.activeSeat,
      pickNumber: room.phase === "loading" ? 0 : privateMode ? Math.min(room.settings.mode === "classic" ? 4 : 8, seatPickCount(room, viewer) + (viewerOffer.length ? 1 : 0)) : room.pickNumber,
      totalPicks: privateMode ? (room.settings.mode === "classic" ? 4 : 8) : room.totalPicks,
      startedAt: room.startedAt,
      interactiveAt: privateMode ? room.interactiveAtBySeat[viewer] : room.interactiveAt,
      // One clock runs for both seats, so whoever finishes first still sees how long the other has.
      deadlineAt: blind && room.phase === "drafting" ? room.deadlineAtBySeat[viewer] ?? room.wholeDraftDeadlineAt : privateMode ? room.deadlineAtBySeat[viewer] : room.deadlineAt,
      serverNow: now(),
      events: clone(privateMode && !isOpenTriple(room) ? room.events.filter((event) => event.seat === viewer) : room.events),
      ...(isSnakeRoom(room) ? { megaStarter: room.megaStarter } : {}),
      ...(isSnakeRoom(room) && room.phase === "drafting" ? { nextSeats: nextSeatsFor(room) } : {}),
      ...(hasTwist(room, "ban") ? { bans: clone(room.bans ?? []) } : {}),
      ...(room.phase === "complete" ? { resultId: resultIdFor(room) } : {}),
    };
    if (room.settings.mode === "triple" && room.settings.groupedSpecialRounds) {
      const roundSchedule = isMirrorRoom(room) ? mirrorRoundSchedule(room) : groupedTripleSchedule;
      result.roundSchedule = [...roundSchedule];
      const hasCurrentRound = isMirrorRoom(room) ? room.boardKeys.length > 0 && room.phase !== "complete" : room.currentOffers[viewer].length > 0;
      if (hasCurrentRound) {
        const roundIndex = isMirrorRoom(room) ? room.events.length : seatPickCount(room, viewer);
        const kind = roundSchedule[roundIndex];
        if (kind) {
          result.currentRound = {
            roundNumber: roundIndex + 1,
            totalRounds: roundSchedule.length,
            kind,
            remainingSpecialRounds: roundSchedule.slice(roundIndex).filter((round) => round !== "base").length,
          };
        }
      }
    }
    if (room.phase === "complete") {
      const issue = exportIssueForDeck(room.decks[viewer], cards, room.settings);
      if (issue) {
        result.exportError = issue;
      } else {
        const entries = safeExportEntries(room.decks[viewer], cards);
        const ids = entries.map((entry) => (cards.get(entry.cardKey) as ArenaCard).id);
        try {
          result.export = {
            url: buildClashRoyaleDeckLink(ids),
            entries: clone(entries),
            averageElixir: entries.every((entry) => isFixedArenaElixirCost((cards.get(entry.cardKey) as ArenaCard).elixir))
              ? entries.reduce((sum, entry) => sum + ((cards.get(entry.cardKey) as ArenaCard).elixir as number), 0) / deckSize
              : null,
          };
        } catch (error) {
          result.exportError = error instanceof Error ? error.message : "The completed deck could not be exported.";
        }
      }
    }
    return result;
  };

  // The social layer has already proven who owns an invited seat, so it may move that seat
  // onto the owner's current room token after their sign-in credential changes.
  const rebindInvitedSeat = (roomId: string, seat: ArenaSeat, tokenHash: string) => {
    ensureOpen();
    if (!/^[a-f0-9]{64}$/.test(tokenHash)) throw new ArenaError(400, "Invited room token hashes must be SHA-256 hex strings", "INVALID_TOKEN_HASH");
    const changed = db.prepare("UPDATE arena_credentials SET token_hash = ? WHERE room_id = ? AND seat = ?").run(tokenHash, roomId, seat);
    if (changed.changes !== 1) throw new ArenaError(404, "Room not found", "ROOM_NOT_FOUND");
  };

  const getView = (roomId: string, token: string, peek = false) => {
    const reader = credentialSeat(roomId, token);
    if (peek) return viewFor(loadRoom(roomId), reader);
    if (lastRead.size > 4_096) lastRead.clear();
    lastRead.set(`${roomId}:${reader}`, now());
    ensureOpen();
    const seat = reader; const room = loadRoom(roomId); const leftAt = room.participants[seat]?.leftAt;
    // A request already under way when they left does not count as coming back.
    if (leftAt === undefined || now() - leftAt < 3_000) return viewFor(room, seat);
    updateSeat(roomId, seat, (current) => returned(current, seat));
    return viewFor(loadRoom(roomId), seat);
  };

  const getRoomCatalog = (roomId: string, token: string): ArenaCatalogResponse => {
    ensureOpen();
    credentialSeat(roomId, token);
    const room = loadRoom(roomId);
    return { version: room.catalogVersion, updatedAt: room.catalogUpdatedAt, cards: clone(room.catalogCards) };
  };

  /** `seen` holds views already made of this state, one per seat, so nobody's is worked out twice. */
  const broadcast = (roomId: string, current?: InternalRoom, seen: Partial<Record<ArenaSeat, ArenaView>> = {}) => {
    const roomSubscribers = subscribers.get(roomId);
    if (!roomSubscribers) return;
    let room: InternalRoom;
    try {
      room = current ?? loadRoom(roomId);
    } catch {
      for (const seatSubscribers of roomSubscribers.values()) {
        for (const subscriber of seatSubscribers) {
          try {
            subscriber.close();
          } catch {
            // A disconnected transport cannot affect durable room state.
          }
        }
      }
      subscribers.delete(roomId);
      return;
    }
    for (const [seat, seatSubscribers] of roomSubscribers) {
      if (!seatSubscribers.size) continue;
      const view = seen[seat] ??= viewFor(room, seat);
      for (const subscriber of seatSubscribers) {
        try {
          subscriber.send(view);
        } catch {
          seatSubscribers.delete(subscriber);
          try {
            subscriber.close();
          } catch {
            // The transport is already gone.
          }
        }
      }
    }
  };

  const recordCommand = (room: InternalRoom, seat: ArenaSeat, commandId: string, hash: string) => {
    db.prepare("INSERT INTO arena_commands(room_id, seat, command_id, payload_hash, result_revision, created_at) VALUES(?,?,?,?,?,?)").run(
      room.id,
      seat,
      commandId,
      hash,
      room.revision,
      now(),
    );
  };

  const existingCommand = (roomId: string, seat: ArenaSeat, commandId: string, hash: string) => {
    const row = db.prepare("SELECT payload_hash FROM arena_commands WHERE room_id = ? AND seat = ? AND command_id = ?").get(roomId, seat, commandId) as unknown as CommandRow | undefined;
    if (!row) return false;
    if (row.payload_hash !== hash) throw new ArenaError(409, "commandId was already used for a different command", "COMMAND_ID_REUSED");
    return true;
  };

  const touch = (room: InternalRoom) => {
    room.revision += 1;
    room.updatedAt = now();
    room.expiresAt = room.updatedAt + roomTtlMs;
  };

  const timerKey = (roomId: string, suffix: string) => `${roomId}:${suffix}`;

  const cancelTimers = (roomId: string) => {
    for (const [key, timer] of timers) {
      if (!key.startsWith(`${roomId}:`)) continue;
      clearTimeout(timer);
      timers.delete(key);
    }
  };

  const schedule = (room: InternalRoom) => {
    cancelTimers(room.id);
    if (closed) return;
    if (room.phase === "loading" && room.loadDeadlineAt !== null) {
      const timer = setTimeout(() => runLoadingTimeout(room.id), Math.max(0, room.loadDeadlineAt - now()));
      timer.unref?.();
      timers.set(timerKey(room.id, "a"), timer);
      return;
    }
    if (room.phase !== "drafting") return;
    const publicDraft = isPublicDraft(room);
    const scheduledSeats = publicDraft ? (room.activeSeat ? [room.activeSeat] : []) : seats.filter((seat) => room.currentOffers[seat].length > 0);
    if (room.settings.timerMode === "whole_draft" && room.wholeDraftDeadlineAt !== null) {
      const timer = setTimeout(
        () => runWholeDraftTimeout(room.id, room.wholeDraftDeadlineAt as number),
        Math.max(0, room.wholeDraftDeadlineAt - now()),
      );
      timer.unref?.();
      timers.set(timerKey(room.id, "whole"), timer);
    }
    const ban = botBanFor(room);
    if (ban) {
      const timer = setTimeout(() => runBotBan(room.id, ban.moment), Math.max(0, ban.at - now()));
      timer.unref?.();
      timers.set(timerKey(room.id, "ban"), timer);
    }
    for (const seat of scheduledSeats) {
      const interactiveAt = publicDraft ? room.interactiveAt : room.interactiveAtBySeat[seat];
      const deadlineAt = publicDraft ? room.deadlineAt : room.deadlineAtBySeat[seat];
      if (interactiveAt === null || deadlineAt === null) continue;
      const participant = room.participants[seat];
      const gone = participant?.leftAt !== undefined;
      if (room.settings.timerMode === "whole_draft" && !participant?.bot && !gone) continue;
      const fireAt = gone ? Math.min(deadlineAt, Math.max(interactiveAt, participant.leftAt ?? 0) + leftDelayMs) : participant?.bot ? Math.min(deadlineAt, interactiveAt + botDelayFor(room, seat)) : deadlineAt;
      const delay = Math.max(0, Math.min(2_147_000_000, fireAt - now()));
      const expected = publicDraft ? room.revision : room.offerRevision[seat];
      const timer = setTimeout(() => runAutomatic(room.id, seat, expected), delay);
      timer.unref?.();
      timers.set(timerKey(room.id, seat), timer);
    }
  };

  const transactionalCommand = (roomId: string, token: string, commandIdValue: unknown, payload: unknown, mutate: (room: InternalRoom, seat: ArenaSeat) => void) => {
    ensureOpen();
    return seatCommand(roomId, credentialSeat(roomId, token), commandIdValue, payload, mutate);
  };
  const seatCommand = (roomId: string, seat: ArenaSeat, commandIdValue: unknown, payload: unknown, mutate: (room: InternalRoom, seat: ArenaSeat) => void) => {
    const commandId = requireCommandId(commandIdValue);
    const hash = payloadHash(payload);
    db.exec("BEGIN IMMEDIATE");
    try {
      const room = loadRoom(roomId);
      if (existingCommand(roomId, seat, commandId, hash)) {
        db.exec("COMMIT");
        return { room, seat, duplicate: true };
      }
      mutate(room, seat);
      touch(room);
      saveRoom(room);
      recordCommand(room, seat, commandId, hash);
      db.exec("COMMIT");
      return { room, seat, duplicate: false };
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };

  const finishCommand = (result: { room: InternalRoom; seat: ArenaSeat }) => {
    schedule(result.room);
    const seen: Partial<Record<ArenaSeat, ArenaView>> = {};
    broadcast(result.room.id, result.room, seen);
    return seen[result.seat] ?? viewFor(result.room, result.seat);
  };

  const pickAsSeat = (
    roomId: string,
    seat: ArenaSeat,
    cardKeyValue: unknown,
    formValue: unknown,
    commandIdValue: unknown,
    expectedRevisionValue: unknown,
    automatic: boolean,
    automaticAt?: number,
  ) => {
    const cardKey = requireString(cardKeyValue, "cardKey", 100);
    if (typeof formValue !== "string" || !forms.includes(formValue as ArenaForm)) throw new ArenaError(400, "A valid form is required", "INVALID_FORM");
    const form = formValue as ArenaForm;
    if (!Number.isInteger(expectedRevisionValue)) throw new ArenaError(400, "expectedRevision is required", "INVALID_REVISION");
    const commandId = requireCommandId(commandIdValue);
    const payload = { type: "pick", cardKey, form, expectedRevision: expectedRevisionValue, automatic };
    const hash = payloadHash(payload);
    db.exec("BEGIN IMMEDIATE");
    try {
      const room = loadRoom(roomId);
      if (existingCommand(roomId, seat, commandId, hash)) {
        db.exec("COMMIT");
        return { room, seat, duplicate: true };
      }
      const privateMode = !isPublicDraft(room);
      const expectedRevision = expectedRevisionValue as number;
      const revisionMatches = privateMode
        ? expectedRevision >= room.offerRevision[seat] && expectedRevision <= room.revision
        : expectedRevision >= (room.turnRevision ?? room.revision) && expectedRevision <= room.revision;
      if (!revisionMatches) throw new ArenaError(409, "Room revision changed", "REVISION_CONFLICT");
      if (room.phase !== "drafting" || (privateMode ? room.currentOffers[seat].length === 0 : room.activeSeat !== seat)) {
        throw new ArenaError(409, "This seat has no active pick", "OUT_OF_TURN");
      }
      const timestamp = automaticAt ?? now();
      const interactiveAt = privateMode ? room.interactiveAtBySeat[seat] : room.interactiveAt;
      const deadlineAt = privateMode ? room.deadlineAtBySeat[seat] : room.deadlineAt;
      if (!automatic && interactiveAt !== null && timestamp < interactiveAt) throw new ArenaError(409, "The next pick is not interactive yet", "PRESENTING_PICK");
      if (!automatic && deadlineAt !== null && timestamp >= deadlineAt) throw new ArenaError(409, "The pick deadline passed", "DEADLINE_PASSED");

      const offer = privateMode ? room.currentOffers[seat] : room.boardKeys;
      const stolen = room.settings.mode !== "classic" && canSteal(room, seat, cardKey);
      const position = stolen && privateMode ? room.decks[otherSeat(seat)].findIndex((entry) => entry.cardKey === cardKey) : offer.indexOf(cardKey);
      if (isBanned(room, cardKey)) throw new ArenaError(409, "That card was just banned", "CARD_BANNED");
      if (position < 0) throw new ArenaError(409, "Card is not in the current offer", "CARD_UNAVAILABLE");
      let legal: ArenaForm[];
      let received: ArenaPickEvent["received"];
      if (isMirrorRoom(room)) legal = legalMirrorForms(room, cardKey);
      else if (room.settings.mode === "mega") legal = legalMegaForms(room, seat, cardKey);
      else if (room.settings.mode === "triple") legal = legalTripleForms(room, seat, cardKey);
      else {
        const receivedKey = offer.find((key) => key !== cardKey);
        if (!receivedKey) throw new ArenaError(409, "Classic offer is incomplete", "INVALID_STATE");
        const direction = classicDirection(room, seat, cardKey, receivedKey);
        legal = direction.selectedForms;
        const receivedForm = direction.receivedBySelectedForm.get(form);
        if (receivedForm) {
          const opponent = otherSeat(seat);
          room.decks[opponent].push({ cardKey: receivedKey, form: receivedForm, pickedBy: seat, received: true });
          received = { seat: opponent, cardKey: receivedKey, form: receivedForm };
        }
      }
      if (!legal.includes(form)) throw new ArenaError(409, "Selected card form cannot preserve a legal completion", "ILLEGAL_PICK");
      const entry: ArenaEntry = { cardKey, form, pickedBy: seat, ...(stolen ? { stolen } : {}) };
      if (stolen && privateMode) {
        const trade = bestTrade(room, seat, cardKey);
        if (!trade) throw new ArenaError(409, "Selected card form cannot preserve a legal completion", "ILLEGAL_PICK");
        room.decks[otherSeat(seat)] = trade.deck;
        received = { seat: otherSeat(seat), cardKey: trade.entry.cardKey, form: trade.entry.form };
      } else if (stolen) room.decks[otherSeat(seat)] = room.decks[otherSeat(seat)].filter((held) => held.cardKey !== cardKey);
      if (isMirrorRoom(room)) {
        room.decks.a.push({ ...entry });
        room.decks.b.push({ ...entry });
        if (room.settings.mode === "mega") room.selected[cardKey] = { seat, form };
      } else {
        room.decks[seat].push(entry);
        if (isSnakeRoom(room)) room.selected[cardKey] = { seat, form };
        else room.currentOffers[seat] = [];
      }
      if (room.hover) delete room.hover[seat];
      touch(room);
      if (stolen) room.stole = [...(room.stole ?? []), seat];
      if (stolen && !privateMode) {
        // The victim takes the very next turn, so both decks still end on eight.
        const victim = otherSeat(seat); const turns = megaTurns(room);
        room.turns = [...turns.slice(0, room.events.length + 1), victim, ...turns.slice(room.events.length + 1)];
      }
      room.events.push({ revision: room.revision, seat, cardKey, form, position, at: timestamp, automatic, ...(received ? { received } : {}), ...(stolen ? { stolen } : {}) });
      if (isMirrorRoom(room)) advanceMirror(room, timestamp, presentationDelayMs);
      else if (isSnakeRoom(room)) advanceMega(room, timestamp, presentationDelayMs);
      else advanceSeat(room, seat, timestamp, presentationDelayMs);
      if (!automatic) returned(room, seat);
      saveRoom(room);
      saveResult(room);
      recordCommand(room, seat, commandId, hash);
      db.exec("COMMIT");
      return { room, seat, duplicate: false };
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };

  const legalFormsFor = (room: InternalRoom, seat: ArenaSeat, cardKey: string): ArenaForm[] =>
    isMirrorRoom(room)
      ? legalMirrorForms(room, cardKey)
      : room.settings.mode === "mega"
        ? legalMegaForms(room, seat, cardKey)
        : room.settings.mode === "triple"
          ? legalTripleForms(room, seat, cardKey)
          : classicDirection(room, seat, cardKey, room.currentOffers[seat].find((key) => key !== cardKey) as string).selectedForms;

  const offerKeyFor = (room: InternalRoom, seat: ArenaSeat) => isPublicDraft(room) ? room.events.length : seatPickCount(room, seat);

  const isPublicBot = (room: InternalRoom, seat: ArenaSeat) => room.participants[seat]?.bot === true;

  const automaticChoice = (room: InternalRoom, seat: ArenaSeat) => {
    const keys = isPublicDraft(room)
      ? room.settings.mode === "mega"
        ? room.boardKeys.filter((key) => (!room.selected[key] || canSteal(room, seat, key)) && !isBanned(room, key))
        : room.boardKeys
      : [...liveOffer(room, seat), ...(isOpenTriple(room) ? room.decks[otherSeat(seat)].map((entry) => entry.cardKey).filter((key) => canSteal(room, seat, key)) : [])];
    const lifted = room.hover?.[seat];
    if (lifted && lifted.offerRevision === offerKeyFor(room, seat) && keys.includes(lifted.cardKey)
      && legalFormsFor(room, seat, lifted.cardKey).includes(lifted.form)) return { cardKey: lifted.cardKey, form: lifted.form };
    const cards = cardMap(room);
    const deckOf = (owner: ArenaSeat) => room.decks[owner].flatMap((entry) => cards.get(entry.cardKey) ?? []);
    const own = deckOf(seat);
    const rivalDeck = deckOf(otherSeat(seat));
    const turnsLeft = isSnakeRoom(room) ? nextSeatsFor(room).filter((next) => next === seat).length : deckSize - room.decks[seat].length;
    const classicOpponent = room.settings.mode === "classic" && !isMirrorRoom(room) ? deckOf(otherSeat(seat)) : null;
    let best: { cardKey: string; form: ArenaForm; score: number } | null = null;
    for (const cardKey of keys) {
      const card = cards.get(cardKey);
      if (!card) continue;
      const taste = seededUnit(`${room.seed}:${room.round}:${seat}:${offerKeyFor(room, seat)}:${cardKey}`) * 9;
      // In Classic the card left behind goes to the rival, so a strong leftover counts against the choice.
      const givenKey = classicOpponent ? keys.find((key) => key !== cardKey) : undefined;
      const given = givenKey ? cards.get(givenKey) : undefined;
      const cost = given && classicOpponent ? automaticPickScore(given, "base", classicOpponent) * .35 : 0;
      const taken = canSteal(room, seat, cardKey);
      // Only the bot steals by itself; for a person that would spend something they meant to keep.
      if (taken && !isPublicBot(room, seat)) continue;
      // A steal also hurts the rival, less so in Triple where they get a card back. It has to beat the board by enough, and by less as the turns run out.
      const steal = taken ? automaticPickScore(card, "base", rivalDeck.filter((item) => item.key !== cardKey)) * (isOpenTriple(room) ? .3 : .5) - 6 - turnsLeft * 3 : 0;
      for (const form of legalFormsFor(room, seat, cardKey)) {
        const worth = automaticPickScore(card, form, own);
        const score = (isSabotageRoom(room) ? -worth : worth) + taste - cost + steal;
        if (!best || score > best.score) best = { cardKey, form, score };
      }
    }
    if (best) return { cardKey: best.cardKey, form: best.form };
    return null;
  };

  /** Bans one card for this seat. It is checked against the room as it is now, so a ban and a pick of the same card settle by who came first. */
  const banCard = (room: InternalRoom, seat: ArenaSeat, cardKey: string) => {
    if (!hasTwist(room, "ban")) throw new ArenaError(409, "This draft has no bans", "NO_BANS");
    if (room.phase !== "drafting") throw new ArenaError(409, "Cards can only be banned during the draft", "INVALID_PHASE");
    const rival = otherSeat(seat); const shared = room.settings.mode === "mega";
    const opens = shared ? room.events.length ? null : room.interactiveAt : seatPickCount(room, rival) ? null : room.interactiveAtBySeat[rival];
    if (opens !== null && now() < opens) throw new ArenaError(409, "The cards are still being dealt", "PRESENTING_PICK");
    if (bansLeft(room, seat) <= 0) throw new ArenaError(409, "No bans left", "NO_BANS_LEFT");
    if (isBanned(room, cardKey)) throw new ArenaError(409, "That card is already banned", "CARD_BANNED");
    if (shared ? room.selected[cardKey] : !room.currentOffers[rival].includes(cardKey)) throw new ArenaError(409, "Too late, that card is gone", "CARD_TAKEN");
    if (!canBan(room, seat, cardKey)) {
      throw new ArenaError(409, !shared && room.currentOffers[rival].some((key) => isBanned(room, key)) ? "One ban per offer" : "That card has to stay for both decks to finish", "BAN_REFUSED");
    }
    returned(room, seat);
    // A room from before turns had a revision of their own: this one began no later than now.
    if (shared) room.turnRevision ??= room.revision;
    room.bans = [...(room.bans ?? []), { seat, cardKey, at: now(), revision: room.revision + 1 }];
    if (room.hover?.[rival]?.cardKey === cardKey) delete room.hover[rival];
  };
  const banAs = (roomId: string, seat: ArenaSeat, cardKey: string, commandId: unknown) =>
    finishCommand(seatCommand(roomId, seat, commandId, { type: "ban", cardKey }, (room) => banCard(room, seat, cardKey)));

  /** The bot bans what would help the player most, and leaves alone what it wants itself. */
  function runBotBan(roomId: string, moment: string) {
    if (closed) return;
    try {
      const room = loadRoom(roomId); const plan = botBanFor(room);
      if (!plan || plan.moment !== moment) return;
      const { seat } = plan; const cards = cardMap(room); const rival = otherSeat(seat); const shared = room.settings.mode === "mega";
      const deckOf = (owner: ArenaSeat) => room.decks[owner].flatMap((entry) => cards.get(entry.cardKey) ?? []);
      const theirs = deckOf(rival); const own = deckOf(seat);
      const worth = (cardKey: string, owner: ArenaSeat, deck: ArenaCard[]) => { const card = cards.get(cardKey)!; return Math.max(-99, ...baseLegalForms(room, owner, cardKey).map((form) => automaticPickScore(card, form, deck))); };
      const best = (shared ? room.boardKeys : room.currentOffers[rival]).filter((key) => canBan(room, seat, key))
        .map((key) => ({ key, score: worth(key, rival, theirs) - (shared ? worth(key, seat, own) * .4 : 0) + seededUnit(`${room.seed}:${room.round}:ban:${moment}:${key}`) * 6 }))
        .sort((left, right) => right.score - left.score)[0];
      if (best) banAs(roomId, seat, best.key, `bot-ban:${room.round}:${moment}`);
    } catch (error) {
      if (!(error instanceof ArenaError)) throw error;
      // The room moved on or closed first; the next turn brings another chance.
    }
  }

  function runAutomatic(roomId: string, seat: ArenaSeat, expectedRevision: number) {
    if (closed) return;
    let room: InternalRoom;
    try {
      room = loadRoom(roomId);
      const privateMode = !isPublicDraft(room);
      const stillCurrent = privateMode
        ? room.currentOffers[seat].length > 0 && room.offerRevision[seat] === expectedRevision
        : room.activeSeat === seat && room.revision === expectedRevision;
      if (room.phase !== "drafting" || !stillCurrent) {
        schedule(room);
        return;
      }
      const choice = automaticChoice(room, seat);
      if (!choice) throw new ArenaError(409, "No automatic legal pick exists", "NO_LEGAL_PICK");
      const result = pickAsSeat(roomId, seat, choice.cardKey, choice.form, `automatic:${room.round}:${seat}:${expectedRevision}`, room.revision, true);
      finishCommand(result);
    } catch (error) {
      if (!(error instanceof ArenaError && error.code === "REVISION_CONFLICT")) {
        // A later room command can make an elapsed callback stale; the next command reschedules it.
      }
    }
  }

  function runWholeDraftTimeout(roomId: string, expectedDeadline: number) {
    if (closed) return;
    const eventAt = now();
    let changed = false;
    try {
      for (let step = 0; step < 24; step += 1) {
        const room = loadRoom(roomId);
        if (room.phase !== "drafting" || room.settings.timerMode !== "whole_draft" || room.wholeDraftDeadlineAt !== expectedDeadline) break;
        if (eventAt < expectedDeadline) {
          schedule(room);
          return;
        }
        const seat = isPublicDraft(room)
          ? room.activeSeat
          : seats.find((candidate) => room.currentOffers[candidate].length > 0) ?? null;
        if (!seat) break;
        const choice = automaticChoice(room, seat);
        if (!choice) throw new ArenaError(409, "No automatic legal pick exists", "NO_LEGAL_PICK");
        const sequence = offerKeyFor(room, seat);
        pickAsSeat(
          roomId,
          seat,
          choice.cardKey,
          choice.form,
          `whole-timeout:${room.round}:${seat}:${sequence}`,
          room.revision,
          true,
          eventAt,
        );
        changed = true;
      }
    } catch {
      // Feasibility checks should make this unreachable; committed picks remain durable and retryable.
    } finally {
      try {
        const room = loadRoom(roomId);
        schedule(room);
        if (changed) broadcast(roomId);
      } catch {
        // Room expiry or shutdown after a bounded fill needs no follow-up.
      }
    }
  }

  function runLoadingTimeout(roomId: string) {
    if (closed) return;
    let changed: InternalRoom | null = null;
    db.exec("BEGIN IMMEDIATE");
    try {
      const room = loadRoom(roomId);
      if (room.phase !== "loading") {
        db.exec("COMMIT");
        schedule(room);
        return;
      }
      if (room.loadDeadlineAt !== null && room.loadDeadlineAt > now()) {
        db.exec("COMMIT");
        schedule(room);
        return;
      }
      room.round += 1;
      room.phase = "waiting";
      room.decks = { a: [], b: [] };
      room.boardKeys = [];
      room.selected = {};
      room.remainingPool = [];
      room.currentOffers = { a: [], b: [] };
      room.offerQueues = { a: [], b: [] };
      room.sharedOfferQueue = [];
      room.offerRevision = { a: 0, b: 0 };
      room.activeSeat = null;
      room.pickNumber = 0;
      room.startedAt = null;
      room.interactiveAt = null;
      room.deadlineAt = null;
      room.interactiveAtBySeat = { a: null, b: null };
      room.deadlineAtBySeat = { a: null, b: null };
      room.wholeDraftDeadlineAt = null;
      room.loadDeadlineAt = null;
      room.events = [];
      clearRound(room);
      for (const participant of Object.values(room.participants)) {
        if (!participant) continue;
        participant.ready = participant.bot;
        participant.loaded = participant.bot;
      }
      touch(room);
      saveRoom(room);
      db.exec("COMMIT");
      changed = room;
    } catch (error) {
      db.exec("ROLLBACK");
      if (!(error instanceof ArenaError && (error.code === "ROOM_NOT_FOUND" || error.code === "ROOM_EXPIRED"))) throw error;
    }
    if (changed) {
      schedule(changed);
      broadcast(changed.id);
    }
  }

  const makeToken = () => Buffer.from(random(32)).toString("base64url");
  const makeInvite = () => Buffer.from(random(6)).toString("base64url").replace(/[-_]/g, "").slice(0, 8).toUpperCase();
  const allocateInviteCode = () => {
    for (let attempts = 0; attempts < 10; attempts += 1) {
      const candidate = makeInvite();
      const exists = db.prepare("SELECT 1 AS found FROM arena_rooms WHERE invite_code = ?").get(candidate);
      if (!exists && candidate.length >= 6) return candidate;
    }
    throw new ArenaError(503, "Could not allocate an invite code", "INVITE_UNAVAILABLE");
  };

  const normalizeSettings = (input: unknown) => {
    ensureOpen();
    return sanitizeSettings(input, DEFAULT_ARENA_SETTINGS, current.cards);
  };

  const normalizeCollection = (input: unknown) => {
    ensureOpen();
    return sanitizeCollection(input, catalogKeys);
  };

  const createInvitedRoom = (input: CreateInvitedRoomInput): CreateInvitedRoomResult => {
    ensureOpen();
    const operationId = requireString(input.operationId, "operationId", 100);
    const settings = sanitizeSettings(input.settings, DEFAULT_ARENA_SETTINGS, current.cards);
    const host = {
      name: requireString(input.host?.name, "host name", 32),
      collection: sanitizeCollection(input.host?.collection, catalogKeys),
      tokenHash: requireString(input.host?.tokenHash, "host tokenHash", 64),
    };
    const guest = {
      name: requireString(input.guest?.name, "guest name", 32),
      collection: sanitizeCollection(input.guest?.collection, catalogKeys),
      tokenHash: requireString(input.guest?.tokenHash, "guest tokenHash", 64),
    };
    if (!/^[a-f0-9]{64}$/.test(host.tokenHash) || !/^[a-f0-9]{64}$/.test(guest.tokenHash)) {
      throw new ArenaError(400, "Invited room token hashes must be 64 lowercase hexadecimal characters", "INVALID_TOKEN_HASH");
    }
    if (host.tokenHash === guest.tokenHash) throw new ArenaError(400, "Invited room seats require distinct token hashes", "INVALID_TOKEN_HASH");
    const pairKey = input.pairKey === undefined ? undefined : requireString(input.pairKey, "pairKey", 64);
    if (pairKey !== undefined && !/^[a-f0-9]{64}$/.test(pairKey)) throw new ArenaError(400, "pairKey must be a 64-character lowercase hexadecimal hash", "INVALID_PAIR_KEY");
    const normalizedPayload = { settings, host, guest, ...(pairKey ? { pairKey } : {}) };
    const hash = payloadHash(normalizedPayload);
    db.exec("BEGIN IMMEDIATE");
    try {
      const existing = db.prepare("SELECT payload_hash, room_id FROM arena_invited_operations WHERE operation_id = ?").get(operationId) as unknown as InvitedOperationRow | undefined;
      if (existing) {
        if (existing.payload_hash !== hash) throw new ArenaError(409, "operationId was already used for a different invited room", "OPERATION_ID_REUSED");
        const room = loadRoom(existing.room_id);
        db.exec("COMMIT");
        return { roomId: room.id, hostRoom: viewFor(room, "a"), guestRoom: viewFor(room, "b") };
      }
      const timestamp = now();
      const id = randomUUID();
      const inviteCode = allocateInviteCode();
      const room: InternalRoom = {
        schema: 2,
        id,
        inviteCode,
        catalogVersion: current.version,
        catalogUpdatedAt: current.updatedAt,
        catalogCards: clone(current.cards),
        seed: Buffer.from(random(16)).toString("hex"),
        round: 1,
        revision: 1,
        phase: "waiting",
        settings,
        practice: false,
        participants: {
          a: { seat: "a", name: host.name, ready: false, loaded: false, bot: false, collection: host.collection },
          b: { seat: "b", name: guest.name, ready: false, loaded: false, bot: false, collection: guest.collection },
        },
        decks: { a: [], b: [] },
        boardKeys: [],
        selected: {},
        remainingPool: [],
        currentOffers: { a: [], b: [] },
        offerQueues: { a: [], b: [] },
        sharedOfferQueue: [],
        offerRevision: { a: 0, b: 0 },
        megaStarter: null,
        ...(pairKey ? { megaPairKey: pairKey } : {}),
        activeSeat: null,
        pickNumber: 0,
        totalPicks: totalPicksFor(settings),
        startedAt: null,
        interactiveAt: null,
        deadlineAt: null,
        interactiveAtBySeat: { a: null, b: null },
        deadlineAtBySeat: { a: null, b: null },
        wholeDraftDeadlineAt: null,
        loadDeadlineAt: null,
        events: [],
        createdAt: timestamp,
        updatedAt: timestamp,
        expiresAt: timestamp + roomTtlMs,
      };
      db.prepare("INSERT INTO arena_rooms(id, invite_code, state_json, updated_at, expires_at) VALUES(?,?,?,?,?)").run(
        id,
        inviteCode,
        JSON.stringify(room),
        timestamp,
        room.expiresAt,
      );
      db.prepare("INSERT INTO arena_credentials(room_id, seat, token_hash, created_at) VALUES(?,?,?,?)").run(id, "a", host.tokenHash, timestamp);
      db.prepare("INSERT INTO arena_credentials(room_id, seat, token_hash, created_at) VALUES(?,?,?,?)").run(id, "b", guest.tokenHash, timestamp);
      db.prepare("INSERT INTO arena_invited_operations(operation_id, payload_hash, room_id, created_at) VALUES(?,?,?,?)").run(operationId, hash, id, timestamp);
      db.exec("COMMIT");
      return { roomId: id, hostRoom: viewFor(room, "a"), guestRoom: viewFor(room, "b") };
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };

  const createRoom = (input: CreateRoomInput): ArenaSessionResponse => {
    ensureOpen();
    const name = requireString(input.name, "name", 32);
    const settings = sanitizeSettings(input.settings, DEFAULT_ARENA_SETTINGS, current.cards);
    const practice = input.practice === undefined ? false : input.practice;
    if (typeof practice !== "boolean") throw new ArenaError(400, "practice must be boolean", "INVALID_INPUT");
    const collection = sanitizeCollection(input.collection, catalogKeys);
    const tag = optionalTag(input.tag);
    const timestamp = now();
    const id = randomUUID();
    const token = makeToken();
    const inviteCode = allocateInviteCode();
    const room: InternalRoom = {
      schema: 2,
      id,
      inviteCode,
      catalogVersion: current.version,
      catalogUpdatedAt: current.updatedAt,
      catalogCards: clone(current.cards),
      seed: Buffer.from(random(16)).toString("hex"),
      round: 1,
      revision: 1,
      phase: "waiting",
      settings,
      practice,
      participants: {
        a: { seat: "a", name, ready: input.ready === true && !practice, loaded: false, bot: false, collection, ...(tag ? { tag } : {}) },
        ...(practice ? { b: { seat: "b" as const, name: "Bot", ready: true, loaded: true, bot: true, collection: defaultCollection() } } : {}),
      },
      decks: { a: [], b: [] },
      boardKeys: [],
      selected: {},
      remainingPool: [],
      currentOffers: { a: [], b: [] },
      offerQueues: { a: [], b: [] },
      sharedOfferQueue: [],
      offerRevision: { a: 0, b: 0 },
      megaStarter: null,
      activeSeat: null,
      pickNumber: 0,
      totalPicks: totalPicksFor(settings),
      startedAt: null,
      interactiveAt: null,
      deadlineAt: null,
      interactiveAtBySeat: { a: null, b: null },
      deadlineAtBySeat: { a: null, b: null },
      wholeDraftDeadlineAt: null,
      loadDeadlineAt: null,
      events: [],
      createdAt: timestamp,
      updatedAt: timestamp,
      expiresAt: timestamp + roomTtlMs,
    };
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("INSERT INTO arena_rooms(id, invite_code, state_json, updated_at, expires_at) VALUES(?,?,?,?,?)").run(
        id,
        inviteCode,
        JSON.stringify(room),
        timestamp,
        room.expiresAt,
      );
      db.prepare("INSERT INTO arena_credentials(room_id, seat, token_hash, created_at) VALUES(?,?,?,?)").run(id, "a", sha256(token), timestamp);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return { credential: { roomId: id, seat: "a", token }, room: viewFor(room, "a") };
  };

  const previewInvite = (inviteCode: string): ArenaInvitePreview => {
    const row = db.prepare("SELECT state_json FROM arena_rooms WHERE invite_code = ?").get(inviteCode) as unknown as RoomRow | undefined;
    if (!row) throw new ArenaError(404, "Invite code not found", "INVITE_NOT_FOUND");
    const room = decodeRoom(row.state_json);
    if (room.expiresAt <= now()) throw new ArenaError(410, "Room expired", "ROOM_EXPIRED");
    const host = room.participants.a;
    const tag = host?.tag ?? host?.collection.profile?.tag;
    return { roomId: room.id, hostName: host?.name ?? "", ...(tag ? { hostTag: tag } : {}), settings: clone(room.settings), open: !room.practice && room.phase === "waiting" && !room.participants.b };
  };

  /** Deals when both seats are ready. A pool that cannot be dealt leaves the room waiting and is reported by the next ready. */
  const dealIfReady = (room: InternalRoom, strict: boolean) => {
    if (!room.participants.a?.ready || !room.participants.b?.ready) return room;
    const next = clone(room);
    try {
      next.settings = sanitizeSettings(next.settings, DEFAULT_ARENA_SETTINGS, next.catalogCards);
      prepareDraft(next, now(), loadingTimeoutMs);
      return next;
    } catch (error) {
      if (strict || !(error instanceof ArenaError)) throw error;
      for (const participant of Object.values(room.participants)) if (participant && !participant.bot) participant.ready = false;
      return room;
    }
  };

  function joinRoom(input: { inviteCode: unknown; preview: true }): ArenaInvitePreview;
  function joinRoom(input: JoinRoomInput): ArenaSessionResponse;
  function joinRoom(input: JoinRoomInput | { inviteCode: unknown; preview: true }): ArenaSessionResponse | ArenaInvitePreview {
    ensureOpen();
    const inviteCode = normalizeCode(input.inviteCode);
    if ("preview" in input && input.preview === true) return previewInvite(inviteCode);
    if (!("name" in input)) throw new ArenaError(400, "name is required", "INVALID_INPUT");
    const name = requireString(input.name, "name", 32);
    const token = makeToken();
    db.exec("BEGIN IMMEDIATE");
    try {
      const row = db.prepare("SELECT state_json FROM arena_rooms WHERE invite_code = ?").get(inviteCode) as unknown as RoomRow | undefined;
      if (!row) throw new ArenaError(404, "Invite code not found", "INVITE_NOT_FOUND");
      let room = decodeRoom(row.state_json);
      if (room.expiresAt <= now()) throw new ArenaError(410, "Room expired", "ROOM_EXPIRED");
      if (room.practice) throw new ArenaError(409, "Practice rooms already have an opponent", "ROOM_FULL");
      if (room.phase !== "waiting" || room.participants.b) throw new ArenaError(409, "Room is full or already started", "ROOM_FULL");
      const collection = roomCollection(input.collection, room);
      const tag = optionalTag(input.tag);
      room.participants.b = { seat: "b", name, ready: input.ready === true, loaded: false, bot: false, collection, ...(tag ? { tag } : {}) };
      room = dealIfReady(room, false);
      touch(room);
      saveRoom(room);
      db.prepare("INSERT INTO arena_credentials(room_id, seat, token_hash, created_at) VALUES(?,?,?,?)").run(room.id, "b", sha256(token), now());
      db.exec("COMMIT");
      schedule(room);
      broadcast(room.id);
      return { credential: { roomId: room.id, seat: "b", token }, room: viewFor(room, "b") };
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  const setReady = (roomId: string, token: string, input: { ready: unknown; commandId: unknown }) => {
    if (typeof input.ready !== "boolean") throw new ArenaError(400, "ready must be boolean", "INVALID_INPUT");
    const result = transactionalCommand(roomId, token, input.commandId, { type: "ready", ready: input.ready }, (room, seat) => {
      if (room.phase !== "waiting") throw new ArenaError(409, "Ready state can only change while waiting", "INVALID_PHASE");
      const participant = room.participants[seat];
      if (!participant || participant.bot) throw new ArenaError(403, "This seat cannot change ready state", "FORBIDDEN");
      participant.ready = input.ready as boolean;
      participant.loaded = false;
      if (room.participants.a?.ready && room.participants.b?.ready) {
        // Canonicalize old waiting-room settings immediately before a new deal.
        // Active boards remain untouched; rematches use the same normalization.
        room.settings = sanitizeSettings(room.settings, DEFAULT_ARENA_SETTINGS, room.catalogCards);
        prepareDraft(room, now(), loadingTimeoutMs);
      }
    });
    return finishCommand(result);
  };

  const setLoaded = (roomId: string, token: string, input: { commandId: unknown }) => {
    ensureOpen();
    credentialSeat(roomId, token);
    const existing = loadRoom(roomId);
    if (existing.phase === "loading" && existing.loadDeadlineAt !== null && existing.loadDeadlineAt <= now()) {
      runLoadingTimeout(roomId);
      throw new ArenaError(409, "Asset loading window expired; ready again to retry", "LOADING_EXPIRED");
    }
    const result = transactionalCommand(roomId, token, input.commandId, { type: "loaded" }, (room, seat) => {
      if (room.phase !== "loading") throw new ArenaError(409, "The room is not preparing assets", "INVALID_PHASE");
      const participant = room.participants[seat];
      if (!participant || participant.bot) throw new ArenaError(403, "This seat cannot acknowledge loading", "FORBIDDEN");
      participant.loaded = true;
      startIfLoaded(room);
    });
    return finishCommand(result);
  };

  const startIfLoaded = (room: InternalRoom) => {
    if (room.phase !== "loading" || !room.participants.a?.loaded || !room.participants.b?.loaded) return;
    commitMegaStarter(room);
    activatePreparedDraft(room, now(), initialDealMsFor(room.settings.mode));
  };

  const updateSeat = (roomId: string, seat: ArenaSeat, change: (room: InternalRoom) => boolean) => {
    db.exec("BEGIN IMMEDIATE");
    let changed: InternalRoom | null = null;
    try {
      const room = loadRoom(roomId);
      if (change(room)) { room.updatedAt = now(); saveRoom(room); changed = room; }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    if (changed) { schedule(changed); broadcast(roomId, changed); }
  };

  const leave = (roomId: string, token: string) => {
    ensureOpen();
    const seat = credentialSeat(roomId, token);
    lastRead.delete(`${roomId}:${seat}`);
    updateSeat(roomId, seat, (room) => {
      const participant = room.participants[seat];
      // A lobby has no clock to hurry; the player just comes back to it.
      if (!participant || participant.bot || room.practice || participant.leftAt !== undefined || room.phase === "waiting") return false;
      participant.leftAt = now();
      if (room.phase === "complete") room.rematch = (room.rematch ?? []).filter((asked) => asked !== seat);
      if (room.phase === "loading") {
        participant.loaded = true;
        startIfLoaded(room);
        // The deal expects picks from the next revision on.
        if (room.phase !== "loading") touch(room);
      }
      return true;
    });
  };

  const hover = (roomId: string, seat: ArenaSeat, cardKeyValue: unknown, formValue: unknown) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const room = loadRoom(roomId);
      const active = room.phase === "drafting" && (isPublicDraft(room) ? room.activeSeat === seat : room.currentOffers[seat].length > 0);
      if (!active) throw new ArenaError(409, "This seat has no active pick", "OUT_OF_TURN");
      const next = { ...room.hover };
      delete next[seat];
      if (cardKeyValue !== null) {
        const cardKey = requireString(cardKeyValue, "cardKey", 100);
        if (typeof formValue !== "string" || !forms.includes(formValue as ArenaForm)) throw new ArenaError(400, "A valid form is required", "INVALID_FORM");
        const offer = isPublicDraft(room) ? room.boardKeys : room.currentOffers[seat];
        if (!offer.includes(cardKey) && !canSteal(room, seat, cardKey)) throw new ArenaError(409, "Card is not in the current offer", "CARD_UNAVAILABLE");
        if (!legalFormsFor(room, seat, cardKey).includes(formValue as ArenaForm)) throw new ArenaError(409, "Selected card form cannot preserve a legal completion", "ILLEGAL_PICK");
        next[seat] = { cardKey, form: formValue as ArenaForm, offerRevision: offerKeyFor(room, seat) };
      }
      // The revision stays put: the rival must not see that anything changed, and a real pick must still match it.
      room.hover = next;
      saveRoom(room);
      db.exec("COMMIT");
      return viewFor(room, seat);
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };

  const pick = (roomId: string, token: string, input: { cardKey: unknown; form?: unknown; commandId: unknown; expectedRevision?: unknown; hover?: unknown }) => {
    ensureOpen();
    const seat = credentialSeat(roomId, token);
    if (input.hover === true) return hover(roomId, seat, input.cardKey, input.form);
    const existingRoom = loadRoom(roomId);
    const commandId = requireCommandId(input.commandId);
    const commandPayload = { type: "pick", cardKey: input.cardKey, form: input.form, expectedRevision: input.expectedRevision, automatic: false };
    const publicDraft = isPublicDraft(existingRoom);
    const deadlineAt = publicDraft ? existingRoom.deadlineAt : existingRoom.deadlineAtBySeat[seat];
    const expected = publicDraft ? existingRoom.revision : existingRoom.offerRevision[seat];
    if (!existingCommand(roomId, seat, commandId, payloadHash(commandPayload)) && existingRoom.phase === "drafting" && deadlineAt !== null && now() >= deadlineAt) {
      if (existingRoom.settings.timerMode === "whole_draft" && existingRoom.wholeDraftDeadlineAt !== null) {
        runWholeDraftTimeout(roomId, existingRoom.wholeDraftDeadlineAt);
      } else {
        runAutomatic(roomId, publicDraft ? existingRoom.activeSeat ?? seat : seat, expected);
      }
      throw new ArenaError(409, "The pick deadline passed and an automatic pick was committed", "DEADLINE_PASSED");
    }
    return finishCommand(pickAsSeat(roomId, seat, input.cardKey, input.form, commandId, input.expectedRevision, false));
  };

  const ban = (roomId: string, token: string, input: { cardKey: unknown; commandId: unknown }) => {
    ensureOpen();
    return banAs(roomId, credentialSeat(roomId, token), requireString(input.cardKey, "cardKey", 100), input.commandId);
  };

  const setCollection = (roomId: string, token: string, input: { collection: unknown; commandId: unknown }) => {
    const result = transactionalCommand(roomId, token, input.commandId, { type: "collection", collection: input.collection }, (room, seat) => {
      if (room.phase !== "waiting") throw new ArenaError(409, "Collection can only change while waiting", "INVALID_PHASE");
      const participant = room.participants[seat];
      if (!participant || participant.bot) throw new ArenaError(403, "This seat cannot change collection", "FORBIDDEN");
      participant.collection = roomCollection(input.collection, room);
      participant.ready = false;
      participant.loaded = false;
    });
    return finishCommand(result);
  };

  const setSettings = (roomId: string, token: string, input: { settings: unknown; commandId: unknown }) => {
    const result = transactionalCommand(roomId, token, input.commandId, { type: "settings", settings: input.settings }, (room, seat) => {
      if (seat !== "a") throw new ArenaError(403, "Only the host can change settings", "FORBIDDEN");
      if (room.phase !== "waiting") throw new ArenaError(409, "Settings can only change while waiting", "INVALID_PHASE");
      room.settings = sanitizeSettings(input.settings, room.settings, room.catalogCards);
      for (const participant of Object.values(room.participants)) {
        // A host alone in the room stays ready; a guest who already joined gets to see the new rules first.
        if (!participant || participant.bot || !room.participants.b) continue;
        participant.ready = false;
        participant.loaded = false;
      }
      room.totalPicks = totalPicksFor(room.settings);
    });
    return finishCommand(result);
  };

  const rematch = (roomId: string, token: string, input: { commandId: unknown }) => {
    const result = transactionalCommand(roomId, token, input.commandId, { type: "rematch" }, (room, seat) => {
      if (room.phase !== "complete") throw new ArenaError(409, "Rematch is available after the draft completes", "INVALID_PHASE");
      // Decks stay on screen until both players ask; the second request deals straight away.
      const asked = new Set(room.rematch ?? []).add(seat);
      returned(room, seat);
      room.rematch = seats.filter((candidate) => asked.has(candidate));
      if (seats.some((candidate) => !room.participants[candidate]?.bot && !asked.has(candidate))) return;
      delete room.rematch;
      clearRound(room);
      room.settings = sanitizeSettings(room.settings, DEFAULT_ARENA_SETTINGS, room.catalogCards);
      room.round += 1;
      // The completed starter, not host status, determines the rematch opener.
      // It is committed to a pair cursor only after both seats load again.
      room.megaStarter = isSnakeRoom(room)
        ? otherSeat(room.megaStarter ?? "a")
        : null;
      room.phase = "waiting";
      room.decks = { a: [], b: [] };
      room.boardKeys = [];
      room.selected = {};
      room.remainingPool = [];
      room.currentOffers = { a: [], b: [] };
      room.offerQueues = { a: [], b: [] };
      room.sharedOfferQueue = [];
      room.offerRevision = { a: 0, b: 0 };
      room.activeSeat = null;
      room.pickNumber = 0;
      room.totalPicks = totalPicksFor(room.settings);
      room.startedAt = null;
      room.interactiveAt = null;
      room.deadlineAt = null;
      room.interactiveAtBySeat = { a: null, b: null };
      room.deadlineAtBySeat = { a: null, b: null };
      room.wholeDraftDeadlineAt = null;
      room.loadDeadlineAt = null;
      room.events = [];
      for (const participant of Object.values(room.participants)) {
        if (!participant) continue;
        participant.ready = true;
        participant.loaded = participant.bot;
      }
      // Rules that no longer deal put the pair back in the lobby, where the host can change them.
      Object.assign(room, dealIfReady(room, false));
    });
    return finishCommand(result);
  };

  const subscribe = (roomId: string, token: string, send: (view: ArenaView) => void, closeSubscriber: () => void) => {
    ensureOpen();
    const seat = credentialSeat(roomId, token);
    const room = loadRoom(roomId);
    let bySeat = subscribers.get(roomId);
    if (!bySeat) {
      bySeat = new Map();
      subscribers.set(roomId, bySeat);
    }
    let seatSubscribers = bySeat.get(seat);
    if (!seatSubscribers) {
      seatSubscribers = new Set();
      bySeat.set(seat, seatSubscribers);
    }
    const subscriber = { send, close: closeSubscriber };
    seatSubscribers.add(subscriber);
    if (room.participants[seat]?.leftAt !== undefined) updateSeat(roomId, seat, (current) => returned(current, seat));
    send(viewFor(loadRoom(roomId), seat));
    broadcast(roomId);
    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      seatSubscribers?.delete(subscriber);
      if (seatSubscribers?.size === 0) {
        bySeat?.delete(seat);
        lastRead.delete(`${roomId}:${seat}`);
      }
      if (bySeat?.size === 0) subscribers.delete(roomId);
      else broadcast(roomId);
    };
  };

  const close = () => {
    if (closed) return;
    closed = true;
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    for (const roomSubscribers of subscribers.values()) {
      for (const seatSubscribers of roomSubscribers.values()) {
        for (const subscriber of seatSubscribers) {
          try {
            subscriber.close();
          } catch {
            // Closing one transport must not prevent database shutdown.
          }
        }
      }
    }
    subscribers.clear();
    db.close();
  };

  // Resume every unexpired drafting room from its persisted deadline.
  const draftingRows = db.prepare("SELECT state_json FROM arena_rooms WHERE expires_at > ?").all(now()) as unknown as RoomRow[];
  for (const row of draftingRows) {
    try {
      const room = decodeRoom(row.state_json);
      if (room.phase === "drafting" || room.phase === "loading") schedule(room);
    } catch {
      // One damaged local room must not prevent healthy rooms from resuming.
    }
  }

  return {
    get catalog() { return clone(current); },
    updateCatalog,
    normalizeSettings,
    normalizeCollection,
    createInvitedRoom,
    rebindInvitedSeat,
    createRoom,
    joinRoom,
    getRoomCatalog,
    getView,
    setReady,
    setLoaded,
    pick,
    ban,
    setCollection,
    setSettings,
    rematch,
    leave,
    result,
    subscribe,
    close,
  };
};
