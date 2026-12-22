import fs from "node:fs";
import path from "node:path";
import { validateDeck, type ArenaCard, type ArenaSettings, type ArenaView } from "@draft-royale/shared";
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { automaticPickScore, createArenaService, type ArenaService } from "./service.js";
import { createArenaRouter } from "./router.js";

const { cards } = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), "../../data/catalog/arena-catalog.json"), "utf8")) as { cards: ArenaCard[] };
const byKey = new Map(cards.map((card) => [card.key, card]));
const services: ArenaService[] = [];
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_800_000_000_000); });
afterEach(() => { for (const arena of services.splice(0)) arena.close(); vi.useRealTimers(); });

let serial = 0; const commandId = () => `c${serial += 1}`;
const service = () => { const arena = createArenaService({ catalog: cards, catalogVersion: "test", databasePath: ":memory:", initialDealMs: 0, presentationDelayMs: 0 }); services.push(arena); return arena; };
const formats: Partial<ArenaSettings>[] = [{ mode: "triple", offerSize: 4 }, { mode: "triple", twist: "sabotage" }, { mode: "mega", twist: "ban" }, { mode: "mega", twist: "steal" }];

function pair(settings: Partial<ArenaSettings>, collections: { host?: unknown; guest?: unknown } = {}, arena = service()) {
  const host = arena.createRoom({ name: "Host", settings, ready: true, collection: collections.host });
  const guest = arena.joinRoom({ inviteCode: host.room.inviteCode, name: "Guest", ready: true, collection: collections.guest });
  const id = host.room.id; const tokens = { a: host.credential.token, b: guest.credential.token };
  const load = () => { arena.setLoaded(id, tokens.a, { commandId: commandId() }); arena.setLoaded(id, tokens.b, { commandId: commandId() }); };
  load();
  const view = (seat: "a" | "b") => arena.getView(id, tokens[seat]);
  const send = (seat: "a" | "b", cardKey: string, form: string) => arena.pick(id, tokens[seat], { cardKey, form, commandId: commandId(), expectedRevision: view(seat).revision });
  /** Takes the first legal card from the board, or from the rival's deck when asked. */
  const pick = (seat: "a" | "b", steal = false) => { const cell = view(seat).board.find((item) => item.legalForms.length && (item.selectedBy !== null) === steal)!; send(seat, cell.cardKey, cell.legalForms[0]!); return cell.cardKey; };
  const turn = () => view("a").activeSeat === "a" ? "a" as const : "b" as const;
  return { arena, id, tokens, load, view, send, pick, turn };
}
type Game = ReturnType<typeof pair>;
const deckOf = (view: ArenaView, seat: string) => view.participants.find((player) => player.seat === seat)!;
const finish = (game: Game) => { for (let guard = 0; guard < 40 && game.view("a").phase === "drafting"; guard += 1) { const seat = (["a", "b"] as const).find((item) => game.view(item).board.some((cell) => cell.legalForms.length))!; game.pick(seat); } };
const expectLegalDecks = (view: ArenaView) => {
  expect(view.phase).toBe("complete"); expect(view.exportError).toBeUndefined(); expect(view.export?.url).toContain("clashroyale");
  for (const player of view.participants) {
    const result = validateDeck({ cards: player.deck.map((entry) => entry.cardKey), forms: Object.fromEntries(player.deck.map((entry) => [entry.cardKey, entry.form])) }, cards);
    expect(result.errors).toEqual([]);
  }
};

