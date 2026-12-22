import { describe, expect, it } from "vitest";
import { DEFAULT_ARENA_SETTINGS, type ArenaCell, type ArenaEntry, type ArenaForm, type ArenaParticipant, type ArenaView } from "@draft-royale/shared";
import { slotDeck } from "./DeckTray";
import { predict } from "./predict";
import { encodeQr } from "./qr";
import { share } from "./share";
import { sanitizeSavedSettings } from "../savedSetups";
import { battleTitle, boardOf, BOARDS, modeTitle, openBattles, presetOf, presetsFor, rulesSummary, settingsPatch, twistLine, twistOf, TWISTS, twistsFor, withBattle, withBoard, withMode, withPreset, withTwist } from "./rules";

const entry = (cardKey: string, form: ArenaForm = "base"): ArenaEntry => ({ cardKey, form, pickedBy: "a" });

describe("deck slots", () => {
  it("puts forms in their own slots and a second one in Wild", () => {
    const keys = slotDeck([entry("a"), entry("b", "hero"), entry("c", "evolution"), entry("d", "evolution")], new Map()).map((slot) => slot?.cardKey ?? null);
    expect(keys).toEqual(["c", "b", "d", "a", null, null, null, null]);
  });
  it("lets plain cards use special slots only once the rest are full", () => {
    const six = Array.from({ length: 6 }, (_, index) => entry(`p${index}`));
    expect(slotDeck(six, new Map()).map((slot) => slot?.cardKey ?? null)).toEqual([null, null, "p5", "p0", "p1", "p2", "p3", "p4"]);
    expect(slotDeck([...six, entry("e", "evolution"), entry("f", "evolution")], new Map()).map((slot) => slot?.cardKey)).toEqual(["e", "p5", "f", "p0", "p1", "p2", "p3", "p4"]);
  });
});

describe("rules", () => {
  it("gives Blind Mega one clock for the whole draft and no Mirror", () => {
    const blind = withTwist(withPreset(DEFAULT_ARENA_SETTINGS, "mirror"), "blind");
    expect(blind).toMatchObject({ mode: "mega", blind: true, mirrorMode: false, timerMode: "whole_draft", pickSeconds: 120 });
    expect(modeTitle(blind)).toBe("Blind Mega Draft"); expect(rulesSummary(blind)).toBe("Standard · 120s draft · 36 cards"); expect(presetsFor(blind).map(({ key }) => key)).toEqual(["standard", "base"]);
    for (const key of ["standard", "base"] as const) expect(presetOf(withPreset(blind, key))).toBe(key);
    expect(withTwist({ ...blind, rarities: ["epic"] }, "none")).toMatchObject({ blind: false, timerMode: "per_pick", pickSeconds: 15, rarities: ["epic"] });
    // The server keeps a missing field as it was, so leaving a twist or Quad has to say so.
    expect(settingsPatch(DEFAULT_ARENA_SETTINGS)).toMatchObject({ blind: false, twist: null, offerSize: null });
    expect(sanitizeSavedSettings(blind)).toMatchObject({ blind: true, pickSeconds: 120 }); expect(sanitizeSavedSettings({ ...blind, blind: "yes" })).toBeNull();
  });
  it("names presets, keeps them across boards and spots custom rules", () => {
    for (const { key: board } of BOARDS) for (const key of ["standard", "base", "mirror"] as const) {
      const settings = withPreset(withBoard(DEFAULT_ARENA_SETTINGS, board), key); expect(presetOf(settings)).toBe(key); expect(presetOf(withBoard(settings, "triple"))).toBe(key);
    }
    expect(presetOf({ ...DEFAULT_ARENA_SETTINGS, rarities: ["epic"] })).toBeNull();
    expect(rulesSummary(DEFAULT_ARENA_SETTINGS)).toBe("Standard · 15s per pick · 36 cards");
  });
  it("keeps every board and twist through settings and saved setups, and drops a twist the board cannot take", () => {
    for (const { key: board, title } of BOARDS) for (const { key: twist, title: rule } of TWISTS) {
      const settings = withTwist(withBoard(DEFAULT_ARENA_SETTINGS, board), twist); const taken = twistsFor(board).includes(twist) ? twist : "none";
      expect([boardOf(settings), twistOf(settings)]).toEqual([board, taken]); expect(modeTitle(settings)).toBe(`${taken === "none" ? "" : `${rule} `}${title} Draft`); expect(twistLine(settings)).toBeTruthy(); expect(presetOf(settings)).toBe("standard");
      const saved = sanitizeSavedSettings(settings)!; expect([boardOf(saved), twistOf(saved)]).toEqual([board, taken]);
    }
    expect(twistOf(withBoard(withMode(DEFAULT_ARENA_SETTINGS, "ban"), "classic"))).toBe("none"); expect(sanitizeSavedSettings({ ...DEFAULT_ARENA_SETTINGS, twist: "toString" })).toBeNull();
  });
  it("reads setups from when Quad was a twist, and keeps a chosen clock when only the twist changes", () => {
    const old = { ...DEFAULT_ARENA_SETTINGS, mode: "triple" as const, twist: "quad" };
    expect(boardOf(old)).toBe("quad"); expect(modeTitle(old)).toBe("Quad Draft"); expect(sanitizeSavedSettings(old)).toMatchObject({ mode: "triple", offerSize: 4 });
    expect(withTwist({ ...DEFAULT_ARENA_SETTINGS, pickSeconds: 30 }, "ban").pickSeconds).toBe(30);
  });
  it("offers only friendly modes that take one player's own deck, 1v1 first", () => {
    const mode = (label: string, ownDeck: boolean, duo = false) => ({ label, ownDeck, duo, games: 9 });
    expect(openBattles([])).toEqual(["Friendly 1v1"]); expect(openBattles(undefined)).toEqual(["Friendly 1v1"]);
    expect(openBattles([mode("Triple Elixir", true), mode("1v1", true), mode("Touchdown Draft", false), mode("2v2", true, true)])).toEqual(["Friendly 1v1", "Triple Elixir"]);
    expect(battleTitle({ battleMode: "Friendly 1v1" })).toBe("Friendly battle · 1v1"); expect(battleTitle({ battleMode: "Triple Elixir" })).toBe("Friendly battle · Triple Elixir");
    const chaos = withBattle(DEFAULT_ARENA_SETTINGS, "Chaos Infinite Elixir"); expect(chaos.specialForms).toBe(false); expect(withBattle(chaos, "Friendly 1v1").specialForms).toBe(true);
  });
});

