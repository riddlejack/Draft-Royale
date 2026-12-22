import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Copy, Pencil, Shuffle, Swords, Users, X } from "lucide-react";
import type { ArenaCard, DeckDefinition, MirrorPlaylistKey, MirrorRoomCommand, MirrorRoomCredential, MirrorRoomView } from "@draft-royale/shared";
import { useCards } from "../../../site/cards";
import { useMe } from "../../../site/me";
import { navigate } from "../../../site/router";
import { Sheet, toast } from "../../../site/ui";
import { rememberedAccount } from "../../accounts/accountClient";
import { ArenaCardFace } from "../../components/ArenaCardFace";
import { averageElixir } from "../../components/DeckTray";
import { QrCode } from "../../components/QrCode";
import { readSocialIdentity } from "../../socialClient";
import { clashDeckLink, createDeckId, orderedDeckKeys, parseDeckImport, readSavedDecks } from "../deckUtils";
import { commandMirrorRoom, createMirrorRoom, forgetMirrorSeat, getMirrorInvite, getMirrorRoom, joinMirrorRoom, mirrorCommandId, MirrorRoomApiError, mirrorSeatFor, readMirrorCredential, rememberMirrorSeat, writeMirrorCredential } from "./mirrorClient";
import "../../arena.css";

type Command = { action: "next" | "previous" | "shuffle" } | { action: "edit"; deck: DeckDefinition } | { action: "playlist"; playlist: MirrorPlaylistKey };
const messageOf = (error: unknown) => error instanceof MirrorRoomApiError ? error.message : "Something went wrong. Try again.";
const inviteUrl = (code: string) => `${window.location.origin}/mirror?mirror=${encodeURIComponent(code)}`;
const knownName = (name: string | null) => !name ? null : name === "Player" ? "Rival" : name;

function Cards({ deck, byKey, line = false }: { deck: Pick<DeckDefinition, "cards" | "forms">; byKey: ReadonlyMap<string, ArenaCard>; line?: boolean }) {
  return <div className={line ? "deck-line" : "finish-cards"}>{orderedDeckKeys(deck, byKey).map((key) => { const card = byKey.get(key); return card ? <span key={key} title={card.name}><ArenaCardFace card={card} form={deck.forms?.[key] ?? "base"} /></span> : null; })}</div>;
}