describe("custom formats", () => {
  it.each(formats)("ends on two legal decks, again after a rematch: %o", (settings) => {
    const game = pair(settings); finish(game);
    const first = game.view("a"); expectLegalDecks(first); expectLegalDecks(game.view("b"));
    expect(first.settings.twist).toBe(settings.twist); expect(first.resultId).toBe(`${game.id}-1`);
    game.arena.rematch(game.id, game.tokens.a, { commandId: commandId() }); game.arena.rematch(game.id, game.tokens.b, { commandId: commandId() });
    game.load();
    const again = game.view("a"); expect(again.phase).toBe("drafting"); expect(again.board.every((cell) => !cell.bannedBy && cell.selectedBy === null)).toBe(true);
    finish(game); expectLegalDecks(game.view("a")); expect(game.view("a").resultId).toBe(`${game.id}-2`);
    // The first result is still what its link shows.
    const deck = (view: ArenaView) => deckOf(view, "a").deck.map((entry) => entry.cardKey).sort();
    expect(game.arena.result(`${game.id}-1`).players[0]!.cards.map((card) => card.cardKey).sort()).toEqual(deck(first));
    expect(game.arena.result(game.id).id).toBe(`${game.id}-1`);
    expect(game.arena.result(`${game.id}-2`).players[0]!.cards.map((card) => card.cardKey).sort()).toEqual(deck(game.view("a")));
  });

  it.each(formats)("finishes by itself when the clock runs out, and against the bot: %o", async (settings) => {
    const game = pair(settings);
    await vi.advanceTimersByTimeAsync(600_000); expectLegalDecks(game.view("a"));
    const arena = service(); const solo = arena.createRoom({ name: "Host", settings, practice: true }); const token = solo.credential.token;
    arena.setReady(solo.room.id, token, { ready: true, commandId: commandId() }); arena.setLoaded(solo.room.id, token, { commandId: commandId() });
    await vi.advanceTimersByTimeAsync(600_000); expectLegalDecks(arena.getView(solo.room.id, token));
  });

  it("drops a format that does not fit its mode", () => {
    const arena = service();
    expect(arena.normalizeSettings({ mode: "classic", twist: "steal" }).twist).toBeUndefined();
    expect(arena.normalizeSettings({ mode: "mega", twist: "ban", mirrorMode: true }).twist).toBeUndefined();
    expect(arena.normalizeSettings({ mode: "mega", twist: "ban", blind: true, poolSize: 16 })).toMatchObject({ twist: "ban", poolSize: 24 });
    expect(() => arena.normalizeSettings({ twist: "toString" })).toThrow(/Unknown draft format/);
  });
});

describe("Quad", () => {
  it("offers four cards, eight times", () => {
    const game = pair({ mode: "triple", offerSize: 4 });
    for (let round = 0; round < 8; round += 1) { expect(game.view("a").board.filter((cell) => cell.offeredTo === "a")).toHaveLength(4); game.pick("a"); }
    expect(game.view("a").board.filter((cell) => cell.offeredTo === "a")).toHaveLength(0);
  });
});

describe("Sabotage", () => {
  const sabotage = { mode: "triple", twist: "sabotage" } as const;
  it("hides what the rival is handing over until both are done", () => {
    const game = pair(sabotage); const given = game.pick("a"); const secret = game.pick("b");
    const view = game.view("a");
    expect(deckOf(view, "b").deck.map((entry) => entry.cardKey)).toEqual([given]);
    expect(deckOf(view, "a")).toMatchObject({ deck: [], deckCount: 1 });
    // Neither the card nor the rival's current offer is anywhere in what this player receives.
    const offered = game.view("b").board.map((cell) => cell.cardKey);
    for (const key of [secret, ...offered]) expect(JSON.stringify({ ...view, settings: null })).not.toContain(`"${key}"`);
    finish(game);
    const done = game.view("a");
    expect(deckOf(done, "a").deck[0]).toMatchObject({ cardKey: secret, pickedBy: "b", received: true }); expect(deckOf(done, "b").deck[0]!.cardKey).toBe(given);
  });
  it("only hands a player cards they own", () => {
    const owned = cards.filter((card) => card.forms.some((form) => form.key === "base")).slice(0, 60).map((card) => card.key);
    const game = pair(sabotage, { guest: { cards: owned, forms: {} } }); finish(game);
    for (const entry of deckOf(game.view("a"), "b").deck) { expect(owned).toContain(entry.cardKey); expect(entry.form).toBe("base"); }
  });
  it("the bot hands over the weakest card it can", async () => {
    const arena = service(); const solo = arena.createRoom({ name: "Host", settings: sabotage, practice: true }); const token = solo.credential.token;
    arena.setReady(solo.room.id, token, { ready: true, commandId: commandId() }); arena.setLoaded(solo.room.id, token, { commandId: commandId() });
    await vi.advanceTimersByTimeAsync(120_000);
    const view = arena.getView(solo.room.id, token); const total = (seat: string) => deckOf(view, seat).deck.reduce((sum, entry, index, deck) => sum + automaticPickScore(byKey.get(entry.cardKey)!, entry.form, deck.slice(0, index).map((item) => byKey.get(item.cardKey)!)), 0);
    expect(total("a")).toBeLessThan(40);
  });
});

