import { storage } from "../../arena/client";
import { emptySlots, filled, type Slots } from "../../arena/decks/deckForms";

/* The board in Build. It outlives the page, because phones drop a tab while the game is open. */
const KEY = "build-board";
const FORMS = new Set(["base", "evolution", "hero"]);
export function parseBoard(value: unknown): Slots | null {
  if (!Array.isArray(value) || value.length !== emptySlots().length) return null;
  const slots = value.map((slot: { id?: unknown; form?: unknown } | null) => slot && Number.isInteger(slot.id) && FORMS.has(slot.form as string) ? { id: slot.id, form: slot.form } : null) as Slots;
  return filled(slots).length ? slots : null;
}
export const readBoard = () => parseBoard(storage.get<unknown>(KEY, null));
export const keepBoard = (slots: Slots) => storage.set(KEY, slots);
/** "New deck" starts empty after a finished deck, and carries on with an unfinished one. */
export function dropFinishedBoard() { const board = readBoard(); if (board && filled(board).length === board.length) storage.set(KEY, null); }
