import { describe, expect, it } from "vitest";
import { Ledger, openFriendlyModes, type ApiBattle } from "./index.js";

const now = Date.UTC(2026, 11, 22, 18);
const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "");
const cards = Array.from({ length: 8 }, (_, index) => ({ id: 26000000 + index, level: 14, maxLevel: 14 }));
const games = (count: number, hoursAgo: number, mode: { id: number; name: string }, deckSelection: string): ApiBattle[] => Array.from({ length: count }, (_, index) => ({
  type: "friendly", battleTime: stamp(now - hoursAgo * 3_600_000 - index * 600_000), deckSelection, gameMode: mode,
  team: [{ tag: "#PPP2", crowns: 1, cards }], opponent: [{ tag: "#CCC8", crowns: 0, cards }],
}));

describe("open friendly modes", () => {
  it("separates own-deck modes from ones the game drafts, and drops an event that ended", () => {
    const ledger = new Ledger(":memory:");
    ledger.ingest([
      ...games(30, 1, { id: 72000007, name: "Friendly" }, "collection"),
      ...games(8, 5.05, { id: 72000050, name: "Touchdown_Draft" }, "draft"),
      ...games(60, 33, { id: 72000505, name: "Chaos_1v1_Draft" }, "draft"),
      ...games(2, 1.02, { id: 72000054, name: "Friendly_FixedDeckOrder" }, "collection"),
    ]);
    expect(openFriendlyModes(ledger, now).map(({ label, ownDeck }) => [label, ownDeck])).toEqual([["1v1", true], ["Touchdown Draft", false]]);
  });
  it("keeps a rarely played permanent mode listed between games", () => {
    const ledger = new Ledger(":memory:");
    for (const hours of [40, 70, 100, 130, 160]) ledger.ingest(games(1, hours, { id: 72000091, name: "Heist_Friendly" }, "collection"));
    expect(openFriendlyModes(ledger, now).map(({ label }) => label)).toEqual(["Heist"]);
  });
});
