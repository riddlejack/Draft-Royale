import { useSyncExternalStore } from "react";
import { storage } from "../../arena/client";
import type { SocialFriend, SocialInvite, SocialPresence, SocialState } from "@draft-royale/shared";
import type { SocialController } from "../../arena/useSocial";

/** What the pages can ask of the one friends connection. It loads on its own, so this is null until it is there. */
export interface FriendsHub { social: SocialController; send: (friend: SocialFriend) => Promise<void>; open: (invite: SocialInvite) => Promise<void>; decline: (invite: SocialInvite) => Promise<void> }
interface FriendsState { hub: FriendsHub | null; /** Open, with the friend link that opened it, or as the choice of who to play. */ sheet: { token: string; onLink?: () => void } | null; /** A draft screen fills the page. */ covered: boolean; /** Cards are being picked, so nothing may pop up. */ drafting: boolean }

const START: FriendsState = { hub: null, sheet: null, covered: false, drafting: false };
let state = START; const listeners = new Set<() => void>();
const set = (next: Partial<FriendsState>) => { state = { ...state, ...next }; listeners.forEach((listener) => listener()); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
/** `pick` must return something that stays the same until it changes, because the connection reports often. */
export const useFriends = <T,>(pick: (state: FriendsState) => T): T => useSyncExternalStore(subscribe, () => pick(state), () => pick(START));

/** The profile the connection speaks for; undefined while there is no connection. */
export const heldToken = () => state.hub ? state.hub.social.identity?.token ?? null : undefined;
export const friendsNow = () => state.hub?.social.state?.friends ?? null;
export const setHub = (hub: FriendsHub | null) => set({ hub });
export const openFriends = (token = "", onLink?: () => void) => set({ sheet: { token, onLink } });
export const closeFriends = () => set({ sheet: null });
export const setScreen = (covered: boolean, drafting: boolean) => { if (covered !== state.covered || drafting !== state.drafting) set({ covered, drafting }); };

/** What friends are told about this page. */
export const doing = (): Exclude<SocialPresence, "offline"> => document.hidden ? "away" : state.drafting ? "drafting" : "online";
export function onDoing(listener: () => void) {
  let last = doing(); const check = () => { const next = doing(); if (next !== last) { last = next; listener(); } };
  const stop = subscribe(check); document.addEventListener("visibilitychange", check);
  return () => { stop(); document.removeEventListener("visibilitychange", check); };
}

/** Lists of invite ids kept between visits and shared by every tab. */
export const remembered = (key: string) => storage.get<string[]>(key, []);
export const remember = (key: string, id: string) => storage.set(key, [...new Set([...remembered(key), id])].slice(-40));
export const OPENED = "social-opened-invites"; const ANSWERED_MS = 15 * 60_000;
/** Invites a friend has just said yes to, whose draft has not been opened yet. */
export const answered = (state: SocialState) => { const opened = remembered(OPENED); return state.outgoingInvites.filter((invite) => invite.status === "accepted" && !opened.includes(invite.id) && invite.respondedAt !== null && state.serverNow - invite.respondedAt < ANSWERED_MS); };

export const isHere = (friend: SocialFriend) => friend.presence === "online" || friend.presence === "drafting";
const RANK: Record<SocialPresence, number> = { online: 0, drafting: 1, away: 2, offline: 3 };
/** Whoever is waiting for an answer first, then whoever can play, then whoever was here last. */
export const byPresence = (friends: readonly SocialFriend[], calling: ReadonlySet<string> = new Set()) => [...friends].sort((a, b) =>
  Number(calling.has(b.id)) - Number(calling.has(a.id)) || (RANK[a.presence] ?? 3) - (RANK[b.presence] ?? 3) || (b.seenAt ?? 0) - (a.seenAt ?? 0) || a.displayName.localeCompare(b.displayName));
