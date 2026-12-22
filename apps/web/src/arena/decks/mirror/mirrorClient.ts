import type { DeckDefinition, MirrorPlaylistKey, MirrorRoomCommand, MirrorRoomCredential, MirrorRoomSessionResponse, MirrorRoomView } from "@draft-royale/shared";

export class MirrorRoomApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) { super(message); }
}

async function request<T>(path: string, options: { body?: unknown; credential?: MirrorRoomCredential; signal?: AbortSignal } = {}): Promise<T> {
  const response = await fetch(`/api/mirror${path}`, {
    method: options.body === undefined ? "GET" : "POST",
    headers: {
      ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(options.credential ? { Authorization: `Bearer ${options.credential.token}` } : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal ?? AbortSignal.timeout(15_000),
  });
  let data: unknown;
  try { data = await response.json(); } catch { data = {}; }
  if (!response.ok) {
    const error = data && typeof data === "object" ? data as { error?: unknown; code?: unknown } : {};
    throw new MirrorRoomApiError(typeof error.error === "string" ? error.error : "This room is not answering. Try again.", response.status, typeof error.code === "string" ? error.code : undefined);
  }
  return data as T;
}

export const createMirrorRoom = (name: string, playlist: MirrorPlaylistKey = "classics", deck?: DeckDefinition) => request<MirrorRoomSessionResponse>("/rooms", { body: { name, playlist, ...(deck ? { deck } : {}) } });
export const joinMirrorRoom = (name: string, code: string) => request<MirrorRoomSessionResponse>("/join", { body: { name, code: code.trim().toUpperCase() } });
export const getMirrorInvite = (code: string, signal?: AbortSignal) => request<{ hostName: string; full: boolean }>(`/invite/${encodeURIComponent(code.trim().toUpperCase())}`, { signal });
export const getMirrorRoom = (credential: MirrorRoomCredential, signal?: AbortSignal) => request<{ room: MirrorRoomView }>(`/rooms/${encodeURIComponent(credential.roomId)}`, { credential, signal });
export const commandMirrorRoom = (credential: MirrorRoomCredential, command: MirrorRoomCommand) => request<{ room: MirrorRoomView }>(`/rooms/${encodeURIComponent(credential.roomId)}/command`, { credential, body: command });
export const mirrorCommandId = () => typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

const mirrorCredentialKey = "draft-royale:mirror-room";
const mirrorSeatsKey = "draft-royale:mirror-seats";
const maxSeats = 12;
const validCredential = (value: unknown): value is MirrorRoomCredential => {
  const credential = value as Partial<MirrorRoomCredential> | null;
  return Boolean(credential) && typeof credential === "object" && typeof credential?.roomId === "string" && (credential.seat === "a" || credential.seat === "b") && typeof credential.token === "string";
};
export function readMirrorCredential(): MirrorRoomCredential | null {
  try { const value: unknown = JSON.parse(localStorage.getItem(mirrorCredentialKey) ?? "null"); return validCredential(value) ? value : null; } catch { return null; }
}
export function writeMirrorCredential(value: MirrorRoomCredential | null) {
  try { if (value) localStorage.setItem(mirrorCredentialKey, JSON.stringify(value)); else localStorage.removeItem(mirrorCredentialKey); } catch { /* Current room remains usable in memory. */ }
}

const seatCode = (code: string) => code.replace(/[\s-]/g, "").toUpperCase();
const readSeats = (): { code: string; credential: MirrorRoomCredential }[] => {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(mirrorSeatsKey) ?? "[]");
    return Array.isArray(value) ? value.filter((seat) => seat && typeof seat.code === "string" && validCredential(seat.credential)) : [];
  } catch { return []; }
};
/** Seats are kept by invite code, so opening the same link again returns a player to their own seat. */
export const mirrorSeatFor = (code: string): MirrorRoomCredential | null => readSeats().find((seat) => seat.code === seatCode(code))?.credential ?? null;
export function rememberMirrorSeat(code: string, credential: MirrorRoomCredential) {
  const key = seatCode(code);
  try { localStorage.setItem(mirrorSeatsKey, JSON.stringify([{ code: key, credential }, ...readSeats().filter((seat) => seat.code !== key)].slice(0, maxSeats))); } catch { /* The open room still works. */ }
}
export function forgetMirrorSeat(roomId: string) {
  try { localStorage.setItem(mirrorSeatsKey, JSON.stringify(readSeats().filter((seat) => seat.credential.roomId !== roomId))); } catch { /* Nothing was saved. */ }
}
