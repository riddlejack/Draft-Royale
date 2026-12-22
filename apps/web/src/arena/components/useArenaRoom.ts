import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ArenaCard, ArenaCredential, ArenaForm, ArenaParticipant, ArenaSessionResponse, ArenaView } from "@draft-royale/shared";
import { predict, type Move } from "./predict";
import { share } from "./share";
import { ArenaApiError, commandId, forgetCredential, loadArenaRoom, loadRoomCatalog, saveCredential, sendArenaCommand, storage } from "../client";

const streamingEnabled = import.meta.env.VITE_ARENA_TRANSPORT !== "polling";
export const messageOf = (error: unknown) => error instanceof ArenaApiError ? error.message : "Something went wrong. Try again.";
export const savedRooms = () => storage.get<ArenaCredential[]>("rooms", []);
export const tagOf = (player: ArenaParticipant | undefined) => (player as (ArenaParticipant & { tag?: string }) | undefined)?.tag;
/** Rooms made without a name carry a stand-in, which is never shown. */
export const rivalName = (player: ArenaParticipant | undefined) => !player || player.name === "Player" ? "Rival" : player.name;

/** The same room again, a little later, is not news: the clock keeps its own time. */
const latestOf = (previous: ArenaView, next: ArenaView) => { const same = share(previous, { ...next, serverNow: previous.serverNow }); return same === previous ? previous : { ...same, serverNow: next.serverNow }; };

