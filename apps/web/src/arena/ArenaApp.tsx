import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Copy, Hash, SlidersHorizontal, Swords, Users, X } from "lucide-react";
import { arenaVariant, battleLabel, DEFAULT_ARENA_SETTINGS, type ArenaCollection, type ArenaCredential, type ArenaSettings, type ArenaView, type SiteHome } from "@draft-royale/shared";
import { unlockSound } from "../lib/sound";
import { useMe } from "../site/me";
import { useApi } from "../site/api";
import { smallArt, useCards } from "../site/cards";
import { Link, navigate } from "../site/router";
import { Sheet, toast } from "../site/ui";
import { rememberedAccount } from "./accounts/accountClient";
import { createArenaRoom, importArenaCollection, joinArenaRoom, leaveArenaRoom, loadArenaRoom, peekArenaRoom, sendArenaCommand, storage } from "./client";
import { FinishScreen } from "./components/FinishScreen";
import { QrCode } from "./components/QrCode";
import { BACK, battleTitle, boardOf, BOARDS, formatOf, modeTitle, openBattles, rulesSummary, settingsPatch, twistLine, twistOf, TWISTS, twistsFor, withBattle, withBoard, withTwist } from "./components/rules";
import { messageOf, previewInvite, rivalName, savedRooms, useArenaRoom, type InvitePreview } from "./components/useArenaRoom";
import { DraftStage } from "./DraftStage";
import { LoadingArena } from "./LoadingArena";
import { SettingsEditor } from "./SettingsEditor";
import { SocialPanel } from "./SocialPanel";
import { readSocialIdentity } from "./socialClient";
import { useSocial } from "./useSocial";
import "./arena.css";

const ALL_CARDS: ArenaCollection = { cards: null, forms: null, source: "unrestricted" };
/** The cards on a mode's tile; a blind draft lies face down but for one. */
const ModeArt = ({ cards }: { cards: readonly string[] }) => <>{cards.map((key, index) => key === BACK ? <span key={index} className="art-back"><span className="card-back" /></span> : <img key={index} src={smallArt(key)} alt="" />)}</>;
const hashValue = (key: string) => new URLSearchParams(window.location.hash.slice(1)).get(key);
const inviteUrl = (code: string) => `${window.location.origin}/draft/${encodeURIComponent(code)}`;

function readSettings(): ArenaSettings {
  const saved = storage.get<Partial<ArenaSettings>>("settings", {});
  const settings = { ...DEFAULT_ARENA_SETTINGS, ...saved, poolSize: Math.min(36, saved.poolSize ?? 36) };
  // Setups from before a draft was a board and a twist are read as one.
  return { ...settings, offerSize: undefined, blind: false, twist: undefined, ...arenaVariant(settings) };
}
/** Shares on phones, copies on computers. Quiet when the browser refuses, because the link is on screen anyway. */
async function shareInvite(code: string, settings: ArenaSettings) {
  const url = inviteUrl(code);
  try {
    if (navigator.share && matchMedia("(pointer: coarse)").matches) await navigator.share({ title: `${modeTitle(settings)} · Draft Royale`, url });
    else { await navigator.clipboard.writeText(url); toast("Link copied"); }
  } catch { /* The lobby still shows the link and code. */ }
}

