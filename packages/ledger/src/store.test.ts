import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ARCHETYPES, Ledger, archetypeIndex, battleTimeMs, gameLevel, modeBucket, normalizeTag, plainName, type ApiBattle } from "./index.js";

const cards = (start: number, forms: number[] = []) => Array.from({ length: 8 }, (_, index) => ({ id: start + index, level: 10, maxLevel: 14, evolutionLevel: forms[index] }));
const battle = (over: Partial<ApiBattle> = {}): ApiBattle => ({
  type: "pathOfLegend", battleTime: "20261222T024248.512Z", deckSelection: "collection", gameMode: { id: 72000450, name: "Ranked1v1_NewArena" },
  team: [{ tag: "#PPP2", name: "Left", crowns: 3, cards: cards(26000000, [1, 2]) }], opponent: [{ tag: "#CCC8", name: "Right", crowns: 1, cards: cards(26000021) }], ...over,
});
const flip = (value: ApiBattle): ApiBattle => ({ ...value, team: value.opponent, opponent: value.team });

describe("ledger", () => {
  it("stores one battle once when both players are polled", () => {
    const ledger = new Ledger(":memory:");
    expect(ledger.ingest([battle()]).added).toBe(1);
    expect(ledger.ingest([flip(battle())]).added).toBe(0);
    expect(ledger.get("SELECT count(*) n FROM seat")).toMatchObject({ n: 2 });
    expect(ledger.all("SELECT n,w FROM deck_day ORDER BY w")).toMatchObject([{ n: 1, w: 0 }, { n: 1, w: 1 }]);
    expect(ledger.all<{ cards: string }>("SELECT cards FROM deck ORDER BY id")[0]!.cards.split("-").slice(0, 3)).toEqual(["26000000e", "26000001h", "26000002"]);
  });
  it("remembers battles the game dealt without counting them as popular decks", () => {
    const ledger = new Ledger(":memory:");
    ledger.ingest([battle({ type: "friendly", deckSelection: "predefined", gameMode: { id: 1, name: "MirrorDeck_Friendly" } })]);
    expect(ledger.get("SELECT count(*) n FROM battle")).toMatchObject({ n: 1 });
    expect(ledger.get("SELECT count(*) n FROM deck_day")).toMatchObject({ n: 0 });
  });
  it("sorts modes into buckets", () => {
    expect(modeBucket(battle())).toBe("ranked");
    expect(modeBucket(battle({ type: "trail", gameMode: { id: 72000006, name: "Ladder" } }))).toBe("ladder");
    expect(modeBucket(battle({ type: "trail", gameMode: { id: 72000014, name: "TeamVsTeam" } }))).toBe("2v2");
    expect(modeBucket(battle({ type: "trail", deckSelection: "eventDeck", gameMode: { id: 72000538, name: "Crazy_Arena_Legendary" } }))).toBe("mode:72000538");
    expect(modeBucket(battle({ type: "trail", eventTag: "#8", gameMode: { id: 72000065, name: "Showdown_Friendly" } }))).toBe("mode:72000065");
    expect(modeBucket(battle({ type: "unknown", gameMode: { id: 72000520, name: "RR_AllEvoBattle_Friendly" } }))).toBeNull();
    expect(modeBucket(battle({ type: "clanMate" }))).toBeNull();
  });
  it("puts every rarity on the 16-level scale", () => {
    expect(gameLevel({ level: 8, maxLevel: 8 })).toBe(16);
    expect(gameLevel({ level: 7, maxLevel: 14 })).toBe(9);
  });
  it("accepts tags the way people type them", () => {
    expect(normalizeTag(" #2pp0lqoy ")).toBe("#2PP0LQ0Y");
    expect(normalizeTag("hello!")).toBeNull();
    expect(battleTimeMs("20261222T024248.512Z")).toBe(Date.UTC(2026, 11, 22, 2, 42, 48, 512));
  });
  it("names modes from the live event list", () => {
    const ledger = new Ledger(":memory:");
    ledger.ingest([battle({ type: "trail", eventTag: "#80PQ", gameMode: { id: 72000538, name: "Crazy_Arena_Legendary" } })]);
    ledger.setEvents([{ eventTag: "#80PQ", title: "Legends" }]);
    expect(ledger.get("SELECT title,mode,live FROM event")).toMatchObject({ title: "Legends", mode: 72000538, live: 1 });
  });
  it("polls visitors before the ladder and drops deleted players", () => {
    const ledger = new Ledger(":memory:");
    ledger.see("#PPP2", { tier: 1 }); ledger.see("#CCC8", { tier: 0 }); ledger.see("#PPP9", { tier: 3 });
    expect(ledger.due(5).map((row) => row.tag)).toEqual(["#CCC8", "#PPP2"]);
    ledger.failed("#CCC8", true);
    expect(ledger.due(5).map((row) => row.tag)).toEqual(["#PPP2"]);
    expect(ledger.unseen(5).map((row) => row.tag)).toEqual(["#PPP9"]);
  });
  it("keeps ranked ratings out of trophies and learns clan names", () => {
    const ledger = new Ledger(":memory:");
    const seat = (trophies: number) => [{ tag: "#PPP2", name: "Left", crowns: 1, startingTrophies: trophies, clan: { tag: "#CCC8", name: "Clan" }, cards: cards(26000000) }];
    ledger.ingest([battle({ team: seat(2400) })]);
    expect(ledger.player("#PPP2")!.trophies).toBeNull();
    ledger.ingest([battle({ type: "PvP", battleTime: "20261222T034248.512Z", gameMode: { id: 72000006, name: "Ladder" }, team: seat(7300) })]);
    expect(ledger.player("#PPP2")!.trophies).toBe(7300);
    expect(ledger.get("SELECT name FROM clan_name WHERE tag='#CCC8'")).toMatchObject({ name: "Clan" });
  });
  it("knows newer win conditions without renumbering the old ones", () => {
    expect(ARCHETYPES[archetypeIndex([26000107, 26000000])]).toBe("Minion Giant");
    expect(ARCHETYPES[archetypeIndex([26000107, 26000021])]).toBe("Hog Rider");
    expect(ARCHETYPES[archetypeIndex([26000000])]).toBe("Other");
    expect(ARCHETYPES.indexOf("Other")).toBe(26);
  });
  it("takes the game's colour codes out of names, old ones too", () => {
    expect(["<c9>NeedMore", "<c2>Red</c> <c5>Blue", "a<b", "I <3 clash", "<cool>", "Long name <c", "<cff0000>Hex"].map(plainName)).toEqual(["NeedMore", "Red Blue", "a<b", "I <3 clash", "<cool>", "Long name", "Hex"]);
    const file = path.join(mkdtempSync(path.join(tmpdir(), "ledger-names-")), "ledger.sqlite");
    let ledger = new Ledger(file);
    ledger.see("#PPP2", { name: "<c3>New</c>" }); ledger.nameClan("#CCC8", "<c1>Clan"); ledger.see("#PPP8", { name: "Kept" }); ledger.see("#PPP8", { name: "<c1>" });
    ledger.run("INSERT INTO player(tag,name) VALUES('#PPP9','<c9>Old')"); ledger.run("DELETE FROM meta WHERE key='plain-names'"); ledger.close();
    ledger = new Ledger(file);
    expect(["#PPP2", "#PPP8", "#PPP9"].map((tag) => ledger.player(tag)!.name)).toEqual(["New", "Kept", "Old"]);
    expect(ledger.get("SELECT name FROM clan_name")).toMatchObject({ name: "Clan" });
    ledger.close(); rmSync(path.dirname(file), { recursive: true });
  });
});
