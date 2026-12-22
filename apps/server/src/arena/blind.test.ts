import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AddressInfo } from "node:net";
import { filterArenaCards, DEFAULT_ARENA_SETTINGS, type ArenaCard, type ArenaSettings, type ArenaView } from "@draft-royale/shared";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { createArenaApp, createArenaService, type ArenaService } from "./index.js";
import { poolQuotas, poolRoleOf, type PoolRole } from "./pool.js";

const { cards } = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), "../../data/catalog/arena-catalog.json"), "utf8")) as { cards: ArenaCard[] };
const byKey = new Map(cards.map((card) => [card.key, card]));
const services: ArenaService[] = []; const folders: string[] = [];
afterEach(() => { for (const arena of services.splice(0)) arena.close(); for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true }); });

const service = (over: Partial<Parameters<typeof createArenaService>[0]> = {}) => {
  const arena = createArenaService({ catalog: cards, catalogVersion: "test", databasePath: ":memory:", initialDealMs: 0, presentationDelayMs: 0, ...over });
  services.push(arena); return arena;
};
const folder = () => { const made = fs.mkdtempSync(path.join(os.tmpdir(), "blind-")); folders.push(made); return path.join(made, "arena.sqlite"); };
const blind: Partial<ArenaSettings> = { mode: "mega", blind: true };
let serial = 0; const commandId = () => `c${serial += 1}`;

function pair(arena: ArenaService, settings: Partial<ArenaSettings> = blind, collections: { host?: unknown; guest?: unknown } = {}) {
  const host = arena.createRoom({ name: "Host", settings, ready: true, collection: collections.host });
  const guest = arena.joinRoom({ inviteCode: host.room.inviteCode, name: "Guest", ready: true, collection: collections.guest });
  const id = host.room.id; const a = host.credential.token; const b = guest.credential.token;
  const load = () => { arena.setLoaded(id, a, { commandId: commandId() }); arena.setLoaded(id, b, { commandId: commandId() }); };
  load();
  return { arena, id, a, b, load, code: host.room.inviteCode };
}
type Pair = ReturnType<typeof pair>;
const legal = (view: ArenaView, skip = 0) => { const cell = view.board.filter((candidate) => candidate.legalForms.length)[skip]!; return { cardKey: cell.cardKey, form: cell.legalForms[0]! }; };
const pick = ({ arena, id }: Pair, token: string, choice?: { cardKey: string; form: string }) => { const view = arena.getView(id, token); return arena.pick(id, token, { ...(choice ?? legal(view)), commandId: commandId(), expectedRevision: view.revision }); };
const rivalOf = (view: ArenaView) => view.participants.find((player) => player.seat !== view.viewer)!;
const mineOf = (view: ArenaView) => view.participants.find((player) => player.seat === view.viewer)!;
const sizes: Partial<ArenaSettings>[] = [{ poolSize: 36 }, { poolSize: 24 }, { poolSize: 16 }];