export function ArenaApp() {
  const me = useMe(); const catalog = useCards(); const allCards = useMemo(() => [...catalog.values()], [catalog]);
  const name = me?.name ?? rememberedAccount()?.displayName ?? "Player";
  const state = useArenaRoom(); const { room, cards, run, command, open } = state;
  const [settings, setSettings] = useState(readSettings);
  const [mine, setMine] = useState(() => storage.get("draft-own-cards", false));
  const [sheet, setSheet] = useState<"rules" | "leave" | "friends" | null>(null);
  const [joining, setJoining] = useState(() => hashValue("join"));
  const [friendToken, setFriendToken] = useState(() => hashValue("friend") ?? "");
  const [entering, setEntering] = useState(() => Boolean(hashValue("room")));
  const [resume, setResume] = useState<{ credential: ArenaCredential; room: ArenaView } | null>(null);
  const cardMap = useMemo(() => new Map(cards.map((card) => [card.key, card])), [cards]);
  const social = Boolean(friendToken || readSocialIdentity());

  // Only modes seen in real friendlies this week, so a draft always has somewhere to be played.
  const { data: home } = useApi<SiteHome>(room ? null : "/api/site/home"); const battles = openBattles(home?.friendly);
  const save = (next: ArenaSettings) => { setSettings(next); storage.set("settings", next); };
  const collection = useCallback(async () => mine && me ? (await importArenaCollection(me.tag)).collection : ALL_CARDS, [mine, me]);
  const enter = useCallback((session: Parameters<typeof open>[0], replace = false) => {
    open(session); setJoining(null); setSheet(null); setResume(null);
    window.history[replace ? "replaceState" : "pushState"](null, "", `/draft#room=${encodeURIComponent(session.room.id)}`);
  }, [open]);
  const leave = useCallback(() => { state.close(); setSheet(null); setJoining(null); setEntering(false); window.history.replaceState(null, "", "/draft"); window.scrollTo(0, 0); }, [state.close]);

  // The address decides what opens: a room to return to, an invite, or a friend link.
  useEffect(() => {
    let live = true;
    const read = () => {
      const id = hashValue("room"); setJoining(hashValue("join")); if (hashValue("friend")) { setFriendToken(hashValue("friend")!); setSheet("friends"); }
      const credential = savedRooms().find((item) => item.roomId === id);
      if (!id) { state.close(); setEntering(false); return; }
      if (!credential) { setEntering(false); window.history.replaceState(null, "", "/draft"); return; }
      void loadArenaRoom(credential).then((next) => live && enter({ credential, room: next }, true), (failure) => { if (live) { toast(messageOf(failure)); window.history.replaceState(null, "", "/draft"); } }).finally(() => live && setEntering(false));
    };
    read(); window.addEventListener("popstate", read); window.addEventListener("hashchange", read);
    return () => { live = false; window.removeEventListener("popstate", read); window.removeEventListener("hashchange", read); };
  }, [enter, state.close]);
  useEffect(() => {
    const credential = savedRooms()[0];
    if (room || !credential) { setResume(null); return; }
    let live = true;
    void peekArenaRoom(credential).then((next) => { if (live) setResume({ credential, room: next }); }, () => undefined);
    return () => { live = false; };
  }, [room?.id]);

  // The last room stays in view from here: a friend who joins starts the draft, and a rival may want another one.
  const resumed = resume?.credential; const invited = resume?.room.phase === "waiting" && resume.room.participants.length < 2;
  useEffect(() => {
    if (!resumed || room) return;
    let live = true;
    const timer = setInterval(() => {
      if (document.hidden) return;
      void peekArenaRoom(resumed).then((next) => {
        if (!live) return;
        if (invited && next.phase !== "waiting") { toast(`${rivalName(next.participants.find((player) => player.seat !== next.viewer))} is here`); enter({ credential: resumed, room: next }); } else setResume({ credential: resumed, room: next });
      }, () => undefined);
    }, 3000);
    return () => { live = false; clearInterval(timer); };
  }, [resumed, room, invited, enter]);
  const waitingRival = resume && resume.room.participants.find((player) => player.seat !== resume.room.viewer);
  const banner = !resume ? null : resume.room.phase !== "complete" ? { label: `${modeTitle(resume.room.settings)}${waitingRival ? ` vs ${rivalName(waitingRival)}` : ""}`, go: "Return to draft" }
    : waitingRival?.ready && !waitingRival.bot ? { label: `${rivalName(waitingRival)} wants a rematch`, go: "Open" } : null;

  const covered = Boolean(room || joining || entering);
  useEffect(() => { if (!covered) return; const before = document.body.style.overflow; document.body.style.overflow = "hidden"; return () => { document.body.style.overflow = before; }; }, [covered]);

  // Being here counts as ready. Each player says so once per visit to the lobby, and only from a screen in view.
  const you = room?.participants.find((player) => player.seat === room.viewer); const rival = room?.participants.find((player) => player.seat !== room.viewer);
  const readied = useRef("");
  useEffect(() => {
    if (room?.phase !== "waiting" || !you || you.ready || sheet === "rules") return;
    const key = `${room.id}:${room.revision}`;
    const ready = () => { if (document.hidden || readied.current === key) return; readied.current = key; void command("ready", { ready: true }).catch((failure) => state.setError(messageOf(failure))); };
    ready(); document.addEventListener("visibilitychange", ready);
    return () => document.removeEventListener("visibilitychange", ready);
  }, [room?.phase, room?.id, room?.revision, you?.ready, sheet === "rules"]);
  // A host changing rules is not ready, so nobody is dealt in under the sheet.
  const openRules = () => { setSheet("rules"); if (room?.phase === "waiting" && you?.ready) void command("ready", { ready: false }).catch(() => undefined); };
  useEffect(() => { if (room && room.phase !== "waiting") setSheet((current) => current === "rules" ? null : current); }, [room?.phase]);
  useEffect(() => { if (document.hidden && room?.phase === "loading" && rival) document.title = `${rivalName(rival)} joined · Draft Royale`; }, [room?.phase]);

  // Opening the speakers takes a moment, so it happens in the tap that leads here and not in the first pick.
  const start = (practice: boolean, rules = settings) => { unlockSound(); return run(async () => {
    storage.set("settings", rules);
    const session = await createArenaRoom({ name, tag: me?.tag, settings: rules, collection: await collection(), practice, ready: true });
    if (practice) session.room = await sendArenaCommand(session.credential, "ready", { ready: true });
    enter(session);
    if (!practice) void shareInvite(session.room.inviteCode, session.room.settings);
  }); };

  // The last board holds for a moment after the final pick, then the decks come in.
  const [settled, setSettled] = useState(""); const drafted = useRef(""); const epoch = room ? `${room.id}:${room.startedAt}` : "";
  useEffect(() => {
    if (room?.phase === "drafting") { drafted.current = epoch; return; }
    if (room?.phase !== "complete" || drafted.current !== epoch) return;
    const timer = setTimeout(() => setSettled(epoch), ["blind", "sabotage"].includes(twistOf(room.settings)) ? 1100 : 1500);
    return () => clearTimeout(timer);
  }, [epoch, room?.phase]);
  const finishing = room?.phase === "complete" && (room.startedAt ? drafted.current === epoch : false) && settled !== epoch;

  const walkAway = () => { if (state.credential) leaveArenaRoom(state.credential); leave(); };
  const board = boardOf(settings); const twist = twistOf(settings); const openTwists = twistsFor(board);
  // A battle the game has since closed is not something to draft for.
  const battle = battles.find((mode) => battleLabel(mode) === battleLabel(settings.battleMode)) ?? DEFAULT_ARENA_SETTINGS.battleMode;
  useEffect(() => { if (home && battle !== settings.battleMode) save(withBattle(settings, battle)); }, [home, battle, settings.battleMode]);
  const askLeave = useCallback(() => setSheet("leave"), []);

  return <>
    {!covered && <main className="page draft-home">
      <div className="row spread"><h1 className="h1">Draft</h1>{social && <button className="btn sm" onClick={() => setSheet("friends")}><Users size={16} />Friends</button>}</div>
      {resume && banner && <div className="resume"><span className="live-dot" /><strong className="truncate">{banner.label}</strong><button className="btn gold sm" onClick={() => { unlockSound(); enter(resume); }}>{banner.go}</button></div>}
      <div className="modes" role="group" aria-label="Board">{BOARDS.map(({ key, title, note, cards: faces }) => <button key={key} className={`mode is-${key}`} aria-pressed={board === key} onClick={() => save(withBoard(settings, key))}><span className="mode-art" aria-hidden="true"><ModeArt cards={faces} /></span><strong>{title}</strong><small>{note}</small></button>)}</div>
      <section className="twists"><h2 className="twist-head">Twist</h2>
        <div className="twist-row" role="group" aria-label="Twist">{TWISTS.map(({ key, title, cards: faces }) => <button key={key} className={`twist is-${key}`} aria-pressed={twist === key} disabled={!openTwists.includes(key)} onClick={() => save(withTwist(settings, key))}><span className="twist-art" aria-hidden="true">{key === "none" ? <Swords size={26} /> : <ModeArt cards={faces.slice(0, 1)} />}</span><strong>{title}</strong></button>)}</div>
        <p className="twist-line" aria-live="polite">{twistLine(settings)}</p></section>
      {battles.length > 1 && <div className="play-in" role="group" aria-label="Play it in"><span>Play it in</span>{battles.map((mode) => <button key={mode} className="chip" aria-pressed={mode === battle} onClick={() => save(withBattle(settings, mode))}>{battleLabel(mode)}</button>)}</div>}
      <button className="rules-row" onClick={() => setSheet("rules")}><SlidersHorizontal size={18} /><span className="truncate">{rulesSummary(settings)}</span><ChevronRight size={18} /></button>
      {me && <div className="row own-cards" role="group" aria-label="Cards"><button className="chip" aria-pressed={!mine} onClick={() => { setMine(false); storage.set("draft-own-cards", false); }}>All cards</button><button className="chip" aria-pressed={mine} onClick={() => { setMine(true); storage.set("draft-own-cards", true); }}>Only cards I own</button></div>}
      {state.error && <p className="loss" role="alert">{state.error}</p>}
      <div className="start-row"><button className="btn gold big" disabled={state.pending} onClick={() => void start(false)}><Swords size={20} />Play a friend</button><button className="btn big" disabled={state.pending} onClick={() => void start(true)}>Practice</button></div>
      <div className="draft-other"><Link className="other-tile is-same" to="/mirror"><span className="mode-art" aria-hidden="true">{["knight", "knight"].map((key, index) => <img key={index} src={smallArt(key)} alt="" />)}</span><span><strong>Same deck</strong><small>Both play one</small></span></Link>
        <CodeForm onCode={(code) => navigate(`/draft#join=${code}`)} after={() => setJoining(hashValue("join"))} /></div>
    </main>}

    {covered && <div className="full-back" />}
    {entering && !room && <main className="full loading-arena"><div className="loading-in"><div className="skel" /></div></main>}
    {!room && !entering && joining && <JoinScreen code={joining} pending={state.pending} error={state.error} onClose={leave} onMine={(credential) => void loadArenaRoom(credential).then((next) => enter({ credential, room: next }, true))}
      onJoin={() => { unlockSound(); void run(async () => enter(await joinArenaRoom({ inviteCode: joining, name, tag: me?.tag, collection: await collection(), ready: true }), true)); }} />}
    {room?.phase === "waiting" && <Lobby room={room} error={state.error} onClose={() => rival ? setSheet("leave") : leave()} onRules={openRules} />}
    {room?.phase === "loading" && <LoadingArena room={room} cards={cards} onClose={() => setSheet("leave")} onLoaded={() => command("loaded")} />}
    {state.shown && room && (room.phase === "drafting" || finishing) && cards.length > 0 && <DraftStage key={epoch} room={state.shown} cards={cards} picking={state.picking} banning={state.banning} online={state.online} error={state.error} onHover={state.hover} onLeave={askLeave} onPick={state.pick} onBan={state.ban} />}
    {room?.phase === "complete" && !finishing && cards.length > 0 && <FinishScreen key={epoch} room={room} cards={cardMap} state={state} fresh={drafted.current === epoch} onNew={() => void start(false, room.settings)} onLeave={walkAway} />}

    {sheet === "rules" && <SettingsEditor cards={room && cards.length ? cards : allCards} value={room?.settings ?? settings} onClose={() => setSheet(null)} onSave={(next) => { save(next); setSheet(null); if (room) void run(() => command("settings", { settings: settingsPatch(next) })); }} />}
    {sheet === "leave" && <Sheet title="Leave this draft?" onClose={() => setSheet(null)}><div className="start-row"><button className="btn gold big" onClick={() => setSheet(null)}>Keep playing</button><button className="btn big" onClick={walkAway}>Leave</button></div></Sheet>}
    {social && !covered && <Friends name={name} open={sheet === "friends"} settings={settings} collection={collection} friendToken={friendToken} onFriendDone={() => { setFriendToken(""); window.history.replaceState(null, "", "/draft"); }} onClose={() => setSheet(null)} onSession={enter} />}
  </>;
}

