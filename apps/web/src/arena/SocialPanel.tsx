import { navigate } from "../site/router";
import { useEffect, useMemo, useState } from "react";
import { Swords, UserMinus, UserPlus } from "lucide-react";
import type { ArenaCollection, ArenaSettings, SocialFriend, SocialInvite } from "@draft-royale/shared";
import { Sheet, toast } from "../site/ui";
import type { SocialController } from "./useSocial";
import { deviceHasAccount } from "./accounts/accountClient";
import { modeTitle, rulesSummary } from "./components/rules";

export function parseFriendLink(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return "";
  try {
    const url = new URL(trimmed, window.location.origin);
    const token = new URLSearchParams(url.hash.slice(1)).get("friend");
    if (token) return token;
  } catch { /* A bare token is handled below. */ }
  const hashToken = new URLSearchParams(trimmed.replace(/^.*#/, "")).get("friend");
  if (hashToken) return hashToken;
  return /^[A-Za-z0-9_-]{43}$/.test(trimmed) ? trimmed : "";
}

const minutesLeft = (invite: SocialInvite, serverNow: number) => `${Math.max(1, Math.ceil((invite.expiresAt - serverNow) / 60_000))}m left`;

export interface SocialPanelProps { social: SocialController; settings: ArenaSettings; collection: () => Promise<ArenaCollection>; friendToken: string; onFriendDone: () => void; onOpen: (inviteId: string, accept: boolean) => Promise<void>; onClose: () => void }

export function SocialPanel({ social, settings, collection, friendToken, onFriendDone, onOpen, onClose }: SocialPanelProps) {
  const [token, setToken] = useState(friendToken); const [pasted, setPasted] = useState(""); const [removing, setRemoving] = useState<SocialFriend | null>(null);
  const url = useMemo(() => social.friendLink ? new URL(social.friendLink.path.replace(/^\/(?=#)/, "/draft"), window.location.origin).href : "", [social.friendLink]);
  const invites = [...(social.state?.incomingInvites ?? []), ...(social.state?.outgoingInvites ?? [])].filter((invite) => invite.status === "pending" || invite.status === "accepted");
  useEffect(() => { if (!friendToken && social.status === "idle") void social.activate(); }, [friendToken, social]);
  const accept = async () => { if (await social.acceptFriendLink(token)) { toast("Friend added"); setToken(""); setPasted(""); onFriendDone(); } };
  const invite = async (friend: SocialFriend) => { if (await social.inviteFriend(friend.id, settings, await collection())) toast(`Invite sent to ${friend.displayName}`); };
  const link = async () => { if (!url) { await social.createFriendLink(); return; } await navigator.clipboard.writeText(url).then(() => toast("Link copied"), () => toast("Could not copy")); };

  return <Sheet title="Friends" onClose={onClose}>
    {social.error && <div className="stack" role="alert"><p className="loss small">{social.error}</p><div className="row wrap">
      {social.status === "offline" || social.status === "recovery" ? <button className="btn sm" onClick={() => void social.retry()}>Try again</button> : <button className="btn sm" onClick={social.clearError}>OK</button>}
      {social.status === "recovery" && (deviceHasAccount() ? <button className="btn sm" onClick={() => { onClose(); navigate("/me#sign-in"); }}>Sign in</button> : <button className="btn sm" onClick={() => void social.startNewProfile()}>Start fresh</button>)}
    </div></div>}
    {token && social.status !== "recovery" && <div className="friend-row"><strong>Add this friend?</strong><button className="btn gold sm" disabled={social.isPending(`friend-link:accept:${token}`)} onClick={() => void accept()}>Add</button><button className="btn sm" onClick={() => { setToken(""); onFriendDone(); }}>Not now</button></div>}
    {social.status === "loading" && !social.state && <div className="skel" />}
    {invites.map((item) => <div className="friend-row" key={`${item.direction}:${item.id}`}><span className="truncate"><strong>{item.friend.displayName}</strong><small className="dim">{modeTitle(item.settings)} · {item.status === "accepted" ? "Accepted" : minutesLeft(item, social.state!.serverNow)}</small></span>
      {item.status === "accepted" ? <button className="btn gold sm" onClick={() => void onOpen(item.id, false)}>Open</button> : item.direction === "incoming" ? <><button className="btn gold sm" onClick={() => void onOpen(item.id, true)}>Play</button><button className="btn sm" onClick={() => void social.declineInvite(item.id)}>Decline</button></> : <button className="btn sm" onClick={() => void social.cancelInvite(item.id)}>Cancel</button>}</div>)}
    {social.state && <><div className="row spread"><span className="eyebrow">{modeTitle(settings)} · {rulesSummary(settings)}</span></div>
      {social.state.friends.map((friend) => <div className="friend-row" key={friend.id}><strong className="truncate">{friend.displayName}</strong>{removing?.id === friend.id ? <><button className="btn sm" onClick={() => void social.removeFriend(friend.id).then((done) => done && setRemoving(null))}>Remove</button><button className="btn sm" onClick={() => setRemoving(null)}>Keep</button></> : <><button className="btn gold sm" disabled={social.isPending(`invite:create:${friend.id}`)} onClick={() => void invite(friend)}><Swords size={15} />Invite</button><button className="btn sm icon" aria-label={`Remove ${friend.displayName}`} onClick={() => setRemoving(friend)}><UserMinus size={15} /></button></>}</div>)}
      <button className={`btn ${social.state.friends.length ? "" : "gold"}`} disabled={social.isPending("friend-link:create")} onClick={() => void link()}><UserPlus size={16} />{url ? "Copy friend link" : "Create friend link"}</button>
      {url && <input className="text-field" readOnly value={url} aria-label="Friend link" onFocus={(event) => event.currentTarget.select()} />}
      <form className="row" onSubmit={(event) => { event.preventDefault(); const found = parseFriendLink(pasted); if (found) setToken(found); else toast("Not a friend link"); }}><input className="text-field" value={pasted} onChange={(event) => setPasted(event.target.value)} placeholder="Paste a friend link" aria-label="Paste a friend link" autoComplete="off" /><button className="btn" disabled={!pasted.trim()}>Add</button></form></>}
  </Sheet>;
}
