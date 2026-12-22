import { afterEach, describe, expect, it, vi } from "vitest";
import { getJson, knownDeck, peek, seedAnswers, newer, SiteApiError } from "./api";

const reply = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body }) as Response;
afterEach(() => vi.unstubAllGlobals());

describe("answers from what is on record", () => {
  it("asks for the newer one once, however many parts of the page want it, and remembers it", async () => {
    const fetcher = vi.fn(async (url: string) => reply(url.includes("wait=1") ? { games: 2 } : { games: 1, stale: true })); vi.stubGlobal("fetch", fetcher);
    expect(await getJson("/api/players/PPP2/decks?shelf=all")).toEqual({ games: 1, stale: true });
    expect(await Promise.all([newer("/api/players/PPP2/decks?shelf=all"), newer("/api/players/PPP2/decks?shelf=all")])).toEqual([{ games: 2 }, { games: 2 }]);
    expect(await getJson("/api/players/PPP2/decks?shelf=all")).toEqual({ games: 2 });
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(["/api/players/PPP2/decks?shelf=all", "/api/players/PPP2/decks?shelf=all&wait=1"]);
  });
  it("passes on why a lookup failed and tries again next time", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(reply({ error: "Busy" }, 503)).mockResolvedValueOnce(reply({ games: 1 })));
    await expect(getJson("/api/players/CCC8")).rejects.toEqual(new SiteApiError("Busy", 503)); expect(await getJson("/api/players/CCC8")).toEqual({ games: 1 });
  });
  it("has the last answer at hand while a newer one is on its way, and keeps an unchanged one as it was", async () => {
    vi.useFakeTimers();
    try {
      seedAnswers({ "/api/site/home": { players: 1 } }, Date.now() - 120_000); const first = peek("/api/site/home"); expect(first).toEqual({ players: 1 });
      let answer: (value: unknown) => void = () => undefined; vi.stubGlobal("fetch", vi.fn(() => new Promise((resolve) => { answer = (value) => resolve({ ok: true, status: 200, json: async () => value }); })));
      const coming = getJson("/api/site/home"); expect(peek("/api/site/home")).toBe(first); answer({ players: 1 }); expect(await coming).toBe(first);
      vi.setSystemTime(Date.now() + 120_000); const next = getJson("/api/site/home"); answer({ players: 2 }); await next; expect(peek("/api/site/home")).toEqual({ players: 2 });
      vi.setSystemTime(Date.now() + 120_000); vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); })); await expect(getJson("/api/site/home")).rejects.toMatchObject({ status: 0 }); expect(peek("/api/site/home")).toEqual({ players: 2 });
    } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
  });
  it("finds a deck in the lists that are already here", () => {
    const deck = { key: "a-b", name: "Hog", cards: [] }; seedAnswers({ "/api/site/decks/ranked": { shelf: {}, decks: [deck] } }, Date.now());
    expect(knownDeck("a-b")).toBe(deck); expect(knownDeck("nope")).toBeNull();
  });
});
