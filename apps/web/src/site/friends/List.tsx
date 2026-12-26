import { useState } from "react";
import { Swords, X } from "lucide-react";
import type { SocialFriend, SocialInvite, SocialState } from "@draft-royale/shared";
import { modeTitle } from "../../arena/components/rules";
import { Link, tagPath } from "../router";
import { ago } from "../ui";
import { answered, byPresence, isHere, useFriends, type FriendsHub } from "./store";

export const minutesLeft = (invite: SocialInvite, now: number) => `${Math.max(1, Math.ceil((invite.expiresAt - now) / 60_000))}m left`;
/** The one invite between two people that still matters: a question first, then a yes that has not been taken up. */
function inviteWith(state: SocialState, friend: SocialFriend) {
  const between = [...state.incomingInvites, ...state.outgoingInvites].filter((invite) => invite.friend.id === friend.id);
  return between.find((invite) => invite.status === "pending" && invite.expiresAt > state.serverNow) ?? answered(state).find((invite) => invite.friend.id === friend.id) ?? null;
}
export function presenceText(friend: SocialFriend) {
  if (friend.presence === "online") return "Online";
  if (friend.presence === "drafting") return "In a draft";
  if (friend.presence === "away") return "Away";
  if (!friend.seenAt) return "Offline";
  const last = ago(new Date(friend.seenAt).toISOString()); return last === "now" ? "Just left" : `Online ${last}`;
}
export const Face = ({ friend }: { friend: Pick<SocialFriend, "displayName"> & Partial<Pick<SocialFriend, "presence">> }) => <span className={`friend-face${friend.presence ? ` is-${friend.presence}-now` : ""}`} aria-hidden="true">{Array.from(friend.displayName)[0]?.toUpperCase()}</span>;

function Actions({ hub, friend, invite }: { hub: FriendsHub; friend: SocialFriend; invite: SocialInvite | null }) {
  const { social } = hub;
  if (invite?.status === "accepted") return <button className="btn gold sm" disabled={social.isPending(`invite:open:${invite.id}`)} onClick={() => void hub.open(invite)}>Open</button>;
  if (invite?.direction === "incoming") return <><button className="btn gold sm" disabled={social.isPending(`invite:accept:${invite.id}`)} onClick={() => void hub.open(invite)}>Play</button><button className="btn sm" disabled={social.isPending(`invite:decline:${invite.id}`)} onClick={() => void hub.decline(invite)}>Decline</button></>;
  if (invite) return <button className="btn sm" disabled={social.isPending(`invite:cancel:${invite.id}`)} onClick={() => void social.cancelInvite(invite.id)}>Cancel</button>;
  return <button className={`btn sm${isHere(friend) ? " gold" : ""}`} disabled={social.isPending(`invite:create:${friend.id}`)} onClick={() => void hub.send(friend)}><Swords size={15} />Invite</button>;
}

/** Everyone, whoever can play first. `tags` are the players friends follow, where that is known. */
export function FriendList({ hub, tags, mine }: { hub: FriendsHub; tags?: ReadonlyMap<string, string>; mine?: string }) {
  const [removing, setRemoving] = useState(""); const { social } = hub; const state = social.state; if (!state) return null;
  const calling = new Set(state.incomingInvites.filter((invite) => invite.status === "pending").map((invite) => invite.friend.id));
  return <ul className="friend-list">{byPresence(state.friends, calling).map((friend) => {
    const invite = inviteWith(state, friend); const tag = tags?.get(friend.id); const name = <strong className="truncate">{friend.displayName}</strong>;
    if (removing === friend.id) return <li key={friend.id}><strong className="truncate friend-who">Remove {friend.displayName}?</strong><button className="btn sm" onClick={() => void social.removeFriend(friend.id).then(() => setRemoving(""))}>Remove</button><button className="btn sm" onClick={() => setRemoving("")}>Keep</button></li>;
    return <li key={friend.id}><Face friend={friend} />
      <span className="friend-who">{tag ? <Link to={`/p/${tagPath(tag)}`} className="truncate">{name}</Link> : name}
        <small className={invite || isHere(friend) ? "is-live" : ""}>{!invite ? presenceText(friend) : invite.status === "accepted" ? "Ready to draft" : invite.direction === "incoming" ? `Invited you · ${modeTitle(invite.settings)}` : `Invited · ${minutesLeft(invite, state.serverNow)}`}</small></span>
      {!invite && mine && tag && tag !== mine && <Link className="btn sm friend-rivalry" to={`/vs/${tagPath(mine)}/${tagPath(tag)}`}>Rivalry</Link>}
      <Actions hub={hub} friend={friend} invite={invite} />
      {!invite && <button className="friend-drop" aria-label={`Remove ${friend.displayName}`} onClick={() => setRemoving(friend.id)}><X size={16} /></button>}</li>;
  })}</ul>;
}

/** On the draft page: friends who could play this minute, or are being asked. Nothing at all when nobody is here. */
export function OnlineFriends() {
  const hub = useFriends((state) => state.hub); const state = hub?.social.state; if (!hub || !state) return null;
  const here = byPresence(state.friends).flatMap((friend) => { const invite = inviteWith(state, friend); return isHere(friend) || invite?.status === "pending" ? [{ friend, invite }] : []; }).slice(0, 6);
  if (!here.length) return null;
  return <section className="here-now" aria-label="Friends online">{here.map(({ friend, invite }) => <div key={friend.id}><Face friend={friend} /><span className="friend-who"><strong className="truncate">{friend.displayName}</strong><small className="is-live">{invite?.status === "pending" ? invite.direction === "incoming" ? "Invited you" : `Invited · ${minutesLeft(invite, state.serverNow)}` : presenceText(friend)}</small></span><Actions hub={hub} friend={friend} invite={invite?.status === "pending" ? invite : null} /></div>)}</section>;
}
