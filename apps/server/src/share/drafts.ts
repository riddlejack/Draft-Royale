import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { arenaDraftName, battleLabel, deckSlots, isChampionCard, type ArenaCard, type ArenaForm, type ArenaMode } from "@draft-royale/shared";
import type { DraftResult } from "./scenes.js";

interface StoredEntry { cardKey: string; form: ArenaForm }
interface StoredRoom {
  phase: string; 
  settings: { mode: string; offerSize?: number; mirrorMode?: boolean; blind?: boolean; twist?: string; battleMode?: string };
  participants: Record<string, { name?: string } | null | undefined>;
  decks?: Record<string, StoredEntry[]>; catalogCards?: { key: string; elixir: unknown; forms: ArenaCard["forms"] }[];
}
const modeName = (settings: StoredRoom["settings"]) => settings.mirrorMode === true ? "Same deck"
  : ["mega", "triple", "classic"].includes(settings.mode) ? `${arenaDraftName({ ...settings, mode: settings.mode as ArenaMode })} Draft` : "Draft";
const ROOM_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** A finished draft: its room and which round of it. Links from before rounds were kept name the room alone. */
const RESULT_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}(-[1-9]\d{0,5})?$/i;
export const isRoomId = (id: string) => ROOM_ID.test(id);
export const isResultId = (id: string) => RESULT_ID.test(id);

/** Reads finished drafts from the arena database. Anything still being drafted is treated as if it did not exist. */
export class Drafts {
  private database: DatabaseSync | null = null;
  constructor(private readonly path: string | null) {}
  result(id: string): DraftResult | null {
    if (!isResultId(id)) return null;
    const row = this.finished(id.toLowerCase()) ?? (isRoomId(id) ? this.read("id", id.toLowerCase()) : null);
    return row ? readResult(row.room, row.at) : null;
  }
  /** Whether this names a room that has not finished a draft yet. */
  isOpen(id: string): boolean { return isRoomId(id) && this.read("id", id.toLowerCase()) !== null; }
  /** What kind of draft an invite code leads to. Nothing else about the room is told. */
  inviteMode(code: string): string | null { const row = this.read("invite_code", code.toUpperCase()); return row && modeName(row.room.settings); }
  /** A bare room id means the first round that finished there, so an old link keeps showing what it was posted with. */
  private finished(id: string): { room: StoredRoom; at: number } | null {
    try {
      const row = this.open()?.prepare(isRoomId(id) ? "SELECT state_json, finished_at FROM arena_results WHERE room_id = ? ORDER BY rowid LIMIT 1" : "SELECT state_json, finished_at FROM arena_results WHERE id = ?")
        .get(id) as { state_json: string; finished_at: number } | undefined;
      return row ? { room: JSON.parse(row.state_json) as StoredRoom, at: row.finished_at } : null;
    } catch { return null; }
  }
  private open() {
    if (!this.path) return null;
    if (!this.database) { if (!existsSync(this.path)) return null; this.database = new DatabaseSync(this.path, { readOnly: true }); this.database.exec("PRAGMA busy_timeout = 1000"); }
    return this.database;
  }
  private read(column: "id" | "invite_code", value: string): { room: StoredRoom; at: number } | null {
    try {
      const row = this.open()?.prepare(`SELECT state_json, updated_at FROM arena_rooms WHERE ${column} = ?`).get(value) as { state_json: string; updated_at: number } | undefined;
      return row ? { room: JSON.parse(row.state_json) as StoredRoom, at: row.updated_at } : null;
    } catch { return null; }
  }
  close() { this.database?.close(); this.database = null; }
}

export function readResult(room: StoredRoom, at: number): DraftResult | null {
  if (room.phase !== "complete") return null;
  const cards = new Map((room.catalogCards ?? []).map((card) => [card.key, card]));
  const costs = new Map((room.catalogCards ?? []).map((card) => [card.key, card.elixir]));
  const players = ["a", "b"].flatMap((seat) => {
    const deck = room.decks?.[seat] ?? []; const name = room.participants[seat]?.name;
    if (!name || deck.length !== 8) return [];
    const known = deck.map((entry) => costs.get(entry.cardKey)).filter((cost): cost is number => typeof cost === "number");
    return [{ name, cards: deckSlots(deck, (entry) => isChampionCard(cards.get(entry.cardKey))).flatMap((entry) => entry ? [{ key: entry.cardKey, form: entry.form }] : []), elixir: known.length === 8 ? known.reduce((sum, cost) => sum + cost, 0) / 8 : null }];
  });
  if (players.length !== 2) return null;
  const shared = room.settings.mirrorMode === true;
  return { players, shared, mode: modeName(room.settings), battle: battleLabel(room.settings.battleMode ?? ""), at };
}