function CodeForm({ onCode, after }: { onCode: (code: string) => void; after: () => void }) {
  const [shown, setShown] = useState(false); const [code, setCode] = useState("");
  if (!shown) return <button className="other-tile is-code" onClick={() => setShown(true)}><Hash size={22} /><span><strong>Have a code?</strong><small>Join a friend</small></span></button>;
  return <form className="row code-form" onSubmit={(event) => { event.preventDefault(); const clean = code.replace(/[^A-Za-z0-9]/g, "").toUpperCase(); if (clean) { onCode(clean); after(); } }}><input className="text-field" autoFocus value={code} onChange={(event) => setCode(event.target.value.toUpperCase())} maxLength={16} placeholder="Code" aria-label="Invite code" autoCapitalize="characters" autoComplete="off" spellCheck={false} /><button className="btn" disabled={!code.trim()}>Join</button></form>;
}

const modeArt = (settings: ArenaSettings) => { const twist = twistOf(settings); return formatOf(twist === "none" ? boardOf(settings) : twist).cards.slice(0, 3); };

function JoinScreen({ code, pending, error, onJoin, onMine, onClose }: { code: string; pending: boolean; error: string; onJoin: () => void; onMine: (credential: ArenaCredential) => void; onClose: () => void }) {
  const [invite, setInvite] = useState<InvitePreview | null>(null); const [problem, setProblem] = useState(""); const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true; setInvite(null); setProblem("");
    previewInvite(code).then((next) => {
      if (!live) return;
      const own = savedRooms().find((item) => item.roomId === next.roomId);
      if (own) onMine(own); else setInvite(next);
    }, (failure) => live && setProblem(messageOf(failure)));
    return () => { live = false; };
  }, [code, attempt]);
  return <main className="full join"><div className="full-in"><header className="full-bar"><button className="btn sm icon" onClick={onClose} aria-label="Close"><X size={18} /></button></header>
    {problem ? <div className="join-in"><h1 className="h1">{problem}</h1><button className="btn gold big" onClick={() => setAttempt((value) => value + 1)}>Try again</button><button className="btn big" onClick={onClose}>Start a draft</button></div>
      : !invite ? <div className="join-in"><div className="skel" /></div>
      : <div className="join-in"><div className="join-art" aria-hidden="true"><ModeArt cards={modeArt(invite.settings)} /></div>
        <h1 className="h1">{modeTitle(invite.settings)}</h1>{invite.hostName && invite.hostName !== "Player" && <p className="join-host">vs {invite.hostName}</p>}{twistOf(invite.settings) !== "none" && <p className="join-line">{twistLine(invite.settings)}</p>}<p className="dim">{rulesSummary(invite.settings)}</p><p className="dim">{battleTitle(invite.settings)}</p>
        {error && <p className="loss" role="alert">{error}</p>}
        {invite.open ? <button className="btn gold big" disabled={pending} onClick={onJoin}><Swords size={20} />Join draft</button> : <><p className="loss">This draft is full</p><button className="btn gold big" onClick={onClose}>Start your own</button></>}</div>}
  </div></main>;
}