export function MirrorRoom() {
  const catalog = useCards(); const cards = useMemo(() => [...catalog.values()], [catalog]); const byKey = useMemo(() => new Map(cards.map((card) => [card.key, card])), [cards]);
  const me = useMe(); const name = me?.name ?? rememberedAccount()?.displayName ?? "Player";
  const [invited] = useState(() => new URLSearchParams(window.location.search).get("mirror") ?? "");
  const [credential, setCredential] = useState<MirrorRoomCredential | null>(() => invited ? mirrorSeatFor(invited) : readMirrorCredential());
  const [invite, setInvite] = useState<{ hostName: string; full: boolean } | "gone" | null>(null);
  const [room, setRoom] = useState<MirrorRoomView | null>(null);
  const [pending, setPending] = useState(false); const [error, setError] = useState(""); const [choosing, setChoosing] = useState(false); const [link, setLink] = useState("");
  const roomRef = useRef<MirrorRoomView | null>(null); roomRef.current = room;

  useEffect(() => {
    if (!credential) return;
    const abort = new AbortController(); let busy = false;
    const refresh = async () => {
      if (busy || abort.signal.aborted) return;
      busy = true;
      try { const next = await getMirrorRoom(credential, abort.signal); writeMirrorCredential(credential); rememberMirrorSeat(next.room.code, credential); setRoom((current) => !current || next.room.revision >= current.revision ? next.room : current); setError(""); }
      catch (failure) {
        if (abort.signal.aborted) return;
        // A room that is gone sends the player back to the start instead of an endless error.
        if (failure instanceof MirrorRoomApiError && [401, 404, 410].includes(failure.status)) { forgetMirrorSeat(credential.roomId); writeMirrorCredential(null); setCredential(null); setRoom(null); } else setError("Reconnecting");
      } finally { busy = false; }
    };
    void refresh(); const timer = setInterval(() => void refresh(), 1200);
    return () => { abort.abort(); clearInterval(timer); };
  }, [credential]);

  useEffect(() => {
    if (!invited || credential) return;
    const abort = new AbortController();
    getMirrorInvite(invited, abort.signal).then(setInvite, (failure: unknown) => { if (failure instanceof MirrorRoomApiError && failure.status === 404) setInvite("gone"); });
    return () => abort.abort();
  }, [invited, credential]);

  const run = async (action: () => Promise<void>) => {
    if (pending) return;
    setPending(true); setError("");
    try { await action(); } catch (failure) { setError(messageOf(failure)); } finally { setPending(false); }
  };
  const enter = (session: { credential: MirrorRoomCredential; room: MirrorRoomView }) => { writeMirrorCredential(session.credential); rememberMirrorSeat(session.room.code, session.credential); setCredential(session.credential); setRoom(session.room); window.history.replaceState(null, "", "/mirror"); };
  const share = useCallback(async (code: string) => {
    try { if (navigator.share && matchMedia("(pointer: coarse)").matches) await navigator.share({ title: "Same-deck battle", url: inviteUrl(code) }); else { await navigator.clipboard.writeText(inviteUrl(code)); toast("Link copied"); } } catch { /* The link is on screen. */ }
  }, []);
  const command = async (input: Command) => {
    if (!credential || !roomRef.current) return;
    const send = async (expectedRevision: number) => setRoom((await commandMirrorRoom(credential, { ...input, expectedRevision, commandId: mirrorCommandId() } as MirrorRoomCommand)).room);
    try { await send(roomRef.current.revision); }
    catch (failure) {
      if (input.action === "edit" || !(failure instanceof MirrorRoomApiError) || failure.code !== "REVISION_CONFLICT") throw failure;
      await send((await getMirrorRoom(credential)).room.revision);
    }
  };
  const leave = () => { writeMirrorCredential(null); setCredential(null); setRoom(null); navigate("/draft"); };
  const useDeck = (deck: DeckDefinition) => void run(async () => { await command({ action: "edit", deck: { ...deck, id: createDeckId() } }); setChoosing(false); setLink(""); });
  const pasted = link.trim() ? parseDeckImport(link, cards) : null;

  if (credential && !room) return <main className="page"><div className="skel" /></main>;
  const host = invite && invite !== "gone" ? knownName(invite.hostName) : null; const closed = invite === "gone" ? "This room is gone" : invite?.full ? "This room is full" : "";
  if (!room) return <main className="page"><div className="same-deck">
    <div className="join-art" aria-hidden="true">{["knight", "knight"].map((key, index) => <img key={index} src={`/assets/placeholder-card.svg#${key}`} alt="" />)}</div>
    <div className="stack" style={{ textAlign: "center" }}><h1 className="h1">Same deck</h1><p className="dim">{host && !closed ? `with ${host}` : "One deck, both play it"}</p></div>
    {(closed || error) && <p className={closed ? "h2" : "loss"} role="alert" style={{ textAlign: "center" }}>{closed || error}</p>}
    {invited && !closed ? <button className="btn gold big" disabled={pending} onClick={() => void run(async () => enter(await joinMirrorRoom(name, invited)))}><Users size={19} />Join room</button> : null}
    <button className={`btn big ${invited && !closed ? "" : "gold"}`} disabled={pending} onClick={() => void run(async () => { const session = await createMirrorRoom(name, "classics"); enter(session); void share(session.room.code); })}><Swords size={19} />{invited ? "Start a new room" : "Play a friend"}</button>
  </div></main>;

  const deckLink = clashDeckLink(room.deck, byKey); const guest = knownName(room.guestName);
  const saved = choosing ? readSavedDecks(readSocialIdentity()?.profileId) : [];
  return <main className="page"><div className="same-deck">
    <div className="row"><button className="btn sm icon" onClick={leave} aria-label="Leave room"><X size={18} /></button><h1 className="h2">Same deck</h1><span className="small dim" style={{ marginLeft: "auto" }}>{guest ? room.viewer === "a" ? `with ${guest}` : `with ${knownName(room.hostName)}` : <span className="row" style={{ gap: 8 }}><span className="live-dot" />Waiting for your friend</span>}</span></div>
    {!guest && <section className="same-invite"><QrCode text={inviteUrl(room.code)} /><button className="btn" onClick={() => void share(room.code)}><Copy size={16} />Share link</button></section>}
    {room.canEdit && <div className="row wrap">{room.availablePlaylists.filter((playlist) => playlist.count > 0 && playlist.id !== "mirror").map((playlist) => <button key={playlist.id} className="chip" aria-pressed={playlist.id === room.playlist && room.index >= 0} disabled={pending} onClick={() => void run(() => command({ action: "playlist", playlist: playlist.id }))}>{playlist.label}</button>)}<button className="chip" aria-pressed={room.index < 0} onClick={() => setChoosing(true)}><Pencil size={14} />Your own</button></div>}
    <section className="finish-deck"><header><h2 className="h2 truncate">{room.deck.name}</h2><span className="tray-count"><i className="elixir-dot" />{averageElixir(room.deck.cards.map((cardKey) => ({ cardKey, form: "base", pickedBy: "a" })), byKey)}</span></header><Cards deck={room.deck} byKey={byKey} /></section>
    {room.canEdit && room.playlistCount > 0 && <div className="deck-steps"><button className="btn icon" aria-label="Previous deck" disabled={pending || !room.canGoPrevious} onClick={() => void run(() => command({ action: "previous" }))}><ChevronLeft size={20} /></button><button className="btn" disabled={pending} onClick={() => void run(() => command({ action: "shuffle" }))}><Shuffle size={17} />Shuffle</button><button className="btn icon" aria-label="Next deck" disabled={pending} onClick={() => void run(() => command({ action: "next" }))}><ChevronRight size={20} /></button></div>}
    {deckLink && <a className="btn gold big" href={deckLink} target="_blank" rel="noreferrer"><Swords size={19} />Open in Clash Royale</a>}
    {error && !choosing && <p className="loss" role="alert">{error}</p>}
    {choosing && <Sheet title="Pick a deck" onClose={() => setChoosing(false)}>
      <input className="text-field" value={link} onChange={(event) => setLink(event.target.value)} placeholder="Paste a deck link" aria-label="Paste a deck link" autoComplete="off" />
      {link.trim() && (pasted ? <button className="pick-deck" disabled={pending} onClick={() => useDeck({ id: "", name: "Shared deck", mode: "custom", cards: pasted, forms: {}, source: { kind: "local", label: "Pasted" } })}><strong>Use this deck</strong><Cards deck={{ cards: pasted, forms: {} }} byKey={byKey} line /></button> : <p className="loss small" role="alert">Not a deck link</p>)}
      {saved.map((deck) => <button className="pick-deck" key={deck.id} disabled={pending} onClick={() => useDeck(deck)}><strong className="truncate">{deck.name}</strong><Cards deck={deck} byKey={byKey} line /></button>)}
      {!saved.length && !link && <p className="dim small">No saved decks</p>}
      {error && <p className="loss small" role="alert">{error}</p>}
    </Sheet>}
  </div></main>;
}
