import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { Ban, Hand, Volume2, VolumeX, WifiOff, X } from "lucide-react";
import { type ArenaCard, type ArenaCell, type ArenaForm, type ArenaParticipant, type ArenaSeat, type ArenaView } from "@draft-royale/shared";
import { play, useSound } from "../lib/sound";
import { estimatedArenaServerNow } from "./clock";
import { assetForForm, FormIcon, formLabel } from "./components/ArenaCardFace";
import { BoardCell, type CellOwner } from "./components/BoardCell";
import { CountdownBar } from "./components/CountdownBar";
import { BanPips, DeckTray, slotDeck } from "./components/DeckTray";
import { fly, placeOf, type Place } from "./components/flights";
import { deckSeat, isOwnCell, otherSeat } from "./components/predict";
import { boardOf, twistLine, twistOf } from "./components/rules";
import { rivalName } from "./components/useArenaRoom";
import "./DraftStage.css";

export interface DraftStageProps {
  /** The room with this player's own unanswered moves already in it. */
  room: ArenaView; cards: ArenaCard[]; /** A pick, or a ban, is still on its way to the server. */ picking: boolean; banning: boolean; online: boolean; error: string;
  onPick: (cardKey: string, form: ArenaForm) => Promise<boolean>; onBan: (cardKey: string) => Promise<boolean>; onHover: (cardKey: string | null, form?: ArenaForm) => void; onLeave: () => void;
}
/** Aiming a ban or a steal: the next card touched is its target, and only the button does it. */
type Aim = "ban" | "steal" | null;

const FORM_ORDER: ArenaForm[] = ["evolution", "hero", "champion", "base"];
/** Room for a name under each card, and the largest a card gets. */
const OFFER = { classic: { least: 1, most: 240, label: 34 }, triple: { least: 1, most: 210, label: 34 } };
const NEWS_MS = 2600;
const bestForm = (forms: readonly ArenaForm[]) => FORM_ORDER.find((form) => forms.includes(form));

/** The server's time, read when asked for. Nothing is drawn again as it passes. */
function useServerClock(serverNow: number) {
  const anchor = useRef({ serverNow, at: performance.now() });
  if (anchor.current.serverNow !== serverNow) anchor.current = { serverNow, at: performance.now() };
  return useCallback(() => estimatedArenaServerNow() ?? anchor.current.serverNow + performance.now() - anchor.current.at, []);
}
/** Draws again only when the cards open for picking and when the clock runs out. */
function useGate(room: ArenaView, now: () => number): "wait" | "open" | "late" {
  const [, redraw] = useState(0); const { interactiveAt, deadlineAt, phase } = room; const at = now();
  useEffect(() => {
    if (phase !== "drafting") return;
    const timers = [interactiveAt, deadlineAt].flatMap((time) => time !== null && time > now() ? [setTimeout(() => redraw((value) => value + 1), time - now() + 4)] : []);
    return () => timers.forEach(clearTimeout);
  }, [interactiveAt, deadlineAt, phase, now]);
  return interactiveAt !== null && at < interactiveAt ? "wait" : deadlineAt !== null && at >= deadlineAt ? "late" : "open";
}

/** The column count that makes a board of 5:6 cards as large as its space allows. `label` is the height of a name under each card. */
function useBestColumns(count: number, { least = 4, most = 118, label = 0 } = {}) {
  const box = useRef<HTMLDivElement>(null); const [grid, setGrid] = useState({ columns: 6, width: 0 });
  useLayoutEffect(() => {
    const element = box.current;
    if (!element || !count) return;
    const measure = () => {
      const { width, height } = element.getBoundingClientRect(); const gap = label ? Math.min(34, Math.max(10, width * .03)) : width < 600 ? 5 : 9; let best = { columns: Math.max(least, 1), width: 0 };
      for (let columns = least; columns <= Math.min(12, Math.max(4, count)); columns += 1) {
        const rows = Math.ceil(count / columns);
        const card = Math.floor(Math.min((width - gap * (columns - 1)) / columns / (label ? 1.1 : 1), ((height - gap * (rows - 1)) / rows - label) * 5 / 6 / (label ? 1.2 : 1), most));
        if (card > best.width) best = { columns, width: card };
      }
      setGrid((current) => current.columns === best.columns && current.width === best.width ? current : best);
    };
    measure();
    const observer = new ResizeObserver(measure); observer.observe(element);
    return () => observer.disconnect();
  }, [count, least, most, label]);
  return { box, ...grid };
}

