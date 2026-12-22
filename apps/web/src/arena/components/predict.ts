import type { ArenaCell, ArenaEntry, ArenaForm, ArenaSeat, ArenaView } from "@draft-royale/shared";
import { twistOf } from "./rules";

/** Something this player has done that the server has not answered yet. */
export type Move = { id: number; kind: "pick"; cardKey: string; form: ArenaForm; pickNumber: number } | { id: number; kind: "ban"; cardKey: string };
export const otherSeat = (seat: ArenaSeat): ArenaSeat => seat === "a" ? "b" : "a";
/** The deck a seat's picks go into. */
export const deckSeat = (room: Pick<ArenaView, "settings">, seat: ArenaSeat): ArenaSeat => twistOf(room.settings) === "sabotage" ? otherSeat(seat) : seat;
/** Whether a cell is one of the cards this player chooses from. Cards the rival already holds are listed too when they can be stolen. */
export const isOwnCell = (room: Pick<ArenaView, "settings" | "viewer">, cell: ArenaCell) => cell.offeredTo === undefined ? room.settings.mode === "mega" || Boolean(room.settings.mirrorMode) || cell.selectedBy === null : cell.offeredTo === room.viewer;

/** The room as it will look once the server agrees. A move it has already answered, or can no longer allow, changes nothing. */
export function predict(room: ArenaView, move: Move): ArenaView {
  if (room.phase !== "drafting") return room;
  const cell = room.board.find((item) => item.cardKey === move.cardKey && (move.kind === "pick" ? item.offeredTo !== otherSeat(room.viewer) : item.bannable));
  if (!cell || cell.bannedBy) return room;
  if (move.kind === "ban") return {
    ...room,
    board: room.board.map((item) => { if (item !== cell) return item; const next: ArenaCell = { ...item, bannedBy: room.viewer, legalForms: [] }; delete next.bannable; return next; }),
    participants: room.participants.map((player) => player.seat === room.viewer && player.bansLeft ? { ...player, bansLeft: player.bansLeft - 1 } : player),
  };
  if (room.activeSeat !== room.viewer || room.pickNumber !== move.pickNumber || !cell.legalForms.includes(move.form)) return room;
  const { viewer } = room; const rival = otherSeat(viewer); const mirror = Boolean(room.settings.mirrorMode); const mega = room.settings.mode === "mega";
  const stolen = cell.selectedBy !== null; const entry: ArenaEntry = { cardKey: move.cardKey, form: move.form, pickedBy: viewer, ...(stolen ? { stolen: true } : {}) };
  const into = mirror ? [viewer, rival] : [deckSeat(room, viewer)];
  // Only a board both sides pick from passes the turn along; a private offer or a blind board is always this player's.
  const shared = mirror || (mega && twistOf(room.settings) !== "blind"); const nextSeats = room.nextSeats?.slice(1);
  return {
    ...room,
    board: room.board.map((item) => item === cell ? { ...item, selectedBy: into[0]!, selectedForm: move.form, legalForms: [] } : item),
    participants: room.participants.map((player) => {
      const lost = stolen && player.seat === rival; if (!into.includes(player.seat) && !lost) return player;
      const deck = lost ? player.deck.filter((item) => item.cardKey !== move.cardKey) : [...player.deck, entry];
      return { ...player, deck, deckCount: player.deckCount + (lost ? -1 : 1), ...(stolen && !lost && player.canSteal ? { canSteal: false } : {}) };
    }),
    activeSeat: !shared ? viewer : nextSeats ? nextSeats[0] ?? null : rival,
    pickNumber: Math.min(room.totalPicks, room.pickNumber + 1),
    ...(nextSeats ? { nextSeats } : {}),
  };
}