describe("moves shown before the server answers", () => {
  const cell = (cardKey: string, more: Partial<ArenaCell> = {}): ArenaCell => ({ cardKey, position: 0, selectedBy: null, legalForms: ["base"], ...more });
  const player = (seat: "a" | "b", more: Partial<ArenaParticipant> = {}): ArenaParticipant => ({ seat, name: seat, ready: true, loaded: true, connected: true, bot: false, deck: [], deckCount: 0, collectionSource: "unrestricted", ...more });
  const room = (settings: Partial<ArenaView["settings"]>, more: Partial<ArenaView> = {}): ArenaView => ({ id: "r", inviteCode: "X", revision: 5, catalogVersion: "1", phase: "drafting", viewer: "a", settings: { ...DEFAULT_ARENA_SETTINGS, ...settings }, participants: [player("a"), player("b")], board: [cell("knight"), cell("archers")], activeSeat: "a", pickNumber: 1, totalPicks: 16, startedAt: 0, interactiveAt: 0, deadlineAt: 9, serverNow: 1, events: [], nextSeats: ["a", "b", "b"], ...more });
  const pick = { id: 1, kind: "pick", cardKey: "knight", form: "base", pickNumber: 1 } as const; const ban = { id: 2, kind: "ban", cardKey: "knight" } as const; const deckOf = (view: ArenaView, seat: string) => view.participants.find((item) => item.seat === seat)!.deck.map((item) => item.cardKey);

  it("takes the card, passes the turn and leaves every other card as it was", () => {
    const before = room({}); const after = predict(before, pick);
    expect(after.board[0]).toMatchObject({ selectedBy: "a", selectedForm: "base" }); expect(after.board[1]).toBe(before.board[1]); expect(after.participants[1]).toBe(before.participants[1]);
    expect(deckOf(after, "a")).toEqual(["knight"]); expect(after).toMatchObject({ activeSeat: "b", pickNumber: 2, nextSeats: ["b", "b"] });
    // Once the server has counted the pick, doing it again changes nothing.
    expect(predict(after, pick)).toBe(after); const late = room({}, { pickNumber: 2, activeSeat: "b" }); expect(predict(late, pick)).toBe(late);
  });
  it("gives a Sabotage pick to the rival, keeps a blind player picking and moves a stolen card", () => {
    expect(deckOf(predict(room({ twist: "sabotage" }), pick), "b")).toEqual(["knight"]);
    expect(predict(room({ blind: true }, { nextSeats: undefined }), pick).activeSeat).toBe("a");
    const steal = predict(room({ twist: "steal" }, { board: [cell("knight", { selectedBy: "b", selectedForm: "base" })], participants: [player("a", { canSteal: true }), player("b", { deck: [entry("knight")], deckCount: 1 })] }), pick);
    expect(deckOf(steal, "a")).toEqual(["knight"]); expect(deckOf(steal, "b")).toEqual([]); expect(steal.participants[0]).toMatchObject({ canSteal: false, deck: [{ stolen: true }] });
  });
  it("bans without using the turn, and a card banned meanwhile is not picked", () => {
    const start = room({ twist: "ban" }, { board: [cell("knight", { bannable: true }), cell("archers")], participants: [player("a", { bansLeft: 3 }), player("b", { bansLeft: 3 })] }); const after = predict(start, ban);
    expect(after.board[0]).toEqual({ ...cell("knight"), bannedBy: "a", legalForms: [] }); expect(after.participants.map((item) => item.bansLeft)).toEqual([2, 3]); expect(after).toMatchObject({ activeSeat: "a", pickNumber: 1 });
    expect(predict(after, ban)).toBe(after); expect(predict(after, pick)).toBe(after); expect(predict(room({}), ban).board[0]!.bannedBy).toBeUndefined();
  });
  it("keeps the parts of a snapshot that did not change", () => {
    const one = room({}); const two = JSON.parse(JSON.stringify(one)) as ArenaView; expect(share(one, two)).toBe(one);
    two.board[1]!.selectedBy = "b"; const next = share(one, two); expect(next.board[0]).toBe(one.board[0]); expect(next.participants).toBe(one.participants); expect(next.board[1]).toEqual(two.board[1]);
    expect("bannable" in share({ bannable: true, position: 1 }, { position: 1 } as object)).toBe(false);
  });
});

it("encodes invite links as square codes with finder patterns", () => {
  const grid = encodeQr("https://draft-royale.com/draft#join=AB12CD34")!;
  expect(grid).toHaveLength(29); expect(grid.every((row) => row.length === 29)).toBe(true);
  expect(grid[0]!.slice(0, 8)).toEqual([true, true, true, true, true, true, true, false]);
  expect(encodeQr("x".repeat(200))).toBeNull();
});
