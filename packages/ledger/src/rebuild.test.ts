import { describe, expect, it } from "vitest";
import { battleScore, Ledger, modeBucket, PILOT_DAYS, rebuildDay, rebuildPilots, stepBucket, type ApiBattle } from "./index.js";

const DAY = 86_400_000; const now = Date.UTC(2026, 11, 22, 18);
const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "");
const cards = (start: number) => Array.from({ length: 8 }, (_, index) => ({ id: 26000000 + start + index, level: 14, maxLevel: 14 }));
const TAGS = "0289PYLQGRJCUV"; const tag = (value: number) => `#8${TAGS[value % 14]}${TAGS[Math.floor(value / 14) % 14]}P`;
const MODES: Partial<ApiBattle>[] = [
  { type: "pathOfLegend", leagueNumber: 7, gameMode: { id: 1, name: "Ranked1v1_NewArena" } }, { type: "PvP", gameMode: { id: 2, name: "Ladder" } }, { type: "trail", eventTag: "#8", gameMode: { id: 3, name: "Showdown_Friendly" } },
  { type: "boatBattle", gameMode: { id: 4, name: "ClanWar_BoatBattle" } }, { type: "riverRacePvP", gameMode: { id: 5, name: "CW_Battle_1v1" } }, { type: "friendly", gameMode: { id: 6, name: "Friendly" } },
  { type: "unknown", gameMode: { id: 7, name: "RR_Rage_Friendly" } },
  { type: "pathOfLegend", leagueNumber: 3, gameMode: { id: 1, name: "Ranked1v1_NewArena" } },
];
const games = (count: number, from = 0): ApiBattle[] => Array.from({ length: count }, (_, at) => ({
  battleTime: stamp(now - (from + at) * 3_600_000), deckSelection: "collection", leagueNumber: 1, ...MODES[at % MODES.length],
  team: [{ tag: tag(at % 9), crowns: at % 3, startingTrophies: 2000 + at * 30, cards: cards(at % 4) }], opponent: [{ tag: tag(20 + at % 11), crowns: 1, startingTrophies: 9000, cards: cards(10 + at % 3) }],
}));
const tables = (ledger: Ledger) => ["deck_day", "deck_pilot", "matchup_day"].map((table) => ledger.all(`SELECT * FROM ${table} ORDER BY 1,2,3,4`));

describe("who played what", () => {
  it("is the same whether counted battle by battle or again from the record", () => {
    const ledger = new Ledger(":memory:"); ledger.ingest(games(200));
    const before = tables(ledger);
    expect(before[1]!.length).toBeGreaterThan(50);
    expect(ledger.all("SELECT DISTINCT bucket FROM deck_pilot ORDER BY 1")).toMatchObject(["ladder", "ladder:2", "ladder:3", "ladder:4", "ladder:5", "ladder:6", "ladder:7", "ladder:9", "mode:3", "ranked", "ranked:3", "ranked:7", "ranked:8", "war"].map((bucket) => ({ bucket })));
    for (let twice = 0; twice < 2; twice += 1) { Array.from(rebuildPilots(ledger, now)); expect(tables(ledger)).toEqual(before); }
  });
  it("fills an old ledger that never kept players, then carries on from there", () => {
    const ledger = new Ledger(":memory:"); ledger.ingest(games(100)); const whole = tables(ledger);
    ledger.db.exec("DELETE FROM deck_pilot");
    rebuildDay(ledger, Math.floor(now / DAY)); ledger.ingest(games(100)); Array.from(rebuildPilots(ledger, now));
    expect(tables(ledger)).toEqual(whole);
  });
  it("forgets players' decks after a month, a slice at a time", () => {
    const ledger = new Ledger(":memory:"); ledger.ingest(games(20));
    ledger.ingest(games(5).map((battle, at) => ({ ...battle, battleTime: stamp(now + (PILOT_DAYS + 3) * DAY + at * 1000) })));
    expect(ledger.get<{ day: number }>("SELECT min(day) day FROM deck_pilot")!.day).toBe(Math.floor(now / DAY) + PILOT_DAYS + 3);
    expect(ledger.get<{ n: number }>("SELECT count(*) n FROM battle")!.n).toBe(25);
  });
  it("knows the league only in Ranked, where the game means it, and splits off the best of the last one", () => {
    expect(stepBucket("ranked", { league: 1 })).toBe("ranked:1"); expect(stepBucket("ranked", {})).toBeNull();
    expect(stepBucket("ranked", { league: 7, trophies: 2399 })).toBe("ranked:7"); expect(stepBucket("ranked", { league: 7, trophies: 2400 })).toBe("ranked:8"); expect(stepBucket("ranked", { league: 6, trophies: 2500 })).toBe("ranked:6");
    expect(stepBucket("ladder", { league: 1, trophies: 12_950 })).toBe("ladder:12"); expect(stepBucket("ladder", { trophies: 25_000 })).toBe("ladder:20"); expect(stepBucket("ladder", { trophies: 0 })).toBeNull();
    expect(stepBucket("war", { league: 1, trophies: 5000 })).toBeNull(); expect(stepBucket(null, { league: 7 })).toBeNull();
  });
  it("keeps attacks on a boat out of Clan War decks", () => { expect(modeBucket({ type: "boatBattle", gameMode: { id: 4, name: "x" } })).toBeNull(); });
  it("scores a duel by rounds won", () => {
    const side = (...crowns: number[]) => [{ tag: "#PPP2", crowns: crowns.reduce((sum, value) => sum + value, 0), rounds: crowns.map((value) => ({ crowns: value })) }];
    expect(battleScore({ team: side(0, 3, 0), opponent: side(1, 1, 1) })).toEqual([1, 2]);
    expect(battleScore({ team: [{ tag: "#PPP2", crowns: 3 }], opponent: [{ tag: "#CCC8", crowns: 1 }] })).toEqual([3, 1]);
  });
});
