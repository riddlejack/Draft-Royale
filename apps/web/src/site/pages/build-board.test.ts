import { afterEach, describe, expect, it, vi } from "vitest";
import { dropFinishedBoard, keepBoard, parseBoard, readBoard } from "./build-board";

const card = (id: number) => ({ id, form: "base" as const });
const board = (cards: number) => Array.from({ length: 8 }, (_, index) => index < cards ? card(26000000 + index) : null);
const store = () => { const kept = new Map<string, string>(); vi.stubGlobal("localStorage", { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) }); };
afterEach(() => vi.unstubAllGlobals());

describe("the board in Build", () => {
  it("keeps cards in their places across a reload", () => {
    store(); const kept = board(5); kept[1] = null; keepBoard(kept);
    expect(readBoard()).toEqual(kept);
  });
  it("starts a new deck empty after a finished one but keeps an unfinished one", () => {
    store(); keepBoard(board(5)); dropFinishedBoard(); expect(readBoard()).toEqual(board(5));
    keepBoard(board(8)); dropFinishedBoard(); expect(readBoard()).toBeNull();
  });
  it("ignores anything that is not a board", () => {
    for (const value of [null, {}, [1, 2], board(0), Array(9).fill(card(1))]) expect(parseBoard(value)).toBeNull();
    expect(parseBoard([{ id: "x", form: "base" }, card(1), ...board(0).slice(2)])).toEqual([null, card(1), null, null, null, null, null, null]);
  });
});