/** One open draft room: live updates, commands and its own frozen card list. */
export function useArenaRoom() {
  const [credential, setCredential] = useState<ArenaCredential | null>(null);
  const [room, setRoom] = useState<ArenaView | null>(null);
  const [catalog, setCatalog] = useState<{ roomId: string; cards: ArenaCard[] } | null>(null);
  const [online, setOnline] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [moves, setMoves] = useState<Move[]>([]); const latest = useRef<{ room: ArenaView | null; moves: Move[] }>({ room, moves }); const moveId = useRef(0);
  const active = useRef<ArenaCredential | null>(null);
  const busy = useRef(false);

  const accept = useCallback((next: ArenaView) => {
    if (active.current?.roomId !== next.id || active.current.seat !== next.viewer) return;
    setRoom((previous) => !previous || previous.id !== next.id ? next : next.revision >= previous.revision ? latestOf(previous, next) : previous);
  }, []);
  const open = useCallback((session: ArenaSessionResponse) => {
    active.current = session.credential; saveCredential(session.credential);
    setMoves([]); setCredential(session.credential); setRoom(session.room); setError(""); setOnline(true);
  }, []);
  const close = useCallback(() => { active.current = null; busy.current = false; setPending(false); setMoves([]); setCredential(null); setRoom(null); setError(""); }, []);
  const command = useCallback(async (action: string, body: Record<string, unknown> = {}) => {
    const current = active.current;
    if (!current) return;
    const next = await sendArenaCommand(current, action, body);
    if (active.current?.token === current.token) accept(next);
  }, [accept]);
  /** Runs one user action at a time; true when it worked. */
  const run = useCallback(async (action: () => Promise<unknown>) => {
    if (busy.current) return false;
    busy.current = true; setPending(true); setError("");
    try { await action(); return true; } catch (failure) {
      setError(messageOf(failure));
      const current = active.current;
      if (current) void loadArenaRoom(current).then(accept).catch(() => undefined);
      return false;
    } finally { busy.current = false; setPending(false); }
  }, [accept]);
  // What this player did shows at once; the server's own answer replaces it.
  latest.current = { room, moves };
  const shown = useMemo(() => room && moves.reduce<ArenaView>(predict, room), [room, moves]);
  /** One pick and one ban at a time, each apart from the other. False when it was refused and has been put back. */
  const move = useCallback(async (kind: Move["kind"], cardKey: string, form: ArenaForm = "base") => {
    const { room: now, moves: open } = latest.current; const current = active.current;
    if (!now || !current || open.some((item) => item.kind === kind)) return false;
    const next: Move = kind === "ban" ? { id: ++moveId.current, kind, cardKey } : { id: ++moveId.current, kind, cardKey, form, pickNumber: now.pickNumber };
    latest.current = { room: now, moves: [...open, next] }; setMoves((list) => [...list, next]); setError("");
    const send = (revision: number) => command(kind, kind === "ban" ? { cardKey } : { cardKey, form, expectedRevision: revision });
    try {
      // A ban by the rival also changes the room, so a pick that crossed one is sent again if it still stands.
      try { await send(now.revision); } catch (failure) {
        // This phone's clock can run a few hundredths of a second ahead of the server's when a turn opens.
        if (failure instanceof ArenaApiError && failure.code === "PRESENTING_PICK") { await new Promise((resolve) => setTimeout(resolve, 250)); await send(now.revision); return true; }
        if (kind !== "pick" || !(failure instanceof ArenaApiError) || failure.code !== "REVISION_CONFLICT") throw failure;
        const fresh = await loadArenaRoom(current); if (active.current?.token === current.token) accept(fresh);
        if (fresh.activeSeat !== fresh.viewer || fresh.pickNumber !== now.pickNumber || !fresh.board.some((cell) => cell.cardKey === cardKey && cell.legalForms.includes(form))) throw new ArenaApiError(fresh.board.some((cell) => cell.cardKey === cardKey && cell.bannedBy) ? "That card was just banned" : "That card is gone", 409);
        await send(fresh.revision);
      }
      return true;
    } catch (failure) {
      if (active.current?.token === current.token) { setError(messageOf(failure)); void loadArenaRoom(current).then(accept).catch(() => undefined); }
      return false;
    } finally { setMoves((list) => list.filter((item) => item.id !== next.id)); }
  }, [accept, command]);
  const pick = useCallback((cardKey: string, form: ArenaForm) => move("pick", cardKey, form), [move]); const ban = useCallback((cardKey: string) => move("ban", cardKey), [move]);
  /** Tells the server which card is lifted, so a timeout can use it. Losing one of these is harmless. */
  const hover = useCallback((cardKey: string | null, form?: ArenaForm) => { void command("pick", { hover: true, cardKey, form }).catch(() => undefined); }, [command]);

  // A refused pick or ban is said once; the board already shows what is true.
  const playing = room?.phase === "drafting"; useEffect(() => { if (!playing || !error) return; const timer = setTimeout(() => setError(""), 3000); return () => clearTimeout(timer); }, [playing, error]);
  // A problem belongs to the phase and turn it happened in.
  useEffect(() => setError(""), [room?.phase, room?.pickNumber]);

  useEffect(() => {
    if (!credential) return;
    let live = true; let timer: ReturnType<typeof setTimeout>;
    const load = (wait: number) => void loadRoomCatalog(credential).then((data) => live && setCatalog({ roomId: credential.roomId, cards: data.cards }), () => { if (live) timer = setTimeout(() => load(Math.min(8000, wait * 2)), wait); });
    load(1000);
    return () => { live = false; clearTimeout(timer); };
  }, [credential]);

  useEffect(() => {
    if (!credential) return;
    let live = true; let streaming = false; let polling = false; let retry: ReturnType<typeof setTimeout>;
    const abort = new AbortController();
    const connect = async () => {
      try {
        const response = await fetch(`/api/arena/rooms/${encodeURIComponent(credential.roomId)}/events`, { headers: { Authorization: `Bearer ${credential.token}`, Accept: "text/event-stream" }, signal: abort.signal });
        if (!response.ok || !response.body) throw new Error("Stream unavailable");
        const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = "";
        while (live) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true }).replace(/\r/g, "");
          for (let end = buffer.indexOf("\n\n"); end >= 0; end = buffer.indexOf("\n\n")) {
            const data = buffer.slice(0, end).split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
            buffer = buffer.slice(end + 2);
            if (!data || !live) continue;
            accept(JSON.parse(data) as ArenaView); streaming = true; setOnline(true);
          }
        }
      } catch { /* Polling keeps the room live when a network cannot stream. */ }
      finally { streaming = false; if (live) retry = setTimeout(() => void connect(), 4000); }
    };
    if (streamingEnabled) void connect();
    const refresh = async () => {
      if (polling || !live) return;
      polling = true;
      try { const next = await loadArenaRoom(credential); if (live) { accept(next); setOnline(true); } }
      catch (failure) {
        if (!live) return;
        if (failure instanceof ArenaApiError && [401, 404, 410].includes(failure.status)) { forgetCredential(credential.roomId); setError(failure.message); } else setOnline(false);
      } finally { polling = false; }
    };
    let ticks = 0;
    const interval = setInterval(() => { ticks += 1; if (!streaming || ticks % 5 === 0) void refresh(); }, 1000);
    const wake = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", wake); window.addEventListener("online", wake);
    return () => { live = false; abort.abort(); clearTimeout(retry); clearInterval(interval); document.removeEventListener("visibilitychange", wake); window.removeEventListener("online", wake); };
  }, [credential, accept]);

  return { credential, room, shown, picking: moves.some((item) => item.kind === "pick"), banning: moves.some((item) => item.kind === "ban"), pick, ban, cards: room && catalog?.roomId === room.id ? catalog.cards : [], online, pending, error, setError, open, close, command, run, hover };
}
export type ArenaRoomState = ReturnType<typeof useArenaRoom>;

/** What an invite code leads to, without joining. */
export interface InvitePreview { roomId: string; hostName: string; hostTag?: string; settings: ArenaView["settings"]; open: boolean }
export async function previewInvite(inviteCode: string): Promise<InvitePreview> {
  const response = await fetch("/api/arena/join", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ inviteCode, preview: true, commandId: commandId() }) });
  const body = await response.json().catch(() => ({})) as InvitePreview & { error?: string };
  if (!response.ok) throw new ArenaApiError(body.error ?? "Something went wrong. Try again.", response.status);
  return body;
}