describe("Steal", () => {
  it("takes one card from the rival, gives them the next turn, and ends on eight each", () => {
    const game = pair({ mode: "mega", twist: "steal" }); const first = game.turn(); const second = first === "a" ? "b" : "a";
    const lost = game.pick(first); const card = game.view(second).board.find((cell) => cell.cardKey === lost)!;
    expect(card.selectedBy).toBe(first); expect(card.legalForms.length).toBeGreaterThan(0); expect(deckOf(game.view(first), second).canSteal).toBe(true);
    game.send(second, lost, card.legalForms[0]!);
    const after = game.view(first);
    expect(deckOf(after, second)).toMatchObject({ canSteal: false, deckCount: 1 }); expect(deckOf(after, second).deck[0]).toMatchObject({ cardKey: lost, stolen: true }); expect(deckOf(after, first).deckCount).toBe(0);
    expect(after.activeSeat).toBe(first); expect(after.totalPicks).toBe(17); expect(after.events.at(-1)).toMatchObject({ stolen: true });
    // A stolen card stays stolen, though this player may still take another one later.
    expect(after.board.find((cell) => cell.cardKey === lost)!.legalForms).toEqual([]);
    game.pick(first); game.pick(second); while (game.turn() !== first) game.pick(second);
    game.pick(first, true); expect(() => game.pick(first, true)).toThrow();
    finish(game); expectLegalDecks(game.view("a")); expect(game.view("a").events).toHaveLength(18);
  });
  it("lets the very last pick be a steal", () => {
    const game = pair({ mode: "mega", twist: "steal", poolSize: 16 });
    while (game.view("a").events.length < 15) game.pick(game.turn());
    const last = game.turn(); game.pick(last, true); expect(game.view("a").phase).toBe("drafting"); expect(game.turn()).not.toBe(last);
    finish(game); expectLegalDecks(game.view("a"));
  });
  it("never spends a person's steal when their clock runs out", async () => {
    const game = pair({ mode: "mega", twist: "steal" }); await vi.advanceTimersByTimeAsync(600_000);
    expect(game.view("a").participants.every((player) => player.canSteal)).toBe(true);
  });
});

describe("leaving", () => {
  it("picks for a player who left at once and stops when they come back", async () => {
    const game = pair({ mode: "mega" }); game.arena.leave(game.id, game.tokens.a);
    const picks = () => game.view("b").events.length;
    expect(deckOf(game.view("b"), "a").left).toBe(true);
    while (picks() < 6) { if (game.turn() === "b") game.pick("b"); else { const before = picks(); await vi.advanceTimersByTimeAsync(1_000); expect(picks()).toBeGreaterThan(before); } }
    await vi.advanceTimersByTimeAsync(4_000); game.view("a"); expect(deckOf(game.view("b"), "a").left).toBeUndefined();
  });
  it("fills a left seat in a draft with one clock, and in a room still loading", async () => {
    const game = pair({ mode: "triple" }); game.arena.leave(game.id, game.tokens.a); await vi.advanceTimersByTimeAsync(9_000);
    expect(deckOf(game.view("b"), "a").deckCount).toBe(8);
    const arena = service(); const host = arena.createRoom({ name: "Host", ready: true }); const guest = arena.joinRoom({ inviteCode: host.room.inviteCode, name: "Guest", ready: true });
    arena.leave(host.room.id, host.credential.token); arena.setLoaded(host.room.id, guest.credential.token, { commandId: commandId() });
    expect(arena.getView(host.room.id, guest.credential.token).phase).toBe("drafting");
  });
});

it("limits how many drafts one address can start, without closing the ones it has", async () => {
  vi.useRealTimers();
  const app = express().use(express.json()).use(createArenaRouter(service()));
  const rooms = []; for (let index = 0; index < 40; index += 1) rooms.push(await request(app).post("/api/arena/rooms").send({ name: "Host" }).expect(201));
  expect((await request(app).post("/api/arena/rooms").send({ name: "Host" }).expect(429)).body.error).toMatch(/new drafts/);
  await request(app).get(`/api/arena/rooms/${rooms[0]!.body.room.id}`).set("Authorization", `Bearer ${rooms[0]!.body.credential.token}`).expect(200);
  await request(app).get(`/api/arena/results/${rooms[0]!.body.room.id}`).expect(404);
});
