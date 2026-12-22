import { useCallback, useEffect, useState } from "react";
import { Bookmark, ChevronRight, Dices, History, Layers, Pencil, Swords, UserPlus, Users, X } from "lucide-react";
import { DEFAULT_ARENA_SETTINGS, type ArenaCollection, type ArenaSettings, type PlayerPage, type SocialFriend } from "@draft-royale/shared";
import { AccountPanel, SignInSheet, useAccount } from "../../arena/accounts/AccountControl";
import { deviceHasAccount } from "../../arena/accounts/accountClient";
import { importArenaCollection, storage } from "../../arena/client";
import { modeTitle } from "../../arena/components/rules";
import { useSavedDecks } from "../../arena/decks/savedDecks";
import { readSocialIdentity } from "../../arena/socialClient";
import { useSocial } from "../../arena/useSocial";
import { useApi } from "../api";
import { rememberPlayer, setMe, useMe, useRecentPlayers, type Me } from "../me";
import { claimPlayer } from "../mine";
import { Link, navigate, tagPath } from "../router";
import { compact, Empty, PlayerSearch, Sheet, Skeleton, toast } from "../ui";
import "./me.css";

export default function MePage() {
  const me = useMe(); const recent = useRecentPlayers(); const account = useAccount(); const [signing, setSigning] = useState(() => window.location.hash === "#sign-in"); const [changing, setChanging] = useState(false);
  useEffect(() => { const show = () => setSigning(true); window.addEventListener("draft-royale:sign-in", show); return () => window.removeEventListener("draft-royale:sign-in", show); }, []);
  // People signed in before players were remembered on their own already have a tag on the account.
  useEffect(() => { if (!me && account?.tag && !storage.get("me-removed", false)) setMe({ tag: account.tag, name: account.displayName }); }, [me, account]);
  const choose = async (player: { tag: string }) => { await claimPlayer(player); setChanging(false); };
  const close = useCallback(() => { setSigning(false); if (window.location.hash === "#sign-in") window.history.replaceState(null, "", "/me"); }, []);
  const identity = readSocialIdentity();

  return <main className="page me">
    {me ? <><PlayerPanel key={me.tag} me={me} onChange={() => setChanging(true)} /><Shortcuts me={me} /></>
      : <section className="me-hero stack"><h1 className="h1">Your player</h1><PlayerSearch onPick={choose} action="Add" />{recent.length > 0 && <div className="me-recent">{recent.slice(0, 3).map((player) => <button className="chip" key={player.tag} onClick={() => setMe(player)}>{player.name}</button>)}</div>}{!account && <button className="me-sign" onClick={() => setSigning(true)}>Sign in</button>}</section>}
    {(me || account) && identity && <Friends key={identity.token} me={me} name={me?.name ?? account?.displayName ?? "Player"} onSignIn={() => setSigning(true)} />}
    {(me || account) && <AccountPanel account={account} onSignIn={() => setSigning(true)} />}
    {changing && <Sheet title="Change player" onClose={() => setChanging(false)}><PlayerSearch autoFocus action="Save" onPick={choose} /></Sheet>}
    {signing && <SignInSheet onClose={close} />}
  </main>;
}

function PlayerPanel({ me, onChange }: { me: Me; onChange: () => void }) {
  const { data, error, retry } = useApi<PlayerPage>(`/api/players/${tagPath(me.tag)}`); const player = data?.player;
  useEffect(() => { if (player && player.name !== me.name) { setMe({ tag: me.tag, name: player.name }); rememberPlayer({ tag: me.tag, name: player.name }); } }, [player, me]);
  const remove = () => setMe(null);
  return <section className="panel me-player">
    <Link to={`/p/${tagPath(me.tag)}`} className="me-name"><span className="stack" style={{ gap: 2 }}><span className="h1 truncate">{player?.name ?? me.name}</span><span className="small dim truncate">{[me.tag, player?.clan].filter(Boolean).join(" · ")}</span></span><ChevronRight size={22} /></Link>
    {error ? <p className="small loss" role="alert">{error.message} {error.status !== 404 && <button className="me-retry" onClick={retry}>Retry</button>}</p>
      : <div className="me-facts">{([["Trophies", player && (player.trophies || !data.stale ? compact(player.trophies) : "–")], ["King level", player && (player.kingLevel || "–")], ["Cards", player && (player.cards.length || "–")], ["Games", data && compact(data.overall.games)]] as const).map(([label, value]) => <div className="stat" key={label}><b>{value ?? <i className="skel" />}</b><span>{label}</span></div>)}</div>}
    <div className="row"><button className="btn sm" onClick={onChange}><Pencil size={14} />Change</button><button className="btn sm" onClick={remove}><X size={15} />Remove</button></div>
  </section>;
}
function Shortcuts({ me }: { me: Me }) {
  const saved = useSavedDecks(); const base = `/p/${tagPath(me.tag)}`;
  const links = [{ to: `${base}/decks`, label: "My decks", icon: Layers }, { to: `${base}/rivals`, label: "Rivals", icon: Users }, { to: `${base}/battles`, label: "Battles", icon: History }, { to: "/saved", label: "Saved decks", icon: Bookmark, count: saved.length }, { to: "/roulette", label: "Roulette", icon: Dices }, { to: "/draft", label: "Draft", icon: Swords }];
  return <nav className="me-links" aria-label="Shortcuts">{links.map(({ to, label, icon: Icon, count }) => <Link className="panel" key={label} to={to}><Icon size={22} /><strong>{label}</strong>{count ? <span className="tag">{count}</span> : null}</Link>)}</nav>;
}

