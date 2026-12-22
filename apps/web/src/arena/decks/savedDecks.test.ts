import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeckDefinition } from "@draft-royale/shared";

const deck = (id: string, name = id): DeckDefinition => ({ id, name, mode: "custom", cards: Array.from({ length: 8 }, (_, index) => `card-${index}`), source: { kind: "local", label: "Test" } });
const kept = new Map<string, string>(); let server: DeckDefinition[] = []; const calls: { method: string; commandId?: string }[] = [];
const signIn = () => kept.set("draft-royale:social-profile", JSON.stringify({ version: 1, profileId: "profile_1", token: "t".repeat(43) }));

describe("saved decks", () => {
  beforeEach(() => {
    vi.resetModules(); kept.clear(); server = []; calls.length = 0;
    const localStorage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value), removeItem: (key: string) => kept.delete(key) };
    vi.stubGlobal("localStorage", localStorage); vi.stubGlobal("window", { localStorage });
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET"; const body = init.body ? JSON.parse(init.body as string) as { deck: DeckDefinition; commandId: string } : null; calls.push({ method, commandId: body?.commandId });
      if (method === "DELETE") { server = server.filter((entry) => !url.endsWith(entry.id)); return Response.json({ ok: true }); }
      if (!body) return Response.json({ decks: server });
      const stored = { ...body.deck, id: body.deck.id.startsWith("deck_") && server.some((entry) => entry.id === body.deck.id) ? body.deck.id : `deck_${body.commandId}` };
      server = [stored, ...server.filter((entry) => entry.id !== stored.id)]; return Response.json({ deck: stored });
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps decks in the browser with no account and no requests", async () => {
    const { removeDeck, saveDeck, savedDecks } = await import("./savedDecks");
    await saveDeck(deck("local-1")); await saveDeck(deck("local-2"));
    const undo = removeDeck(savedDecks()[1]!);
    expect(savedDecks().map(({ id }) => id)).toEqual(["local-2"]);
    undo();
    expect(savedDecks().map(({ id }) => id)).toEqual(["local-2", "local-1"]); expect(calls).toEqual([]);
  });
  it("moves this browser's decks into the account once, beside the ones already there", async () => {
    const { saveDeck, savedDecks, syncSavedDecks } = await import("./savedDecks");
    await saveDeck(deck("local-1")); server = [deck("deck_old")]; signIn();
    await syncSavedDecks(); await syncSavedDecks();
    expect(savedDecks().map(({ id }) => id)).toEqual(["deck_local-1:local-1", "deck_old"]); expect(server).toHaveLength(2);
    expect(kept.get("draft-royale:saved-decks-v1")).toBe("[]");
  });
  it("keeps a deck when the account cannot be reached", async () => {
    signIn(); vi.stubGlobal("fetch", async () => { throw new TypeError("offline"); });
    const { saveDeck, savedDecks, syncSavedDecks } = await import("./savedDecks");
    await saveDeck(deck("local-1")); await syncSavedDecks();
    expect(savedDecks().map(({ id }) => id)).toEqual(["local-1"]);
  });
  it("deletes from the account and can put the deck back", async () => {
    signIn(); server = [deck("deck_a")];
    const { removeDeck, savedDecks, syncSavedDecks } = await import("./savedDecks");
    await syncSavedDecks(); const undo = removeDeck(savedDecks()[0]!);
    await vi.waitFor(() => expect(server).toEqual([])); undo();
    await vi.waitFor(() => { expect(server).toHaveLength(1); expect(savedDecks()[0]?.id).toBe(server[0]!.id); });
  });
});
