import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const kept = new Map<string, string>();
const answer = (status: number, body: unknown) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));
beforeEach(() => {
  vi.resetModules(); kept.clear();
  vi.stubGlobal("localStorage", { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) });
  vi.stubGlobal("window", { addEventListener: () => undefined, location: { pathname: "/", search: "", hash: "", origin: "http://test" } });
});
afterEach(() => vi.unstubAllGlobals());

describe("this browser's player", () => {
  it("is not set by looking someone up", async () => {
    answer(200, { player: { tag: "#2PP", name: "Pro" } });
    const { findPlayer } = await import("./mine"); const { readMe } = await import("./me");
    await expect(findPlayer({ tag: "#2PP" })).resolves.toEqual({ tag: "#2PP", name: "Pro" });
    expect(readMe()).toBeNull(); expect(kept.get("draft-royale:recent-players")).toContain("Pro");
  });
  it("is set by the boxes that ask for it, and survives a wrong tag", async () => {
    answer(200, { player: { tag: "#2PP", name: "Me" } });
    const { claimPlayer } = await import("./mine"); const { readMe } = await import("./me");
    await claimPlayer({ tag: "#2PP" }); expect(readMe()).toEqual({ tag: "#2PP", name: "Me" });
    answer(404, { error: "Player not found." });
    await expect(claimPlayer({ tag: "#8PP" })).rejects.toThrow("Player not found.");
    expect(readMe()).toEqual({ tag: "#2PP", name: "Me" });
  });
});
