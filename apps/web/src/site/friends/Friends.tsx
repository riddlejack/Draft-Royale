import { useEffect, useState, type ComponentType } from "react";
import { Users } from "lucide-react";
import { onAccountChange } from "../../arena/accounts/accountClient";
import { readSocialIdentity } from "../../arena/socialClient";
import { heldToken, isHere, openFriends, useFriends } from "./store";

/** Friends, one tap away on every page, with how many are here now. */
export function FriendsButton() {
  const here = useFriends(({ hub }) => hub?.social.state?.friends.filter(isHere).length ?? 0);
  const calls = useFriends(({ hub }) => hub?.social.state?.incomingInvites.filter((invite) => invite.status === "pending").length ?? 0);
  return <button className={`friends-button${calls ? " is-called" : ""}`} onClick={() => openFriends()} aria-label={`Friends${calls ? `, ${calls} waiting for you` : here ? `, ${here} online` : ""}`}><Users size={18} /><span className="friends-word">Friends</span>{calls || here ? <b>{calls || here}</b> : null}</button>;
}

/** Keeps the friends connection open on every page, but only for people who have friends or are adding one. */
export function FriendsHost() {
  const sheet = useFriends((state) => state.sheet); const [who, setWho] = useState<{ token: string | null; run: number }>({ token: null, run: 0 }); const [Hub, setHub] = useState<ComponentType | null>(null);
  useEffect(() => {
    // Signing in or out starts the connection over. A profile it has just made itself does not.
    const read = () => { const token = readSocialIdentity()?.token ?? null; const held = heldToken(); setWho((now) => now.token === token && held === undefined ? now : { token, run: (held === undefined ? now.token : held) === token ? now.run : now.run + 1 }); };
    const timer = setTimeout(read, 300); const stop = onAccountChange(read);
    return () => { clearTimeout(timer); stop(); };
  }, [sheet]);
  const wanted = who.token !== null || sheet !== null;
  useEffect(() => { if (!wanted || Hub) return; let live = true; void import("./Hub").then((module) => { if (live) setHub(() => module.default); }, () => undefined); return () => { live = false; }; }, [wanted, Hub, sheet]);
  return wanted && Hub ? <Hub key={who.run} /> : null;
}
