import { useEffect, useSyncExternalStore } from "react";
import type { DeckDefinition } from "@draft-royale/shared";
import { commandId } from "../client";
import { onAccountChange } from "../accounts/accountClient";
import { readSocialIdentity } from "../socialClient";
import { libraryRequest, persistDeck } from "./deckApi";
import { readSavedDecks, writeSavedDecks } from "./deckUtils";

/** Decks live in this browser first, so saving never waits. Anyone signed in also has them copied to the account. */
const credential = () => { const identity = readSocialIdentity(); return identity?.profileId ? { profileId: identity.profileId, token: identity.token } : null; };
const listeners = new Set<() => void>();
let snapshot: readonly DeckDefinition[] = []; let loaded = false; let syncing: Promise<void> | null = null; let syncedFor = ""; let syncedAt = 0;
/** Deletions wait here while a sync is on its way, so the server's older list cannot bring a deck back. */
const removed = new Set<string>();
const unique = (decks: readonly DeckDefinition[]) => [...new Map(decks.map((deck) => [deck.id, deck])).values()];
const readAll = () => { const owner = credential()?.profileId; return unique([...(owner ? readSavedDecks(owner) : []), ...readSavedDecks()]); };
function refresh() { snapshot = readAll(); loaded = true; listeners.forEach((listener) => listener()); }
/** Everything is kept under one key at a time: the account's when there is one, this browser's when there is not. */
function store(decks: readonly DeckDefinition[]) {
  const owner = credential()?.profileId;
  writeSavedDecks(decks, owner); if (owner) writeSavedDecks([]);
  refresh();
}
export const savedDecks = () => { if (!loaded) refresh(); return snapshot; };

export async function saveDeck(deck: DeckDefinition) { store([deck, ...readAll().filter((entry) => entry.id !== deck.id)]); await upload(deck); }
export const renameDeck = (deck: DeckDefinition, name: string) => { const next = { ...deck, name: name.trim().slice(0, 80) || deck.name }; store(readAll().map((entry) => entry.id === deck.id ? next : entry)); return upload(next); };
/** Returns a way to put the deck back. */
export function removeDeck(deck: DeckDefinition) {
  const at = readAll().findIndex((entry) => entry.id === deck.id);
  store(readAll().filter((entry) => entry.id !== deck.id)); removed.add(deck.id);
  const user = credential();
  const gone = user && deck.id.startsWith("deck_") ? libraryRequest(`/${encodeURIComponent(deck.id)}`, user, undefined, "DELETE").catch(() => undefined) : Promise.resolve();
  return () => {
    removed.delete(deck.id);
    const back = readAll(); back.splice(Math.max(0, at), 0, deck); store(back);
    void gone.then(() => upload(deck, true));
  };
}
/** A deck not yet on the server always goes up under the same command, so two tabs cannot store it twice. */
async function upload(deck: DeckDefinition, again = false) {
  const user = credential(); if (!user) return;
  try {
    const { deck: kept } = await persistDeck(deck, deck.visibility ?? "private", user, again || deck.id.startsWith("deck_") ? commandId() : `${deck.id}:${deck.name}`.slice(0, 100));
    if (credential()?.profileId !== user.profileId) return;
    if (!readAll().some((entry) => entry.id === deck.id)) { if (removed.has(deck.id)) await libraryRequest(`/${encodeURIComponent(kept.id)}`, user, undefined, "DELETE"); return; }
    store(unique(readAll().map((entry) => entry.id === deck.id ? kept : entry)));
  } catch { /* It stays in this browser and goes up with the next sync. */ }
}
/** Brings down the account's decks and sends up any saved here first. */
export function syncSavedDecks(): Promise<void> {
  const user = credential(); if (!user || syncing || (syncedFor === user.profileId && Date.now() - syncedAt < 30_000)) return syncing ?? Promise.resolve();
  syncing = (async () => {
    const { decks } = await libraryRequest<{ decks: DeckDefinition[] }>("/mine", user);
    if (credential()?.profileId !== user.profileId) return;
    syncedFor = user.profileId; syncedAt = Date.now();
    const local = readAll().filter((deck) => !deck.id.startsWith("deck_"));
    store(unique([...local, ...decks.filter((deck) => !removed.has(deck.id))]));
    for (const deck of local) await upload(deck);
  })().catch(() => undefined).finally(() => { syncing = null; if (credential() && credential()?.profileId !== user.profileId) void syncSavedDecks(); });
  return syncing;
}
/** The server does not know what this browser saved. */
const NONE: readonly DeckDefinition[] = [];
export function useSavedDecks(): readonly DeckDefinition[] {
  useEffect(() => { refresh(); void syncSavedDecks(); return onAccountChange(() => { refresh(); void syncSavedDecks(); }); }, []);
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener); }, savedDecks, () => NONE);
}