describe("Blind Mega", () => {
  it("deals one board to both, lets both take the same card at once and reveals both decks at the end", () => {
    const game = pair(service()); const { arena, id, a, b } = game;
    const [one, two] = [arena.getView(id, a), arena.getView(id, b)];
    expect(one.settings).toMatchObject({ mode: "mega", blind: true, timerMode: "whole_draft", pickSeconds: 120 });
    expect(one.board.map((cell) => cell.cardKey)).toEqual(two.board.map((cell) => cell.cardKey)); expect(one.board).toHaveLength(36);
    expect([one.activeSeat, two.activeSeat]).toEqual(["a", "b"]); expect(one.megaStarter).toBeUndefined(); expect(one.deadlineAt).toBe(two.deadlineAt);
    const same = legal(one);
    expect(pick(game, a, same).board.find((cell) => cell.cardKey === same.cardKey)).toMatchObject({ selectedBy: "a", legalForms: [] });
    // Nothing on the other board moves, and the card is still there to take.
    expect(arena.getView(id, b).board).toEqual(two.board);
    expect(pick(game, b, same).board.find((cell) => cell.cardKey === same.cardKey)!.selectedBy).toBe("b");
    expect(() => pick(game, a, same)).toThrow(/legal completion/);
    for (let turn = 1; turn < 8; turn += 1) pick(game, a);
    const waiting = arena.getView(id, a);
    expect(waiting).toMatchObject({ phase: "drafting", activeSeat: null, deadlineAt: one.deadlineAt }); expect(waiting.board).toHaveLength(36);
    expect(() => pick(game, a, legal(two, 9))).toThrow(/no active pick/);
    for (let turn = 1; turn < 8; turn += 1) pick(game, b);
    for (const token of [a, b]) {
      const done = arena.getView(id, token);
      expect(done.phase).toBe("complete"); expect(done.export?.url).toContain("clashroyale");
      for (const player of done.participants) { expect(player.deck).toHaveLength(8); expect(new Set(player.deck.map((entry) => entry.cardKey)).size).toBe(8); }
    }
  });

  it("never sends a rival's picks before the end, by polling, stream, command or invite preview", async () => {
    const app = createArenaApp({ catalog: cards, catalogVersion: "test", databasePath: folder(), initialDealMs: 0, presentationDelayMs: 0 });
    const arena = app.locals.arenaService as ArenaService; services.push(arena);
    const game = pair(arena); const { id, a, b, code } = game;
    const server = app.listen(0, "127.0.0.1"); await new Promise((resolve) => server.once("listening", resolve));
    const abort = new AbortController(); let stream = "";
    try {
      const events = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/arena/rooms/${id}/events`, { headers: { Authorization: `Bearer ${b}` }, signal: abort.signal });
      const reading = (async () => { const reader = events.body!.getReader(); for (let part = await reader.read(); !part.done; part = await reader.read()) stream += Buffer.from(part.value).toString(); })().catch(() => undefined);
      const before = arena.getView(id, b);
      const hidden = [legal(before, 3), legal(before, 11)];
      const lifted = legal(before, 20);
      const wire: string[] = [];
      for (const [index, choice] of hidden.entries()) {
        pick(game, a, choice);
        arena.pick(id, a, { ...lifted, hover: true, commandId: commandId() });
        const polled = await request(app).get(`/api/arena/rooms/${id}`).set("Authorization", `Bearer ${b}`).expect(200);
        wire.push(polled.text);
        const view = polled.body as ArenaView;
        expect(rivalOf(view)).toMatchObject({ deck: [], deckCount: index + 1 }); expect(view.events).toEqual([]);
        // The board is byte for byte what it was, so not even a changed legal form gives a pick away.
        expect(view.board).toEqual(before.board);
      }
      wire.push(JSON.stringify(pick(game, b, legal(before, 5))));
      wire.push((await request(app).post("/api/arena/join").send({ inviteCode: code, preview: true, commandId: "p" })).text);
      await request(app).get(`/api/arena/rooms/${id}`).set("Authorization", "Bearer nobody").expect(401);
      await expect.poll(() => stream.split("event: room").length).toBeGreaterThan(4);
      const streamed = stream.split("\n").filter((line) => line.startsWith("data:")).map((line) => JSON.parse(line.slice(5)) as ArenaView);
      for (const view of streamed) {
        expect(rivalOf(view).deck).toEqual([]); expect(view.events.every((event) => event.seat === "b")).toBe(true);
        expect(view.board.every((cell) => cell.selectedBy !== "a")).toBe(true);
      }
      expect(streamed.at(-1)!.participants.map((player) => player.deckCount)).toEqual([2, 1]);
      for (const text of [stream, ...wire]) {
        expect(text).not.toMatch(/hover|"selectedBy":"a"|"pickedBy":"a"|megaStarter|offerRevision/);
        // Each hidden card is named once per message: its place on the shared board.
        for (const message of text === stream ? streamed.map((view) => JSON.stringify(view)) : [text]) for (const { cardKey } of hidden) expect(message.split(`"cardKey":"${cardKey}"`).length - 1).toBeLessThanOrEqual(1);
      }
      abort.abort(); await reading;
    } finally { abort.abort(); server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
  });

  it("fills both decks when the clock runs out, starting from the lifted card", () => {
    let time = 1_000; const arena = service({ now: () => time }); const game = pair(arena); const { id, a, b } = game;
    const mine = legal(pick(game, a), 6);
    arena.pick(id, a, { ...mine, hover: true, commandId: commandId() });
    time += 120_000;
    expect(() => pick(game, b)).toThrow(/automatic pick/);
    const [one, two] = [arena.getView(id, a), arena.getView(id, b)];
    expect(one.phase).toBe("complete"); expect(one.participants.map((player) => player.deck.length)).toEqual([8, 8]);
    expect(one.events[1]).toMatchObject({ ...mine, automatic: true }); expect(two.events.filter((event) => event.automatic)).toHaveLength(8);
  });

  it("supports a clock per pick, with each seat on its own", () => {
    let time = 1_000; const arena = service({ now: () => time }); const game = pair(arena, { ...blind, timerMode: "per_pick", pickSeconds: 20 }); const { id, a, b } = game;
    time += 5_000; expect(pick(game, a).deadlineAt).toBe(26_000); expect(arena.getView(id, b).deadlineAt).toBe(21_000);
  });

  it("resumes after a restart, rematches on a fresh board and keeps older rooms loadable", () => {
    const database = folder(); const first = service({ databasePath: database }); const game = pair(first); const { id, a, b } = game;
    pick(game, a); pick(game, a); first.close(); services.length = 0;
    const again = { ...game, arena: service({ databasePath: database }) };
    expect(mineOf(again.arena.getView(id, a)).deck).toHaveLength(2); expect(rivalOf(again.arena.getView(id, b))).toMatchObject({ deck: [], deckCount: 2 });
    const board = again.arena.getView(id, a).board.map((cell) => cell.cardKey);
    for (let turn = 0; turn < 6; turn += 1) pick(again, a);
    for (let turn = 0; turn < 8; turn += 1) pick(again, b);
    again.arena.rematch(id, a, { commandId: commandId() });
    const dealt = again.arena.rematch(id, b, { commandId: commandId() });
    expect(dealt).toMatchObject({ phase: "loading", settings: { blind: true } }); expect(dealt.participants.every((player) => player.deckCount === 0)).toBe(true);
    expect(dealt.board.map((cell) => cell.cardKey)).not.toEqual(board);
    // A Mega room stored before this mode existed has no `blind` field and still plays in turns.
    const old = pair(again.arena, { mode: "mega" });
    const store = new DatabaseSync(database); const row = store.prepare("SELECT state_json FROM arena_rooms WHERE id = ?").get(old.id) as { state_json: string }; store.close();
    expect(JSON.parse(row.state_json).settings).not.toHaveProperty("blind");
    const turn = again.arena.getView(old.id, old.a); expect(turn.megaStarter).toBe(turn.activeSeat);
  });

  it("gives a practice bot its own full deck without showing it", async () => {
    const arena = service({ botDelayMs: 0 }); const host = arena.createRoom({ name: "Host", practice: true, settings: blind }); const id = host.room.id; const token = host.credential.token;
    arena.setReady(id, token, { ready: true, commandId: commandId() }); let view = arena.setLoaded(id, token, { commandId: commandId() });
    await expect.poll(() => rivalOf(arena.getView(id, token)).deckCount, { timeout: 5_000 }).toBe(8);
    expect(rivalOf(arena.getView(id, token)).deck).toEqual([]);
    for (let turn = 0; turn < 8; turn += 1) { view = arena.getView(id, token); view = arena.pick(id, token, { ...legal(view), commandId: commandId(), expectedRevision: view.revision }); }
    expect(view.phase).toBe("complete"); expect(rivalOf(view).deck.some((entry) => poolRoleOf(byKey.get(entry.cardKey)!) === "win")).toBe(true);
  });

  it("changes clocks with the mode, drops blind from Classic and refuses nonsense", () => {
    const arena = service(); const settings = (input: Partial<ArenaSettings>) => arena.normalizeSettings(input);
    expect(settings({ mode: "mega", blind: true, mirrorMode: true })).toMatchObject({ mirrorMode: true }); expect(settings({ blind: true, mirrorMode: true })).not.toHaveProperty("blind");
    expect(settings({ mode: "classic", blind: true })).not.toHaveProperty("blind"); expect(settings({ mode: "triple", blind: true })).toMatchObject({ blind: true, pickSeconds: 60 }); expect(settings({ blind: true, pickSeconds: 60 })).toMatchObject({ pickSeconds: 60, blind: true });
    expect(() => settings({ blind: "yes" as unknown as boolean })).toThrow(/boolean/);
    const { room, credential } = arena.createRoom({ name: "Host", settings: blind });
    expect(arena.setSettings(room.id, credential.token, { settings: { blind: false }, commandId: commandId() }).settings).toMatchObject({ timerMode: "per_pick", pickSeconds: 15 });
  });

  it("deals a custom pool and players with different cards something both can finish", () => {
    const arena = service(); const pool = cards.slice(0, 20);
    const custom = pair(arena, { ...blind, includeCards: pool.map((card) => card.key) }); const view = arena.getView(custom.id, custom.a);
    expect(new Set(view.board.map((cell) => cell.cardKey))).toEqual(new Set(pool.map((card) => card.key)));
    const some = pair(arena, blind, { host: { cards: cards.slice(0, 60).map((card) => card.key) }, guest: { cards: cards.slice(30, 90).map((card) => card.key) } });
    // Thirty cards belong to both; they are all on the board before anything only one can take.
    const board = new Set(arena.getView(some.id, some.a).board.map((cell) => cell.cardKey)); expect(cards.slice(30, 60).filter((card) => board.has(card.key)).length).toBeGreaterThanOrEqual(24);
    for (let turn = 0; turn < 8; turn += 1) { pick(some, some.a); pick(some, some.b); }
    expect(arena.getView(some.id, some.b).phase).toBe("complete");
  });
});

describe("Mega boards", () => {
  const count = (keys: string[]) => keys.reduce((all, key) => { const role = poolRoleOf(byKey.get(key)!); if (role) all[role] += 1; return all; }, { win: 0, small: 0, big: 0, building: 0, air: 0 } as Record<PoolRole, number>);
  const deal = (arena: ArenaService, settings: Partial<ArenaSettings>) => { const host = arena.createRoom({ name: "A", settings, ready: true }); return arena.joinRoom({ inviteCode: host.room.inviteCode, name: "B", ready: true }).room; };

  it("always holds the essentials for two decks", () => {
    const arena = service();
    for (const extra of [{}, { blind: true }, { mirrorMode: true }]) for (const size of sizes) for (let game = 0; game < 12; game += 1) {
      const room = deal(arena, { mode: "mega", ...extra, ...size }); const found = count(room.board.map((cell) => cell.cardKey));
      expect(room.board).toHaveLength(size.poolSize!); expect(new Set(room.board.map((cell) => cell.cardKey)).size).toBe(size.poolSize);
      for (const [role, least] of Object.entries(poolQuotas(size.poolSize!))) { expect(found[role as PoolRole]).toBeGreaterThanOrEqual(least); expect(least).toBeGreaterThanOrEqual(2); }
    }
  }, 30_000);

  it("gives what the filters leave and still deals", () => {
    const arena = service();
    for (const filter of [{ cardKinds: ["troop"] }, { rarities: ["common"] }, { battleMode: "Chaos Infinite Elixir" }] as Partial<ArenaSettings>[]) {
      const settings = { ...DEFAULT_ARENA_SETTINGS, ...filter, poolSize: 20 } as ArenaSettings; const available = count(filterArenaCards(cards, arena.normalizeSettings(settings)).map((card) => card.key));
      const found = count(deal(arena, settings).board.map((cell) => cell.cardKey));
      for (const [role, least] of Object.entries(poolQuotas(20))) expect(found[role as PoolRole]).toBeGreaterThanOrEqual(Math.min(least, available[role as PoolRole]));
    }
  });
});
