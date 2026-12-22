import { useSyncExternalStore } from "react";
import type { SearchHit } from "@draft-royale/shared";
import { storage } from "../arena/client";
import { rememberedAccount } from "../arena/accounts/accountClient";
import { readBoot } from "./boot";
import { forgetPages } from "./offline";

export { cleanTag } from "./find-player";

/** The player this browser belongs to. No account needed: the tag is public and only remembered here. */
export interface Me { tag: string; name: string }
/** People who signed in before tags were remembered here are already known by their account. */
const fromAccount = (): Me | null => { const account = rememberedAccount(); return account?.tag ? { tag: account.tag, name: account.displayName } : null; };
let current: Me | null = storage.get<Me | null | undefined>("me", undefined) === undefined ? fromAccount() : storage.get<Me | null>("me", null);
let recent: Me[] = storage.get<Me[]>("recent-players", []);
const NOBODY: Me[] = [];
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); };

/** The server draws this visitor's own page when it knows the public tag and the level decks are judged at. */
export function tellServer() {
  if (typeof document === "undefined") return;
  const chosen = storage.get<{ tag: string; level: number } | null>("target-level", null);
  const value = current ? encodeURIComponent([current.tag.replace(/^#/, ""), chosen?.tag === current.tag ? chosen.level : "", current.name].join(".")) : "";
  if ((document.cookie.match(/(?:^|; )dr-me=([^;]*)/)?.[1] ?? "") === value) return;
  document.cookie = `dr-me=${value}; path=/; max-age=${value ? 31_536_000 : 0}; samesite=lax${window.location.protocol === "https:" ? "; secure" : ""}`;
  forgetPages();
}
export const readMe = () => current;
/** Removing the player is remembered too, so a signed-in account does not put them back. */
export function setMe(next: Me | null) { current = next; storage.set("me", next); storage.set("me-removed", next === null); tellServer(); listeners.forEach((listener) => listener()); }
export function rememberPlayer(player: Me) {
  recent = [player, ...recent.filter((entry) => entry.tag !== player.tag)].slice(0, 6);
  storage.set("recent-players", recent); listeners.forEach((listener) => listener());
}
/** What a search result said about a player, for the moment before their page has loaded. */
const seen = new Map<string, SearchHit>();
export const seenPlayer = (tag: string) => seen.get(tag);
export function noteSeen(hit: SearchHit) { seen.set(hit.tag, hit); }
export const useMe = () => useSyncExternalStore(subscribe, () => current, () => readBoot()?.me ?? null);
export const useRecentPlayers = () => useSyncExternalStore(subscribe, () => recent, () => NOBODY);
