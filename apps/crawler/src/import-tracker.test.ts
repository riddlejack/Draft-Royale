import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { Ledger } from "@draft-royale/ledger";
import { importTracker } from "./import-tracker.js";

const folder = mkdtempSync(path.join(tmpdir(), "import-tracker-"));
afterEach(() => rmSync(folder, { recursive: true, force: true }));
const cards = (start: number) => Array.from({ length: 8 }, (_, index) => ({ id: start + index, level: 14, maxLevel: 14 }));

describe("importing the tracker's battles", () => {
  it("copies each battle once, however often it runs", async () => {
    const arena = path.join(folder, "arena.sqlite"); const ledger = path.join(folder, "ledger.sqlite");
    const db = new DatabaseSync(arena);
    db.exec("CREATE TABLE tracker_battle_raw (battle_id TEXT PRIMARY KEY, observer_tag TEXT NOT NULL, stored_at INTEGER NOT NULL, raw_json TEXT NOT NULL)");
    const insert = db.prepare("INSERT INTO tracker_battle_raw VALUES(?,?,0,?)");
    for (let index = 0; index < 250; index += 1) {
      const at = `20261101T10${String(Math.floor(index / 60)).padStart(2, "0")}${String(index % 60).padStart(2, "0")}.000Z`;
      insert.run(`b${index}`, "#PPP2", JSON.stringify({ type: "PvP", battleTime: at, gameMode: { id: 72000006, name: "Ladder" }, team: [{ tag: "#PPP2", name: "Left", crowns: 1, cards: cards(26000000) }], opponent: [{ tag: "#CCC8", name: "Right", crowns: 0, cards: cards(26000010) }] }));
    }
    insert.run("broken", "#PPP2", "{");
    db.close();
    expect(await importTracker(arena, ledger)).toEqual({ read: 251, added: 250, skipped: 1 });
    expect(await importTracker(arena, ledger)).toEqual({ read: 251, added: 0, skipped: 1 });
    const store = new Ledger(ledger);
    expect(store.get("SELECT count(*) n FROM seat")).toMatchObject({ n: 500 });
    store.close();
  });
});