/** Cards that reach a deck fly there from wherever they were: the board, an offer or the other deck. */
function useFlights(room: ArenaView, players: readonly ArenaParticipant[], byKey: ReadonlyMap<string, ArenaCard>, layout: string) {
  const stage = useRef<HTMLElement>(null); const layer = useRef<HTMLDivElement>(null);
  const decks = useRef<Map<ArenaSeat, readonly (string | null)[]> | null>(null); const offers = useRef(new Map<string, Place>());
  const mega = room.settings.mode === "mega"; const counts = useRef<Record<string, number>>({});
  useLayoutEffect(() => {
    const root = stage.current; const before = decks.current; const after = new Map(players.map((player) => [player.seat, slotDeck(player.deck, byKey).map((entry) => entry?.cardKey ?? null)] as const)); decks.current = after;
    if (!root || !before) { counts.current = Object.fromEntries(players.map((player) => [player.seat, player.deckCount])); return; }
    const still = document.hidden || matchMedia("(prefers-reduced-motion: reduce)").matches; const slot = (seat: ArenaSeat, index: number) => root.querySelector<HTMLElement>(`[data-tray-seat="${seat}"][data-tray-slot="${index}"]`);
    const landed = players.flatMap((player) => player.deck.filter((entry) => !before.get(player.seat)?.includes(entry.cardKey)).map((entry) => ({ entry, seat: player.seat })));
    if (!still && layer.current) for (const { entry, seat } of landed.slice(-4)) {
      const card = byKey.get(entry.cardKey); const held = before.get(otherSeat(seat))?.indexOf(entry.cardKey) ?? -1; const other = !after.get(otherSeat(seat))?.includes(entry.cardKey) && held >= 0 ? slot(otherSeat(seat), held) : null;
      const cell = other ? null : root.querySelector<HTMLElement>(`.cell[data-card="${entry.cardKey}"]`); const target = slot(seat, after.get(seat)!.indexOf(entry.cardKey));
      const from = other ? placeOf(other, root) : cell ? placeOf(cell.firstElementChild as HTMLElement, root) : offers.current.get(entry.cardKey);
      if (card && from?.width && target) fly(layer.current, assetForForm(card, entry.form), from, placeOf(target, root));
    }
    if (landed.length) {
      const stolen = landed.some(({ entry }) => entry.stolen); const mine = landed.some(({ entry, seat }) => entry.pickedBy === room.viewer && !entry.received && (twistOf(room.settings) !== "sabotage" || seat !== room.viewer));
      if (stolen) play("steal"); else if (mine) play(twistOf(room.settings) === "sabotage" ? "sabotage" : "pick"); else play("rival-pick");
    } else if (players.some((player) => player.seat !== room.viewer && !player.deck.length && player.deckCount > (counts.current[player.seat] ?? 0))) play("rival-pick", { volume: .45 });
    counts.current = Object.fromEntries(players.map((player) => [player.seat, player.deckCount]));
  }, [players, room.settings, room.viewer, byKey]);
  // An offer is gone by the time its card lands somewhere, so where its few cards lay is noted down while they are there.
  useLayoutEffect(() => {
    if (mega || !stage.current) return;
    offers.current = new Map(Array.from(stage.current.querySelectorAll<HTMLElement>(".cell"), (cell) => [cell.dataset.card!, placeOf(cell.firstElementChild as HTMLElement, stage.current!)]));
  }, [mega, room.board, layout]);
  return { stage, layer };
}

