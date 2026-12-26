import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Link2, UserPlus } from "lucide-react";
import type { SocialFriend, SocialInvite } from "@draft-royale/shared";
import { answerAge, deviceHasAccount, rememberedAccount } from "../../arena/accounts/accountClient";
import { forgetHere } from "../../arena/accounts/AccountControl";
import { importArenaCollection, saveCredential, storage } from "../../arena/client";
import { BACK, boardOf, formatOf, modeTitle, rulesSummary, twistOf } from "../../arena/components/rules";
import { readSettings } from "../../arena/setup";
import { useSocial, type SocialController } from "../../arena/useSocial";
import { ring, unlockSound, useSound } from "../../lib/sound";
import { keepAge, readAge } from "../age";
import { AgeGate, LateAgeQuestion } from "../AgeCheck";
import { smallArt } from "../cards";
import { readMe, useMe } from "../me";
import { Link, navigate, usePath } from "../router";
import { Sheet, toast } from "../ui";
import { parseFriendLink } from "./link";
import { Face, FriendList, minutesLeft } from "./List";
import { answered as answeredIn, closeFriends, OPENED, openFriends, remember, remembered, setHub, useFriends } from "./store";
import "./friends.css";

const RUNG = "social-rung-invites";
const ownCards = async () => { const me = readMe(); return me && storage.get("draft-own-cards", false) ? (await importArenaCollection(me.tag)).collection : { cards: null, forms: null, source: "unrestricted" as const }; };

/** The Me page may already be open, and then only hears an event. */
const signIn = () => { navigate("/me#sign-in"); window.dispatchEvent(new Event("draft-royale:sign-in")); };

/** Makes itself known: a sound, and the tab's own title when the tab is behind others. */
function announce(text: string) {
  ring();
  if (!document.hidden) return;
  const before = document.title; document.title = text;
  const back = () => { if (document.hidden) return; document.removeEventListener("visibilitychange", back); if (document.title === text) document.title = before; };
  document.addEventListener("visibilitychange", back);
}

