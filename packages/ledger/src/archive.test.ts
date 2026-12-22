import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Archive, numberTag, tagNumber, writeArchive } from "./archive.js";

const HOG = ["26000010e", "26000038h", "27000000e", "26000021", "26000014", "26000030", "28000000", "28000011"];
const GOLEM = ["26000009", "26000048", "26000035", "26000015", "26000039", "28000012", "28000007", "28000015"];
const at = (day: number, second = 0) => Date.UTC(2026, 5, day, 12, 0, second);
let folder: string; let file: string; let quiet: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
  folder = mkdtempSync(path.join(tmpdir(), "archive-")); file = path.join(folder, "archive.sqlite");
  writeArchive(file, [
    { t: at(3), mode: "Ladder", winner: "#PPP2", loser: "#CCC8", winnerCards: HOG, loserCards: GOLEM },
    { t: at(9), mode: "Ranked1v1_NewArena", winner: "#CCC8", loser: "#PPP2", winnerCards: GOLEM, loserCards: HOG, level: 15.5 },
    { t: at(5), mode: "Ladder", winner: "#PPP2", loser: "#0000000000", winnerCards: HOG, loserCards: GOLEM },
  ]);
});
afterEach(() => { quiet.mockRestore(); rmSync(folder, { recursive: true, force: true }); });

describe("battle archive", () => {
  it("turns every tag into its own number and back", () => {
    const tags = ["#000", "#0000", "#200", "#PPP2", "#0289PYLQGR", "#VVVVVVVVVV", "#JCUV"];
    expect(tags.map((tag) => numberTag(tagNumber(tag)!))).toEqual(tags);
    expect(new Set(tags.map(tagNumber)).size).toBe(tags.length);
    expect(tagNumber("#VVVVVVVVVV")).toBeLessThan(2 ** 40);
    expect(tagNumber("#VVVVVVVVVVV")).toBeNull();
    expect(tagNumber("nonsense!")).toBeNull();
  });
  it("gives a whole history newest first, from the player's own side", () => {
    const archive = new Archive(file);
    const list = archive.history("ppp2");
    expect(list.map(({ t, mode, won, opponent, level }) => ({ t, mode, won, opponent, level }))).toEqual([
      { t: at(9), mode: "Ranked1v1_NewArena", won: false, opponent: "#CCC8", level: 15.5 },
      { t: at(5), mode: "Ladder", won: true, opponent: "#0000000000", level: 14 },
      { t: at(3), mode: "Ladder", won: true, opponent: "#CCC8", level: 14 },
    ]);
    expect(list[0]).toMatchObject({ cards: HOG, opposing: GOLEM });
    expect(archive.history("#2222")).toEqual([]);
    archive.close();
    expect(archive.history("#PPP2")).toEqual([]);
  });
  it("finds the same battles from both sides of a rivalry", () => {
    const archive = new Archive(file);
    expect(archive.versus("#PPP2", "#CCC8").map(({ t, won }) => [t, won])).toEqual([[at(9), false], [at(3), true]]);
    expect(archive.versus("#CCC8", "#PPP2").map(({ t, won }) => [t, won])).toEqual([[at(9), true], [at(3), false]]);
    expect(archive.versus("#CCC8", "#0000000000")).toEqual([]);
    archive.close();
  });
  it("carries on without the file, complains once, and finds it when the disk is back", () => {
    let now = 0; const away = path.join(folder, "away.sqlite"); renameSync(file, away);
    const archive = new Archive(file, () => now);
    expect(archive.history("#PPP2")).toEqual([]); expect(archive.history("#PPP2")).toEqual([]);
    expect(quiet).toHaveBeenCalledTimes(1);
    renameSync(away, file);
    expect(archive.available).toBe(false);
    now = 31_000;
    expect(archive.history("#PPP2")).toHaveLength(3);
    archive.close();
    expect(new Archive(null).history("#PPP2")).toEqual([]);
  });
  it("refuses a file that is not an archive", () => {
    writeFileSync(file, "not a database at all, just some text that is long enough to be read as a header");
    expect(new Archive(file).history("#PPP2")).toEqual([]);
    expect(quiet).toHaveBeenCalledTimes(1);
  });
});