export function DraftStage({ room, cards, picking, banning, online, error, onPick, onBan, onHover, onLeave }: DraftStageProps) {
  const byKey = useMemo(() => new Map(cards.map((card) => [card.key, card])), [cards]); const [sound, toggleSound] = useSound();
  const seen = room.participants.find((player) => player.seat === room.viewer)!; const facing = room.participants.find((player) => player.seat !== room.viewer)!;
  const kind = boardOf(room.settings); const twist = twistOf(room.settings); const mirror = Boolean(room.settings.mirrorMode); const mega = kind === "mega"; const triple = room.settings.mode === "triple" && !mirror; const classic = kind === "classic" && !mirror;
  const blind = twist === "blind"; const sabotage = twist === "sabotage"; const turns = mega && !mirror && !blind; const openOffers = triple && !sabotage && !blind;
  const drafting = room.phase === "drafting";
  // The finished room shows every card. A deck nobody could see yet stays face down here, for the next screen to turn over.
  const you = useMemo(() => !drafting && sabotage && !mega ? { ...seen, deck: [] } : seen, [seen, drafting, sabotage, mega]); const rival = useMemo(() => !drafting && blind ? { ...facing, deck: [] } : facing, [facing, drafting, blind]);
  const theirName = rivalName(rival);
  const now = useServerClock(room.serverNow); const gate = useGate(room, now);
  const opening = drafting && gate === "wait" && room.pickNumber <= 1 && !you.deck.some((entry) => entry.pickedBy === room.viewer);
  const yourTurn = drafting && room.activeSeat === room.viewer; const canPick = yourTurn && gate === "open" && !picking;

  // The finished room has no board, so the last one stays up with its final pick marked.
  const lastBoard = useRef<ArenaCell[]>(room.board);
  if (drafting && room.board.length) lastBoard.current = room.board;
  const last = drafting && room.board.length ? undefined : room.events.at(-1);
  const board = useMemo(() => (last ? lastBoard.current.map((cell) => last.cardKey === cell.cardKey && cell.selectedBy === null ? { ...cell, selectedBy: deckSeat(room, last.seat), selectedForm: last.form } : cell) : lastBoard.current).slice().sort((a, b) => a.position - b.position), [room.board, last]);
  const own = board.filter((cell) => isOwnCell(room, cell)); const theirs = openOffers ? board.filter((cell) => cell.offeredTo !== undefined && cell.offeredTo !== room.viewer) : [];
  const { box, columns, width } = useBestColumns(own.length || (classic ? 2 : kind === "quad" ? 4 : 3), mega ? undefined : OFFER[classic ? "classic" : "triple"]);
  // Cards in the rival's deck that this turn may take.
  const takeableKeys = yourTurn && you.canSteal ? board.filter((item) => item.selectedBy !== null && item.legalForms.length).map((item) => item.cardKey).join() : "";
  const takeable = useMemo(() => new Set(takeableKeys ? takeableKeys.split(",") : []), [takeableKeys]);

  const [lift, setLift] = useState<{ cardKey: string; form: ArenaForm | null } | null>(null); const [aim, setAim] = useState<Aim>(null);
  const liftedCell = !lift ? undefined : aim === "ban" ? board.find((cell) => cell.cardKey === lift.cardKey && cell.bannable) : takeable.has(lift.cardKey) ? board.find((cell) => cell.cardKey === lift.cardKey) : own.find((cell) => cell.cardKey === lift.cardKey && !cell.bannedBy && cell.selectedBy === null);
  const liftedCard = liftedCell && byKey.get(liftedCell.cardKey); const liftedKey = liftedCell?.cardKey;
  const stealing = Boolean(liftedKey && aim !== "ban" && takeable.has(liftedKey));
  const liftedForm = liftedCell && (lift?.form && liftedCell.legalForms.includes(lift.form) ? lift.form : bestForm(liftedCell.legalForms));
  useEffect(() => { if (lift && !liftedKey) setLift(null); }, [lift, liftedKey]);
  const canBan = drafting && gate !== "wait" && Boolean(you.bansLeft) && board.some((cell) => cell.bannable);
  useEffect(() => { if (aim === "steal" && !takeable.size || aim === "ban" && !you.bansLeft || !drafting) setAim(null); }, [aim, takeable, you.bansLeft, drafting]);

  const sentHover = useRef("");
  useEffect(() => {
    if (!canPick || aim === "ban") { sentHover.current = ""; return; }
    const key = liftedKey && liftedForm ? `${liftedKey}:${liftedForm}` : "";
    if (key === sentHover.current) return;
    const timer = setTimeout(() => { sentHover.current = key; if (key) onHover(liftedKey!, liftedForm); else onHover(null); }, 90);
    return () => clearTimeout(timer);
  }, [canPick, aim, liftedKey, liftedForm, onHover]);

  // What the rival has just done to you, said once and then gone.
  const [news, setNews] = useState(""); const saidBans = useRef(room.bans?.length ?? 0); const saidEvents = useRef(room.events.length); const boardEl = useRef<HTMLDivElement>(null);
  const bans = board.reduce((count, cell) => count + (cell.bannedBy ? 1 : 0), 0); const heardBans = useRef(bans);
  useEffect(() => { if (!news) return; const timer = setTimeout(() => setNews(""), NEWS_MS); return () => clearTimeout(timer); }, [news]);
  // A ban is heard and felt when its card changes, which for your own is before the server has answered.
  useLayoutEffect(() => {
    if (bans > heardBans.current) {
      play("ban"); navigator.vibrate?.([24, 30, 40]);
      if (!matchMedia("(prefers-reduced-motion: reduce)").matches) boardEl.current?.animate([{ transform: "none" }, { transform: "translate3d(-5px, 2px, 0)" }, { transform: "translate3d(4px, -2px, 0)" }, { transform: "translate3d(-2px, 1px, 0)" }, { transform: "none" }], { duration: 260, delay: 90 });
    }
    heardBans.current = bans;
  }, [bans]);
  useEffect(() => {
    const ban = room.bans?.slice(saidBans.current).filter((item) => item.seat !== room.viewer).at(-1); saidBans.current = room.bans?.length ?? 0;
    const theft = room.events.slice(saidEvents.current).filter((item) => item.stolen && item.seat !== room.viewer).at(-1); saidEvents.current = room.events.length;
    const name = byKey.get(ban?.cardKey ?? theft?.cardKey ?? "")?.name; if (name) setNews(`${theirName} ${ban ? "banned" : "stole your"} ${name}`);
  }, [room.bans, room.events, room.viewer, byKey, theirName]);

  // A press in the short beat before a turn opens is kept and sent the moment it does.
  const [queued, setQueued] = useState(false); const refused = (accepted: boolean) => { if (!accepted) play("error"); };
  const commit = () => {
    if (!liftedCell) return;
    if (aim === "ban") { if (banning || !liftedCell.bannable) return; setLift(null); setAim(null); void onBan(liftedCell.cardKey).then(refused); return; }
    if (!liftedForm) return;
    if (!canPick) { if (yourTurn && !opening && gate !== "late") setQueued(true); return; }
    navigator.vibrate?.(14); setLift(null); setAim(null); void onPick(liftedCell.cardKey, liftedForm).then(refused);
  };
  useEffect(() => { if (queued && (canPick || !yourTurn)) { setQueued(false); if (canPick) commit(); } }, [queued, canPick, yourTurn]);
  const raise = (cardKey: string, next: Aim = aim) => { if (next !== aim) setAim(next); setLift({ cardKey, form: null }); play("lift"); };
  const press = useRef<(cardKey: string) => void>(() => undefined);
  press.current = (cardKey) => {
    const cell = board.find((item) => item.cardKey === cardKey); if (!cell || !drafting) return; const isLifted = liftedKey === cardKey;
    if (aim === "ban" || !isOwnCell(room, cell)) { if (isLifted) { setLift(null); play("drop"); } else if (cell.bannable) raise(cardKey, "ban"); return; }
    if (cell.selectedBy !== null || cell.bannedBy || (yourTurn && !cell.legalForms.length)) return;
    if (isLifted) { if (yourTurn && !opening) commit(); else { setLift(null); play("drop"); } return; }
    raise(cardKey, null);
  };
  const onPress = useCallback((cardKey: string) => press.current(cardKey), []);
  const take = useRef<(cardKey: string) => void>(() => undefined); take.current = (cardKey) => { if (liftedKey === cardKey) { setLift(null); play("drop"); } else raise(cardKey, "steal"); };
  const onTake = useCallback((cardKey: string) => take.current(cardKey), []);
  const aimAt = (next: Aim) => { if (aim === next) { setAim(null); setLift(null); return; } setAim(next); play("lift", { rate: .8 }); if (next !== "ban" || !board.some((cell) => cell.cardKey === liftedKey && cell.bannable)) setLift(null); };

  // Dealing, whose turn it is, and the end.
  const offerKeys = mega ? "" : own.map((cell) => cell.cardKey).join(); const heardOffer = useRef(offerKeys);
  useEffect(() => {
    if (!opening) return;
    const timers = Array.from({ length: mega ? 9 : Math.max(1, own.length) }, (_, index) => setTimeout(() => play("deal", { pan: mega ? (index % 3 - 1) * .4 : 0 }), 60 + index * (mega ? 150 : 90)));
    return () => timers.forEach(clearTimeout);
  }, [opening]);
  useEffect(() => { if (offerKeys && heardOffer.current && offerKeys !== heardOffer.current && drafting) play("deal"); heardOffer.current = offerKeys; }, [offerKeys, drafting]);
  const roundKind = room.currentRound?.kind; const wasRound = useRef(roundKind); useEffect(() => { if (roundKind && wasRound.current && wasRound.current !== roundKind) play("round"); wasRound.current = roundKind; }, [roundKind]);
  const wasDrafting = useRef(drafting); useEffect(() => { if (wasDrafting.current && !drafting) { const timer = setTimeout(() => play("finish"), 260); wasDrafting.current = false; return () => clearTimeout(timer); } }, [drafting]);
  const ready = yourTurn && !opening; const wasReady = useRef(ready && !opening);
  useEffect(() => {
    const starts = ready && !wasReady.current; wasReady.current = ready; const back = () => { if (!document.hidden) document.title = "Draft with friends · Draft Royale"; };
    document.addEventListener("visibilitychange", back); let timer: ReturnType<typeof setTimeout> | undefined;
    if (starts && (turns || mirror)) { timer = setTimeout(() => play("your-turn"), 240); if (document.hidden) document.title = "Your pick · Draft Royale"; }
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", back); };
  }, [ready, turns, mirror]);

  const players = useMemo(() => [you, rival], [you, rival]); const { stage, layer } = useFlights(room, players, byKey, `${columns}:${width}`);
  const onKeys = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape" && (lift || aim)) { setLift(null); setAim(null); return; }
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: mega ? -columns : -1, ArrowDown: mega ? columns : 1 }[event.key];
    const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-own-cell]")); const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (!step || at < 0) return;
    event.preventDefault();
    for (let next = at + step; next >= 0 && next < buttons.length; next += step) if (!buttons[next]!.disabled) { buttons[next]!.focus(); break; }
  };

  const [away, setAway] = useState(false);
  useEffect(() => { if (rival.connected) { setAway(false); return; } const timer = setTimeout(() => setAway(true), 4000); return () => clearTimeout(timer); }, [rival.connected]);

  const round = room.currentRound; const schedule = room.roundSchedule; const starter = room.megaStarter ?? "a"; const twice = turns && yourTurn && room.nextSeats?.[1] === room.viewer;
  const status = !drafting ? "Decks complete"
    : aim === "ban" ? mega ? "Tap a card to ban" : `Ban one of ${theirName}'s cards` : aim === "steal" ? `Tap a card in ${theirName}'s deck`
    : opening ? turns ? starter === room.viewer ? "You go first" : `${theirName} goes first` : blind && mega ? "Both pick at once" : "Get ready"
    : yourTurn ? round?.kind === "evolution" ? "Pick an Evo" : round?.kind === "hero_champion" ? "Pick a Hero" : mirror ? "Your pick for both" : `${sabotage ? `Pick for ${theirName}` : "Your pick"}${twice ? ", 2 in a row" : ""}`
    : room.activeSeat ? mirror ? `${theirName} picks for both` : `${theirName}'s pick` : `Waiting for ${theirName}`;
  const line = drafting && !aim && (twist !== "none" || opening) ? twistLine(room.settings, true) : "";
  const count = drafting ? `${Math.max(1, room.pickNumber)}/${room.totalPicks}` : "";

  // In a Sabotage draft a pick lands in the other deck, so the deck says whose a card is.
  const held = (side: "you" | "rival") => new Set((side === "you" ? you : rival).deck.map((entry) => entry.cardKey)); const yours = held("you"); const others = held("rival");
  const cell = (item: ArenaCell, index: number, mine: boolean) => {
    const card = byKey.get(item.cardKey);
    if (!card) return <span className="cell" key={item.position}><span className="card-back" /></span>;
    const owner: CellOwner = item.bannedBy ? "banned" : item.selectedBy === null ? "" : yours.has(item.cardKey) ? "you" : others.has(item.cardKey) ? "rival" : item.selectedBy === room.viewer ? "you" : "rival";
    const lifted = liftedKey === item.cardKey; const blocked = mine && yourTurn && !owner && aim !== "ban" && !item.legalForms.length; const target = Boolean(item.bannable) && gate !== "wait";
    const forms = room.settings.specialForms ? card.forms.map((form) => form.key).filter((form) => form !== "base") : [];
    const shown = lifted && liftedForm && aim !== "ban" ? liftedForm : item.selectedForm ?? item.displayForm ?? (item.legalForms.length === 1 ? item.legalForms[0]! : "base");
    return <BoardCell key={`${item.offeredTo ?? ""}${item.position}:${item.cardKey}`} card={card} index={index} form={shown} legal={item.displayForm ? "" : (mine && yourTurn && aim !== "ban" ? item.legalForms : forms).join()} forms={item.displayForm ? "" : forms.join()}
      owner={owner} bannedBy={item.bannedBy ? item.bannedBy === room.viewer ? "you" : "rival" : ""} theirName={theirName} label={!mega && mine ? classic && liftedKey ? lifted ? "You" : theirName : card.name : undefined} own={mine}
      lifted={lifted} blocked={blocked} given={classic && Boolean(liftedKey) && !lifted && !owner} target={aim === "ban" && target} disabled={!drafting || Boolean(owner) || (picking && mine && !mega) || (aim === "ban" || !mine ? !target : blocked)} onPress={onPress} />;
  };
  const buttons = useMemo(() => <><button className="tray-button" type="button" onClick={toggleSound} aria-label={sound ? "Turn sound off" : "Turn sound on"}>{sound ? <Volume2 size={17} /> : <VolumeX size={17} />}</button>
    <button className="tray-button" type="button" onClick={onLeave} aria-label="Leave draft"><X size={19} /></button></>, [sound, toggleSound, onLeave]);

  return <main ref={stage} className={`stage is-${room.settings.mode} is-twist-${twist} ${drafting && !yourTurn && !opening ? "is-waiting" : ""} ${opening ? "is-dealing" : ""} ${aim ? `is-aiming is-aiming-${aim}` : ""} ${picking && !mega ? "is-leaving" : ""}`} onKeyDown={onKeys}>
    <DeckTray participant={rival} name={sabotage ? `${theirName}'s deck` : theirName} takeable={takeable} lifted={stealing ? liftedKey : undefined} onTake={twist === "steal" ? onTake : undefined} cards={byKey} side="rival" active={drafting && !opening && (sabotage ? yourTurn : turns || mirror ? room.activeSeat === rival.seat : false)} special={room.settings.specialForms && !blind} hidden={blind} disconnected={away}>{buttons}</DeckTray>

    <section className="stage-board" aria-label="Cards to pick from">
      {schedule && <ol className="rounds" aria-label="Rounds">{schedule.map((item, index) => <li key={index} className={`is-${item} ${index + 1 === round?.roundNumber ? "is-now" : ""} ${index + 1 < (round?.roundNumber ?? 9) ? "is-done" : ""}`}>{item === "base" ? index + 1 : <FormIcon form={item === "evolution" ? "evolution" : "hero"} />}</li>)}</ol>}
      {openOffers && <div className="rival-offer" aria-label={`${theirName} chooses from`}>{theirs.map((item, index) => cell(item, index, false))}</div>}
      <div className="board-box" ref={box}><div ref={boardEl} className={mega ? "board" : "offer"} style={{ gridTemplateColumns: mega ? `repeat(${columns}, ${width}px)` : undefined, "--columns": columns, "--w": `${width}px` } as CSSProperties}>{own.map((item, index) => cell(item, index, true))}</div></div>
    </section>

    <CountdownBar deadlineAt={drafting ? room.deadlineAt : null} totalMs={room.settings.pickSeconds * 1000} tone={yourTurn ? "you" : "rival"} ticking={yourTurn && !opening} now={now}>
      {twist === "ban" && <button type="button" className="power is-ban" disabled={!canBan} aria-pressed={aim === "ban"} onClick={() => aimAt("ban")} aria-label={aim === "ban" ? "Cancel ban" : `Ban a card, ${you.bansLeft ?? 0} left`}><Ban size={18} />{aim === "ban" ? "Cancel" : "Ban"}<BanPips left={you.bansLeft ?? 0} /></button>}
      {twist === "steal" && <button type="button" className={`power is-steal ${you.canSteal ? "" : "is-used"}`} disabled={!takeable.size || opening} aria-pressed={aim === "steal"} onClick={() => aimAt("steal")}><Hand size={18} />{aim === "steal" ? "Cancel" : you.canSteal ? "Steal" : "Used"}</button>}
    </CountdownBar>

    <div className={`pick-bar ${ready ? "is-you" : ""}`} aria-live="polite">
      {!online ? <span className="pick-status"><WifiOff size={17} />Reconnecting</span>
        : liftedCard && liftedCell ? <>
          <span className="pick-name"><b className="truncate">{liftedCard.name}</b>{aim === "ban" ? <small className="truncate">{mega ? "Gone for both" : `Gone for ${theirName}`}</small> : !yourTurn && turns ? <small className="truncate">{theirName}'s pick</small> : null}</span>
          {liftedCard.forms.length > 1 && room.settings.specialForms && !liftedCell.displayForm && aim !== "ban" && <span className="form-chips" role="group" aria-label="Form">{liftedCard.forms.map(({ key }) => <button type="button" key={key} disabled={!liftedCell.legalForms.includes(key)} aria-pressed={liftedForm === key} onClick={() => setLift({ cardKey: liftedCell.cardKey, form: key })}><FormIcon form={key} />{formLabel[key]}</button>)}</span>}
          <button type="button" className="btn gold pick-go" disabled={aim === "ban" ? banning : !yourTurn || opening || !liftedForm} onClick={commit}>{aim === "ban" ? "Ban" : stealing ? "Steal" : sabotage ? "Give" : "Pick"}</button>
        </> : error ? <span className="pick-status loss" role="alert">{error}</span> : news && !aim ? <span className="pick-status loss" role="status">{news}</span>
        : <><span className="pick-status"><span className="truncate">{status}</span>{line && <small>{line}</small>}</span><span className="pick-count">{count}</span></>}
    </div>

    <DeckTray participant={you} name={sabotage ? "Your deck" : "You"} cards={byKey} side="you" active={ready && !sabotage} special={room.settings.specialForms && (!sabotage || mega)} hidden={sabotage && !mega} />
    <div className="flights" ref={layer} aria-hidden="true" />
  </main>;
}