function Lobby({ room, error, onClose, onRules }: { room: ArenaView; error: string; onClose: () => void; onRules: () => void }) {
  const rival = room.participants.find((player) => player.seat !== room.viewer); const host = room.viewer === "a"; const url = inviteUrl(room.inviteCode);
  return <main className="full lobby"><div className="full-in"><header className="full-bar"><button className="btn sm icon" onClick={onClose} aria-label="Close"><X size={18} /></button><div className="full-title"><h1 className="h2">{modeTitle(room.settings)}</h1><span className="tag">{battleTitle(room.settings)}</span></div></header>
    <div className="lobby-in">
      {!rival && <><QrCode text={url} /><p className="lobby-link">{url.replace(/^https?:\/\//, "")}</p><button className="btn gold big" onClick={() => void shareInvite(room.inviteCode, room.settings)}><Copy size={18} />Share link</button></>}
      <p className="lobby-wait" role="status"><span className="live-dot" />{rival ? rival.ready ? `${rivalName(rival)} is ready` : `Waiting for ${rivalName(rival)}` : "Waiting for your friend"}</p>
      {twistOf(room.settings) !== "none" && <p className="join-line">{twistLine(room.settings)}</p>}
      {error && <p className="loss" role="alert">{error}</p>}
      {host ? <button className="rules-row" onClick={onRules}><SlidersHorizontal size={18} /><span className="truncate">{rulesSummary(room.settings)}</span><ChevronRight size={18} /></button> : <p className="dim small">{rulesSummary(room.settings)}</p>}
    </div></div></main>;
}

/** Friends exist only for people who already use them, so nobody else pays for the polling. */
function Friends({ name, open, settings, collection, friendToken, onFriendDone, onClose, onSession }: { name: string; open: boolean; settings: ArenaSettings; collection: () => Promise<ArenaCollection>; friendToken: string; onFriendDone: () => void; onClose: () => void; onSession: (session: { credential: ArenaCredential; room: ArenaView }) => void }) {
  const social = useSocial(name); const tried = useRef(new Set(storage.get<string[]>("social-opened-invites", [])));
  const openInvite = useCallback(async (id: string, accept: boolean, quiet = false) => {
    tried.current.add(id); storage.set("social-opened-invites", [...tried.current].slice(-40));
    const session = accept ? await social.acceptInvite(id, await collection()) : await social.openInvite(id, quiet);
    if (session) onSession(session);
  }, [collection, onSession, social.acceptInvite, social.openInvite]);
  // An invite a friend has just accepted opens by itself.
  const accepted = social.state?.outgoingInvites.find((item) => item.status === "accepted" && !tried.current.has(item.id) && item.respondedAt !== null && social.state!.serverNow - item.respondedAt < 900_000)?.id;
  useEffect(() => { if (accepted) void openInvite(accepted, false, true); }, [accepted, openInvite]);
  const incoming = social.state?.incomingInvites.find((item) => item.status === "pending");
  return <>{incoming && !open && <div className="resume is-invite"><span className="live-dot" /><strong className="truncate">{incoming.friend.displayName} · {modeTitle(incoming.settings)}</strong><button className="btn gold sm" onClick={() => void openInvite(incoming.id, true)}>Play</button></div>}
    {open && <SocialPanel social={social} settings={settings} collection={collection} friendToken={friendToken} onFriendDone={onFriendDone} onOpen={(id, accept) => openInvite(id, accept)} onClose={onClose} />}</>;
}