/** The one friends connection for the whole site: who is here, invites as they arrive, and the way into a draft. */
export default function Hub() {
  const me = useMe(); const [typed, setTyped] = useState(() => storage.get("friend-name", "")); const known = me?.name ?? rememberedAccount()?.displayName;
  const social = useSocial(known ?? (typed.trim() || "Player")); const { state, acceptInvite, openInvite, inviteFriend, declineInvite, problem } = social;
  const path = usePath(); const sheet = useFriends((now) => now.sheet); const covered = useFriends((now) => now.covered); const drafting = useFriends((now) => now.drafting);
  useSound();

  // One tap, one request, also while cards are still loading. What was tried by itself once is left to the pop-up after that.
  const busy = useRef(new Set<string>()); const tried = useRef(new Set<string>()); const [, redraw] = useState(0);
  const open = useCallback(async (invite: SocialInvite, quiet = false) => {
    const accepting = invite.direction === "incoming" && invite.status === "pending";
    if (busy.current.has(invite.id)) return;
    busy.current.add(invite.id); if (quiet) tried.current.add(invite.id); else unlockSound();
    try {
      const session = accepting ? await acceptInvite(invite.id, await ownCards()) : await openInvite(invite.id, quiet);
      if (!session) { if (!quiet) toast(problem() || "That did not work. Try again."); return; }
      remember(OPENED, invite.id); saveCredential(session.credential); closeFriends();
      navigate(`/draft#room=${encodeURIComponent(session.room.id)}`); window.dispatchEvent(new Event("hashchange"));
    } catch { toast("Your cards did not load"); }
    finally { busy.current.delete(invite.id); }
  }, [acceptInvite, openInvite, problem]);
  const send = useCallback(async (friend: SocialFriend) => {
    if (busy.current.has(friend.id)) return;
    busy.current.add(friend.id);
    try {
      if (!await inviteFriend(friend.id, readSettings(), await ownCards())) toast(problem() || "The invite was not sent");
      else if (friend.presence === "offline") toast(`${friend.displayName} is offline and has 15 minutes to see it`);
    }
    catch { toast("Your cards did not load"); }
    finally { busy.current.delete(friend.id); }
  }, [inviteFriend, problem]);
  const decline = useCallback(async (invite: SocialInvite) => { if (!await declineInvite(invite.id)) toast(problem() || "That did not work. Try again."); }, [declineInvite, problem]);
  useLayoutEffect(() => { setHub({ social, send, open, decline }); });
  useEffect(() => () => setHub(null), []);

  const calls = state?.incomingInvites.filter((invite) => invite.status === "pending" && invite.expiresAt > state.serverNow) ?? [];
  const answered = state ? answeredIn(state) : [];
  // Someone waiting on the draft page goes straight in. Anywhere else they are asked first, and a tab behind others only calls out.
  const start = path === "/draft" && !covered && !document.hidden ? answered.find((invite) => !tried.current.has(invite.id)) : undefined;
  useEffect(() => { if (start) void open(start, true); }, [start?.id, open]);

  // Rings once per invite, however many tabs are open. During a draft it waits until the last card is picked.
  const news = drafting ? [] : [...answered.map((invite) => ({ id: `yes:${invite.id}`, text: `${invite.friend.displayName} accepted` })), ...calls.map((invite) => ({ id: invite.id, text: `${invite.friend.displayName} invited you` }))].filter(({ id }) => !remembered(RUNG).includes(id));
  useEffect(() => { if (!news.length) return; for (const { id } of news) remember(RUNG, id); setTimeout(announce, 60, news[0]!.text); }, [news.map(({ id }) => id).join()]);

  // The other half of an invite: hearing that it was turned down or ran out.
  const before = useRef<ReadonlyMap<string, string> | null>(null);
  useEffect(() => {
    if (!state) return;
    for (const invite of state.outgoingInvites) if (before.current?.get(invite.id) === "pending" && !drafting) { if (invite.status === "declined") toast(`${invite.friend.displayName} can’t play right now`); else if (invite.status === "expired") toast(`${invite.friend.displayName} did not answer`); }
    before.current = new Map(state.outgoingInvites.map((invite) => [invite.id, invite.status]));
  }, [state, drafting]);

  // Profiles made before the age question answer it once, but never in the middle of a draft.
  const token = social.identity?.token; const unasked = Boolean(token) && state?.profile.ageOk === false; const known13 = unasked && readAge() === "ok";
  useEffect(() => { if (known13) void answerAge(token!, true).catch(() => undefined); }, [known13, token]);
  if (unasked && !known13 && !drafting && !covered) return <LateAgeQuestion account={deviceHasAccount()} onOld={async () => { await answerAge(token!, true); keepAge(true); await social.retry(); }}
    onYoung={async () => { await answerAge(token!, false); keepAge(false); closeFriends(); forgetHere(); }} />;

  const shown = drafting ? [] : [...answered.filter((invite) => invite.id !== start?.id), ...sheet ? [] : calls].slice(0, 2);
  // Making a friend profile waits for the age question. Playing by link needs no profile, so that stays open to everyone.
  return <>
    {shown.length > 0 && <div className="calls">{shown.map((invite) => <Call key={invite.id} invite={invite} social={social} now={state!.serverNow} onOpen={() => void open(invite)} onDecline={() => { if (invite.direction === "incoming") void decline(invite); else { remember(OPENED, invite.id); redraw((count) => count + 1); } }} />)}</div>}
    {sheet && <AgeGate onClose={closeFriends} open={Boolean(sheet.onLink) || (Boolean(social.identity) && social.status !== "recovery")}><FriendsSheet key={sheet.token} social={social} token={sheet.token} onLink={sheet.onLink} typed={known ? null : typed} onTyped={(name) => { setTyped(name); storage.set("friend-name", name); }} /></AgeGate>}
  </>;
}

function Call({ invite, social, now, onOpen, onDecline }: { invite: SocialInvite; social: SocialController; now: number; onOpen: () => void; onDecline: () => void }) {
  const asked = invite.direction === "incoming"; const twist = twistOf(invite.settings); const busy = social.isPending(`invite:accept:${invite.id}`) || social.isPending(`invite:open:${invite.id}`);
  const art = formatOf(twist === "none" ? boardOf(invite.settings) : twist).cards.filter((key) => key !== BACK).slice(0, 2);
  return <section className="call" role="alert"><Face friend={invite.friend} />
    <div className="call-text"><strong className="truncate">{invite.friend.displayName}</strong><span>{asked ? "wants to draft" : "is ready to draft"}</span><small className="truncate">{modeTitle(invite.settings)}{asked && ` · ${minutesLeft(invite, now)}`}</small></div>
    <span className="call-art" aria-hidden="true">{art.map((key) => <img key={key} src={smallArt(key)} alt="" />)}</span>
    <div className="call-go"><button className="btn gold" disabled={busy} onClick={onOpen}>{asked ? "Play" : "Start draft"}</button><button className="btn" disabled={busy || social.isPending(`invite:decline:${invite.id}`)} onClick={onDecline}>{asked ? "Decline" : "Not now"}</button></div></section>;
}