function Friends({ me, name, onSignIn }: { me: Me | null; name: string; onSignIn: () => void }) {
  const social = useSocial(name); const tags = useFriendTags(social.identity?.token, social.state?.friends.length ?? 0); const [removing, setRemoving] = useState(""); const [link, setLink] = useState("");
  const draft = async (friend: SocialFriend) => {
    const settings: ArenaSettings = { ...DEFAULT_ARENA_SETTINGS, ...storage.get<Partial<ArenaSettings>>("settings", {}) };
    let collection: ArenaCollection = { cards: null, forms: null, source: "unrestricted" };
    try { if (me && storage.get("draft-own-cards", false)) collection = (await importArenaCollection(me.tag)).collection; } catch { toast("Your cards did not load"); return; }
    if (await social.inviteFriend(friend.id, settings, collection)) { toast(`Invite sent to ${friend.displayName}`); navigate("/draft"); }
  };
  const add = async () => {
    const made = social.friendLink ?? await social.createFriendLink(); if (!made) return;
    const url = new URL(made.path.replace(/^\/(?=#)/, "/draft"), window.location.origin).href;
    try { if (navigator.share && matchMedia("(pointer: coarse)").matches) await navigator.share({ title: "Draft Royale", url }); else { await navigator.clipboard.writeText(url); toast("Friend link copied"); } }
    catch (error) { if ((error as Error).name !== "AbortError") setLink(url); }
  };
  const invites = social.state?.incomingInvites.filter((invite) => invite.status === "pending") ?? []; const friends = social.state?.friends ?? [];
  return <section className="stack"><div className="row spread"><h2 className="h2">Friends</h2>{friends.length > 0 && <button className="btn sm" disabled={!social.state || social.isPending("friend-link:create")} onClick={() => void add()}><UserPlus size={15} />Add friend</button>}</div>
    {social.error && <p className="small loss" role="alert">{social.error} {social.status === "recovery" && deviceHasAccount() ? <button className="me-retry" onClick={onSignIn}>Sign in</button> : <button className="me-retry" onClick={() => void (social.status === "recovery" ? social.startNewProfile() : social.retry())}>{social.status === "recovery" ? "Start fresh" : "Retry"}</button>}</p>}
    {link && <input className="me-link" readOnly value={link} aria-label="Friend link" onFocus={(event) => event.currentTarget.select()} />}
    {invites.map((invite) => <div className="panel me-friend" key={invite.id}><strong className="truncate"><span className="live-dot" /> {invite.friend.displayName} · {modeTitle(invite.settings)}</strong><Link className="btn gold sm" to="/draft">Play</Link></div>)}
    {!social.state ? !social.error && <Skeleton height={64} count={2} /> : friends.length ? <div className="panel me-list">{friends.map((friend) => { const tag = tags.get(friend.id); return <div className="me-friend" key={friend.id}>
      {removing === friend.id ? <><strong className="truncate">Remove {friend.displayName}?</strong><button className="btn sm" onClick={() => void social.removeFriend(friend.id).then(() => setRemoving(""))}>Remove</button><button className="btn sm" onClick={() => setRemoving("")}>Keep</button></>
        : <>{tag ? <Link to={`/p/${tagPath(tag)}`} className="truncate"><strong>{friend.displayName}</strong></Link> : <strong className="truncate">{friend.displayName}</strong>}
          {me && tag && tag !== me.tag && <Link className="btn sm" to={`/vs/${tagPath(me.tag)}/${tagPath(tag)}`}>Rivalry</Link>}<button className="btn gold sm" disabled={social.isPending(`invite:create:${friend.id}`)} onClick={() => void draft(friend)}>Draft</button><button className="me-drop" aria-label={`Remove ${friend.displayName}`} onClick={() => setRemoving(friend.id)}><X size={16} /></button></>}
    </div>; })}</div> : <Empty title="No friends yet"><button className="btn gold" disabled={social.isPending("friend-link:create")} onClick={() => void add()}><UserPlus size={17} />Add friend</button></Empty>}
  </section>;
}
/** Friends are stored by name. The tracker knows which player each one follows. */
function useFriendTags(token: string | undefined, count: number) {
  const [tags, setTags] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    if (!token || !count) return;
    let live = true;
    void fetch("/api/tracker/summary", { headers: { Authorization: `Bearer ${token}` } }).then((response) => response.ok ? response.json() as Promise<{ summary?: { players?: { tag: string; activeProfileIds?: string[] }[] } }> : null)
      .then((body) => { if (live && body?.summary?.players) setTags(new Map(body.summary.players.flatMap((player) => (player.activeProfileIds ?? []).map((id): [string, string] => [id, player.tag])))); }).catch(() => undefined);
    return () => { live = false; };
  }, [token, count]);
  return tags;
}
