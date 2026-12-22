import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { ArenaCard, FitDeck, OwnedCard, PlayerCard, PlayerPage, SiteDeck } from "@draft-royale/shared";
import { fitDeck, targetLevel } from "@draft-royale/shared";
import { storage } from "../arena/client";
import { getJson, SiteApiError, useApi } from "./api";
import { useCards } from "./cards";
import { readBoot } from "./boot";
import { rememberPlayer, setMe, tellServer, useMe } from "./me";
import { tagPath } from "./router";
import { ownedMap, PlayerSearch } from "./ui";

/** The level decks are judged at. Unset, it follows the account. */
let chosen: { tag: string; level: number } | null = storage.get("target-level", null);
const listeners = new Set<() => void>();
let drawn: { tag: string; level: number } | null = null;
/** The level the server drew with, for the first render only. */
const drawnWith = () => { const boot = readBoot(); return boot?.me && boot.level ? drawn?.tag === boot.me.tag && drawn.level === boot.level ? drawn : (drawn = { tag: boot.me.tag, level: boot.level }) : null; };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); };

export interface Mine { player: PlayerCard; owned: ReadonlyMap<number, OwnedCard>; target: number; setTarget: (level: number) => void; fit: (deck: SiteDeck, levelsMatter?: boolean) => FitDeck }
/** This visitor's own cards, for showing levels and fit on any deck. Null without a player or while loading. */
export function useMine(): { mine: Mine | null; loading: boolean; error: SiteApiError | null; retry: () => void } {
  const me = useMe(); const cards = useCards();
  const { data, loading, error, refreshing, retry } = useApi<PlayerPage>(me ? `/api/players/${tagPath(me.tag)}` : null);
  const pick = useSyncExternalStore(subscribe, () => chosen, drawnWith);
  // On record from other people's battles: the cards are still on their way.
  const waiting = Boolean(data && !data.player.cards.length); const player = waiting ? undefined : data?.player;
  const owned = useMemo(() => ownedMap(player?.cards), [player]);
  const target = player ? pick?.tag === player.tag ? pick.level : targetLevel(player.cards) : 0;
  const setTarget = useCallback((level: number) => { if (!player) return; chosen = { tag: player.tag, level }; storage.set("target-level", chosen); tellServer(); listeners.forEach((listener) => listener()); }, [player]);
  const fit = useCallback((deck: SiteDeck, levelsMatter = true) => fitDeck(deck, owned ?? new Map(), { target, levelsMatter, keyCards: winCards(deck, cards) }), [owned, target, cards]);
  return { mine: player && owned ? { player, owned, target, setTarget, fit } : null, loading: loading || (waiting && refreshing), error: error ?? (waiting && !refreshing ? new SiteApiError("Your cards are not loading right now", 503) : null), retry };
}
const winCards = (deck: SiteDeck, cards: ReadonlyMap<number, ArenaCard>) => new Set(deck.cards.map(({ id }) => id).filter((id) => cards.get(id)?.name === deck.archetype));

/** Confirms the player exists. Looking someone up does not make them this browser's player. */
export async function findPlayer({ tag }: { tag: string }) {
  const { player } = await getJson<PlayerPage>(`/api/players/${tagPath(tag)}`);
  const found = { tag: player.tag, name: player.name };
  rememberPlayer(found);
  return found;
}
/** For the boxes that ask who you are: a player that does not exist leaves things as they were. */
export async function claimPlayer(player: { tag: string }) { const found = await findPlayer(player); setMe(found); return found; }
/** The one-line way in, shown where a player's levels would be. */
export function AddMe() { return <div className="add-me"><PlayerSearch onPick={claimPlayer} action="Add" placeholder="Your #TAG or name" /></div>; }