function FriendsSheet({ social, token: given, onLink, typed, onTyped }: { social: SocialController; token: string; onLink?: () => void; /** Null when the visitor already has a name. */ typed: string | null; onTyped: (name: string) => void }) {
  const hub = useFriends((state) => state.hub); const [token, setToken] = useState(given); const [pasted, setPasted] = useState(""); const settings = useMemo(readSettings, []);
  const nameless = typed !== null && !typed.trim(); const friends = social.state?.friends ?? [];
  const url = useMemo(() => social.friendLink ? new URL(social.friendLink.path.replace(/^\/(?=#)/, "/draft"), window.location.origin).href : "", [social.friendLink]);
  const drop = () => { if (given) openFriends(); setToken(""); setPasted(""); if (/^#friend=/.test(window.location.hash)) window.history.replaceState(null, "", "/draft"); };
  const close = () => { if (token) drop(); closeFriends(); };
  const add = async () => { if (await social.acceptFriendLink(token)) { toast("Friend added"); drop(); } };
  const link = async () => {
    const made = social.friendLink ?? await social.createFriendLink(); if (!made) return;
    const address = new URL(made.path.replace(/^\/(?=#)/, "/draft"), window.location.origin).href;
    try { if (navigator.share && matchMedia("(pointer: coarse)").matches) await navigator.share({ title: "Draft Royale", url: address }); else { await navigator.clipboard.writeText(address); toast("Friend link copied"); } } catch { /* The link is on screen as well. */ }
  };
  const signedOut = !social.identity && <button className="btn" onClick={() => { close(); signIn(); }}>Sign in to see your friends</button>;
  return <Sheet title={onLink ? "Play a friend" : "Friends"} onClose={close}>
    {social.error && <div className="stack" role="alert"><p className="loss small">{social.error}</p><div className="row wrap">
      {social.status === "offline" || social.status === "recovery" ? <button className="btn sm" onClick={() => void social.retry()}>Try again</button> : <button className="btn sm" onClick={social.clearError}>OK</button>}
      {social.status === "recovery" && (deviceHasAccount() ? <button className="btn sm" onClick={() => { close(); signIn(); }}>Sign in</button> : <button className="btn sm" onClick={() => void social.startNewProfile()}>Start fresh</button>)}
    </div></div>}
    {typed !== null && !onLink && (token || !friends.length) && <input className="text-field" value={typed} maxLength={32} onChange={(event) => onTyped(event.target.value)} placeholder="Your name" aria-label="Your name" autoComplete="nickname" />}
    {token && social.status !== "recovery" ? <div className="friend-add"><strong>Add this friend?</strong><button className="btn gold" disabled={nameless || social.isPending(`friend-link:accept:${token}`)} onClick={() => void add()}>Add</button><button className="btn" onClick={drop}>Not now</button></div> : <>
      {social.status === "loading" && !social.state && <div className="skel" />}
      {hub && friends.length > 0 && <><FriendList hub={hub} /><Link className="friend-setup" to="/draft" onClick={closeFriends}><span className="truncate"><b>{modeTitle(settings)}</b> · {rulesSummary(settings)}</span><ChevronRight size={16} /></Link></>}
      {onLink ? <><button className={`btn ${friends.length ? "" : "gold big"}`} onClick={() => { closeFriends(); onLink(); }}><Link2 size={17} />{friends.length ? "Send a link instead" : "Send a link"}</button>{!friends.length && <button className="btn" onClick={() => openFriends()}><UserPlus size={17} />Add a friend</button>}{signedOut}</> : <><button className={`btn ${friends.length ? "" : "gold big"}`} disabled={nameless || social.status === "recovery" || social.isPending("friend-link:create")} onClick={() => void link()}><UserPlus size={17} />{friends.length ? "Add a friend" : "Get your friend link"}</button>
      {url && <input className="text-field" readOnly value={url} aria-label="Friend link" onFocus={(event) => event.currentTarget.select()} />}
      <form className="row" onSubmit={(event) => { event.preventDefault(); const found = parseFriendLink(pasted); if (found) setToken(found); else toast("Not a friend link"); }}><input className="text-field" value={pasted} onChange={(event) => setPasted(event.target.value)} placeholder="Paste a friend link" aria-label="Paste a friend link" autoComplete="off" /><button className="btn" disabled={!pasted.trim()}>Add</button></form>{signedOut}</>}</>}
  </Sheet>;
}
