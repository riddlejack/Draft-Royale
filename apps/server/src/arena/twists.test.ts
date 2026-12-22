import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { arenaDraftName, arenaTwistsFor, arenaVariant, collectionOwnsForm, validateDeck, type ArenaCard, type ArenaCollection, type ArenaForm, type ArenaSeat, type ArenaSettings, type ArenaView } from "@draft-royale/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createArenaService, type ArenaError, type ArenaService } from "./service.js";

const { cards } = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), "../../data/catalog/arena-catalog.json"), "utf8")) as { cards: ArenaCard[] };
const services: ArenaService[] = []; const folders: string[] = [];
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_800_000_000_000); });
afterEach(() => { for (const arena of services.splice(0)) arena.close(); for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true }); vi.useRealTimers(); });

/** A small repeatable generator, so a failing draft can be played again from its number. */
const randomFrom = (seed: number) => { let state = seed >>> 0; return () => { state = (state + 0x6d2b79f5) >>> 0; let mixed = Math.imul(state ^ (state >>> 15), 1 | state); mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed; return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296; }; };
let serial = 0; const commandId = () => `c${serial += 1}`;
const service = (over: Partial<Parameters<typeof createArenaService>[0]> = {}) => { const arena = createArenaService({ catalog: cards, catalogVersion: "test", databasePath: ":memory:", initialDealMs: 0, presentationDelayMs: 0, ...over }); services.push(arena); return arena; };
const folder = () => { const made = fs.mkdtempSync(path.join(os.tmpdir(), "twists-")); folders.push(made); return path.join(made, "arena.sqlite"); };

const seatsOf = ["a", "b"] as const; const other = (seat: ArenaSeat): ArenaSeat => seat === "a" ? "b" : "a";
function pair(settings: Partial<ArenaSettings>, collections: { host?: unknown; guest?: unknown } = {}, arena = service()) {
  const host = arena.createRoom({ name: "Host", settings, ready: true, collection: collections.host });
  const guest = arena.joinRoom({ inviteCode: host.room.inviteCode, name: "Guest", ready: true, collection: collections.guest });
  const id = host.room.id; const tokens = { a: host.credential.token, b: guest.credential.token };
  if (guest.room.phase === "loading") for (const seat of seatsOf) arena.setLoaded(id, tokens[seat], { commandId: commandId() });
  const view = (seat: ArenaSeat) => arena.getView(id, tokens[seat]);
  const send = (seat: ArenaSeat, cardKey: string, form: string, expectedRevision = view(seat).revision) => arena.pick(id, tokens[seat], { cardKey, form, commandId: commandId(), expectedRevision });
  const ban = (seat: ArenaSeat, cardKey: string) => arena.ban(id, tokens[seat], { cardKey, commandId: commandId() });
  const pick = (seat: ArenaSeat) => { const cell = view(seat).board.find((item) => item.legalForms.length && !item.selectedBy)!; send(seat, cell.cardKey, cell.legalForms[0]!); return cell.cardKey; };
  const turn = () => seatsOf.find((seat) => view(seat).board.some((cell) => cell.legalForms.length))!;
  const finish = () => { for (let guard = 0; guard < 40 && view("a").phase === "drafting"; guard += 1) pick(turn()); };
  return { arena, id, tokens, view, send, ban, pick, turn, finish };
}
type Game = ReturnType<typeof pair>;
const player = (view: ArenaView, seat: ArenaSeat) => view.participants.find((item) => item.seat === seat)!;
const offerOf = (view: ArenaView, seat: ArenaSeat) => view.board.filter((cell) => cell.offeredTo === seat);
const failure = (run: () => unknown) => { try { run(); } catch (error) { return error as ArenaError; } throw new Error("expected a refusal"); };

const boards: Partial<ArenaSettings>[] = [{ mode: "mega" }, { mode: "triple" }, { mode: "triple", offerSize: 4 }];
const twists: Partial<ArenaSettings>[] = [{}, { blind: true }, { twist: "sabotage" }, { twist: "steal" }, { twist: "ban" }];
const everyDraft = [...boards.flatMap((board) => twists.map((twist) => ({ ...board, ...twist }))), { mode: "classic" } as Partial<ArenaSettings>];
const named = everyDraft.map((settings) => [arenaDraftName(settings as ArenaSettings), settings] as const);

const everyone: ArenaCollection = { cards: null, forms: null, source: "unrestricted" };
const smallCollection = (random: () => number, share: number): ArenaCollection => {
  const owned = cards.filter(() => random() < share);
  return { cards: owned.map((card) => card.key), forms: Object.fromEntries(owned.map((card) => [card.key, card.forms.map((form) => form.key).filter((form) => form !== "base" && random() < 0.4)])), source: "manual" };
};

/** Champions have no plain form and a deck holds one, so a pool full of them leaves few ways to finish. */
const noPlainForm = cards.filter((card) => !card.forms.some((form) => form.key === "base")).map((card) => card.key);

/** Plays one draft the way two unruly people might, and checks everything either of them is sent along the way. */
async function unruly(settings: Partial<ArenaSettings>, seed: number): Promise<"played" | "refused"> {
  const random = randomFrom(seed); const any = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)]!;
  const fewest = settings.mode === "mega" ? 0.12 : 0.45;
  const collections = { host: random() < 0.5 ? everyone : smallCollection(random, fewest + random() * 0.5), guest: random() < 0.5 ? everyone : smallCollection(random, fewest + random() * 0.5) };
  const tight = random() < 0.35; const needed = settings.mode === "triple" ? 16 * (settings.offerSize ?? 3) : settings.twist === "ban" ? 24 : 18;
  if (tight) collections.host = collections.guest = everyone;
  const rules: Partial<ArenaSettings> = { ...settings, ...(settings.mode === "mega" ? { poolSize: 16 + Math.floor(random() * 21) } : {}), ...(tight ? { includeCards: [...noPlainForm, ...cards.map((card) => card.key).filter((key) => !noPlainForm.includes(key)).sort(() => random() - 0.5)].slice(0, needed) } : random() < 0.2 ? { specialForms: false } : settings.mode === "triple" && random() < 0.3 ? { groupedSpecialRounds: true } : {}), ...(random() < 0.3 ? { timerMode: random() < 0.5 ? "per_pick" : "whole_draft", pickSeconds: 20 } : {}) };
  let byte = seed; const arena = service({ randomBytes: (size) => Uint8Array.from({ length: size }, () => Math.floor(randomFrom(byte += 1)() * 256)), presentationDelayMs: 0 });
  const game = pair(rules, collections, arena); const { id, tokens, view } = game;
  if (view("a").phase === "waiting") return "refused";
  const hidden = settings.blind === true || (settings.mode === "triple" && settings.twist === "sabotage");
  const wire: Record<ArenaSeat, string> = { a: "", b: "" };
  const stops = seatsOf.map((seat) => arena.subscribe(id, tokens[seat], (sent) => { if (sent.phase !== "complete") wire[seat] += JSON.stringify({ ...sent, settings: null }); }, () => undefined));
  const secrets: Record<ArenaSeat, Set<string>> = { a: new Set(), b: new Set() };
  for (let step = 0; step < 200 && view("a").phase === "drafting"; step += 1) {
    const seat = any(seatsOf); const mine = view(seat); const legal = mine.board.filter((cell) => cell.legalForms.length);
    if (hidden && settings.mode === "triple") for (const cell of offerOf(mine, seat)) secrets[seat].add(cell.cardKey);
    const bannable = mine.board.filter((cell) => cell.bannable); const roll = random();
    if (bannable.length && roll < 0.35) {
      // The worst card to lose is the one the rival has lifted. Both of them go for it at once.
      // A card that has to stay is refused, whatever the player's screen says.
      const kept = mine.board.find((cell) => !cell.bannable && !cell.selectedBy && !cell.bannedBy && cell.offeredTo !== seat);
      if (kept) expect(failure(() => game.ban(seat, kept.cardKey)).code).toBe("BAN_REFUSED");
      const rival = view(other(seat)); const lifted = rival.board.filter((cell) => cell.legalForms.length && bannable.some((item) => item.cardKey === cell.cardKey)); const target = lifted.length ? any(lifted) : any(bannable);
      if (lifted.length) arena.pick(id, tokens[other(seat)], { cardKey: target.cardKey, form: any(target.legalForms), hover: true, commandId: commandId() });
      const pickFirst = lifted.length > 0 && random() < 0.4;
      if (pickFirst) game.send(other(seat), target.cardKey, any(target.legalForms), rival.revision);
      if (pickFirst) expect(["CARD_TAKEN", "INVALID_PHASE", "CARD_UNAVAILABLE"]).toContain(failure(() => game.ban(seat, target.cardKey)).code);
      else {
        const before = view(other(seat)); const after = game.ban(seat, target.cardKey);
        expect(after.bans!.at(-1)).toMatchObject({ seat, cardKey: target.cardKey, revision: after.revision });
        const now = view(other(seat)); expect([now.activeSeat, now.pickNumber, now.deadlineAt]).toEqual([before.activeSeat, before.pickNumber, before.deadlineAt]);
        if (lifted.length) {
          expect(failure(() => game.send(other(seat), target.cardKey, target.legalForms[0]!, rival.revision)).code).toBe("CARD_BANNED");
          // Another card, chosen before the ban arrived, still goes through.
          const next = now.board.find((cell) => cell.legalForms.length && !cell.selectedBy)!; game.send(other(seat), next.cardKey, next.legalForms[0]!, rival.revision);
        }
      }
    } else if (roll < 0.42) await vi.advanceTimersByTimeAsync(Math.floor(random() * 25_000));
    else if (roll < 0.45) arena.leave(id, tokens[seat]);
    else if (roll < 0.52 && legal.length) { const cell = any(legal); arena.pick(id, tokens[seat], { cardKey: cell.cardKey, form: any(cell.legalForms), hover: true, commandId: commandId() }); }
    else if (legal.length) { const steals = legal.filter((cell) => cell.selectedBy); const cell = steals.length && random() < 0.3 ? any(steals) : any(legal); game.send(seat, cell.cardKey, any(cell.legalForms), mine.revision); }
  }
  await vi.advanceTimersByTimeAsync(400_000);
  stops.forEach((stop) => stop());
  if (hidden) for (const seat of seatsOf) for (const key of secrets[other(seat)]) expect(wire[seat].includes(`"${key}"`), `${key} reached ${seat}`).toBe(false);
  const [end, theirs] = [view("a"), view("b")]; expect([end.phase, theirs.phase]).toEqual(["complete", "complete"]); expect([end.exportError, theirs.exportError]).toEqual([undefined, undefined]);
  for (const seat of seatsOf) {
    const { deck } = player(end, seat); const collection = seat === "a" ? collections.host : collections.guest;
    expect(validateDeck({ cards: deck.map((entry) => entry.cardKey), forms: Object.fromEntries(deck.map((entry) => [entry.cardKey, entry.form])) }, cards).errors).toEqual([]);
    for (const entry of deck) { expect(collectionOwnsForm(collection, entry.cardKey, entry.form)).toBe(true); expect(end.bans?.some((ban) => ban.cardKey === entry.cardKey) ?? false).toBe(false); }
    expect(end.bans?.filter((ban) => ban.seat === seat).length ?? 0).toBeLessThanOrEqual(3);
    if (settings.twist === "steal") expect(deck.filter((entry) => entry.stolen).length).toBeLessThanOrEqual(1);
  }
  if (!(settings.blind && settings.mode === "mega")) expect(new Set(end.participants.flatMap((item) => item.deck.map((entry) => entry.cardKey))).size).toBe(16);
  arena.close(); services.splice(services.indexOf(arena), 1);
  return "played";
}

describe("every board with every twist", () => {
  const count = Number(process.env.ARENA_DRAFTS ?? 12);
  it.each(named)("%s ends on two legal decks whatever the players do", async (_name, settings) => {
    let played = 0;
    for (let seed = 1; seed <= count; seed += 1) {
      try { if (await unruly(settings, seed * 7_919) === "played") played += 1; } catch (error) { throw new Error(`draft ${seed} of ${JSON.stringify(settings)}: ${(error as Error).stack}`, { cause: error }); }
    }
    expect(played).toBeGreaterThan(count * 0.5);
  }, 600_000);

  it.each(named)("%s is finished by the clock alone, and against the bot", async (_name, settings) => {
    const game = pair(settings); await vi.advanceTimersByTimeAsync(600_000);
    expect(game.view("a").phase).toBe("complete"); expect(game.view("a").exportError).toBeUndefined();
    // Nobody's steal or ban is spent for them.
    for (const item of game.view("a").participants) { if (settings.twist === "steal") expect(item.canSteal).toBe(true); if (settings.twist === "ban") expect(item.bansLeft).toBe(3); }
    const arena = service(); const solo = arena.createRoom({ name: "Host", settings, practice: true }); const { token } = solo.credential;
    arena.setReady(solo.room.id, token, { ready: true, commandId: commandId() }); arena.setLoaded(solo.room.id, token, { commandId: commandId() });
    await vi.advanceTimersByTimeAsync(600_000); expect(arena.getView(solo.room.id, token)).toMatchObject({ phase: "complete" }); expect(arena.getView(solo.room.id, token).exportError).toBeUndefined();
  });
});

describe("settings of any age", () => {
  it("reads Quad stored as a twist, and drops what a board cannot take", () => {
    const { normalizeSettings } = service();
    expect(normalizeSettings({ mode: "triple", twist: "quad" })).toMatchObject({ mode: "triple", offerSize: 4 }); expect(normalizeSettings({ mode: "triple", twist: "quad" })).not.toHaveProperty("twist");
    expect(normalizeSettings({ mode: "mega", twist: "sabotage", offerSize: 4 })).not.toHaveProperty("offerSize"); expect(normalizeSettings({ mode: "mega", twist: "sabotage" }).twist).toBe("sabotage");
    expect(normalizeSettings({ mode: "triple", twist: "ban", poolSize: 16 })).toMatchObject({ twist: "ban", poolSize: 16 });
    for (const twist of ["sabotage", "steal", "ban"] as const) { expect(normalizeSettings({ mode: "classic", twist })).not.toHaveProperty("twist"); expect(normalizeSettings({ mode: "triple", mirrorMode: true, twist })).not.toHaveProperty("twist"); }
    expect(() => normalizeSettings({ mode: "triple", offerSize: 5 })).toThrow(/offerSize/);
    expect(arenaTwistsFor("classic")).toEqual([]); expect(arenaTwistsFor("triple")).toEqual(arenaTwistsFor("mega"));
    expect(arenaVariant({ mode: "triple", twist: "quad", mirrorMode: true })).toEqual({ offerSize: 4 });
    expect(named.slice(0, 11).map(([name]) => name)).toEqual(["Mega", "Blind Mega", "Sabotage Mega", "Steal Mega", "Ban Mega", "Triple", "Blind Triple", "Sabotage Triple", "Steal Triple", "Ban Triple", "Quad"]);
  });
  it("keeps the offer size through a small change and forgets it when the board is named again", () => {
    const arena = service(); const { room, credential } = arena.createRoom({ name: "Host", settings: { mode: "triple", offerSize: 4 } });
    const set = (settings: unknown) => arena.setSettings(room.id, credential.token, { settings, commandId: commandId() }).settings;
    expect(set({ pickSeconds: 90 })).toMatchObject({ offerSize: 4, pickSeconds: 90 }); expect(set({ twist: "ban" })).toMatchObject({ offerSize: 4, twist: "ban", pickSeconds: 90 });
    expect(set({ mode: "triple" })).not.toHaveProperty("offerSize");
  });
  it("deals Mirror with four cards an offer", () => {
    const game = pair({ mode: "triple", offerSize: 4, mirrorMode: true }); expect(game.view("a").board).toHaveLength(4);
    game.finish(); expect(game.view("a").phase).toBe("complete");
  });
});

describe("Blind Triple", () => {
  it("shows only that the rival is moving", () => {
    const game = pair({ mode: "triple", blind: true }); const before = game.view("a");
    expect(before.board).toHaveLength(3); expect(offerOf(before, "b")).toEqual([]); expect(before.settings.pickSeconds).toBe(60);
    const theirs = [...offerOf(game.view("b"), "b").map((cell) => cell.cardKey)]; game.pick("b");
    const after = game.view("a"); expect(after.board).toEqual(before.board); expect(after.events).toEqual([]); expect(player(after, "b")).toMatchObject({ deck: [], deckCount: 1 });
    for (const key of [...theirs, ...offerOf(game.view("b"), "b").map((cell) => cell.cardKey)]) expect(JSON.stringify({ ...after, settings: null })).not.toContain(`"${key}"`);
    game.finish(); expect(player(game.view("a"), "b").deck).toHaveLength(8);
  });
});

describe("Sabotage Mega", () => {
  it("takes turns on one board and fills the other player's deck", () => {
    const game = pair({ mode: "mega", twist: "sabotage" }); const first = game.turn(); const given = game.pick(first); const second = other(first);
    for (const seat of seatsOf) { const view = game.view(seat); expect(player(view, second).deck.map((entry) => entry.cardKey)).toEqual([given]); expect(player(view, first)).toMatchObject({ deck: [], deckCount: 0 }); expect(view.board.find((cell) => cell.cardKey === given)!.selectedBy).toBe(first); expect(view.activeSeat).toBe(second); }
    game.finish(); const done = game.view("a"); expect(player(done, second).deck[0]).toMatchObject({ cardKey: given, pickedBy: first, received: true }); expect(done.export?.entries.map((entry) => entry.cardKey).sort()).toEqual(player(done, "a").deck.map((entry) => entry.cardKey).sort());
  });
  it("only offers what the rival owns", () => {
    const owned = cards.filter((card) => card.forms.some((form) => form.key === "base")).slice(0, 70).map((card) => card.key);
    const game = pair({ mode: "mega", twist: "sabotage" }, { guest: { cards: owned, forms: {} } }); game.finish();
    for (const entry of player(game.view("a"), "b").deck) { expect(owned).toContain(entry.cardKey); expect(entry.form).toBe("base"); }
  });
});

describe("Ban", () => {
  it("takes a card off the shared board on anyone's turn without spending it", () => {
    const game = pair({ mode: "mega", twist: "ban" }); const first = game.turn(); const waiting = other(first); const before = game.view(first);
    expect(before.participants.map((item) => item.bansLeft)).toEqual([3, 3]); expect(before.board.every((cell) => cell.bannable)).toBe(true); expect(before.nextSeats).toHaveLength(16);
    vi.advanceTimersByTime(4_000); const [one, two, three, four] = before.board.map((cell) => cell.cardKey) as [string, string, string, string];
    const after = game.ban(waiting, one); game.ban(first, two);
    expect(after).toMatchObject({ activeSeat: first, deadlineAt: before.deadlineAt, pickNumber: 1 }); expect(after.board[0]).toMatchObject({ bannedBy: waiting, legalForms: [] }); expect(after.board[0]).not.toHaveProperty("bannable");
    expect(game.view(first).bans).toMatchObject([{ seat: waiting, cardKey: one }, { seat: first, cardKey: two }]);
    expect(failure(() => game.ban(first, one)).code).toBe("CARD_BANNED"); game.ban(waiting, three); game.ban(waiting, four);
    expect(failure(() => game.ban(waiting, before.board[9]!.cardKey)).code).toBe("NO_BANS_LEFT"); expect(game.view(waiting).board.some((cell) => cell.bannable)).toBe(false);
    game.finish(); for (const item of game.view("a").participants) for (const entry of item.deck) expect([one, two, three, four]).not.toContain(entry.cardKey);
  });
  it("answers a repeated command once and refuses one from before the deal is shown", () => {
    const arena = service({ initialDealMs: 1_000 }); const game = pair({ mode: "mega", twist: "ban" }, {}, arena); const key = game.view("a").board[0]!.cardKey;
    expect(failure(() => game.ban("a", key)).code).toBe("PRESENTING_PICK"); vi.advanceTimersByTime(1_000);
    for (let again = 0; again < 2; again += 1) arena.ban(game.id, game.tokens.a, { cardKey: key, commandId: "same" });
    expect(player(game.view("a"), "a").bansLeft).toBe(2);
    expect(failure(() => pair({ mode: "mega" }).ban("a", key)).code).toBe("NO_BANS");
  });
  it.each([3, 4] as const)("takes one card out of a rival's offer of %i, once per offer", (offerSize) => {
    const game = pair({ mode: "triple", offerSize, twist: "ban" }); const view = game.view("a"); const theirs = offerOf(view, "b"); expect(theirs).toHaveLength(offerSize);
    expect(theirs.some((cell) => cell.bannable)).toBe(true); expect(offerOf(view, "a").some((cell) => cell.bannable)).toBe(false);
    const target = theirs.find((cell) => cell.bannable)!.cardKey; game.ban("a", target);
    const seen = offerOf(game.view("b"), "b"); expect(seen.find((cell) => cell.cardKey === target)).toMatchObject({ bannedBy: "a", legalForms: [] }); expect(seen.filter((cell) => cell.legalForms.length)).toHaveLength(offerSize - 1);
    expect(failure(() => game.ban("a", theirs.find((cell) => cell.cardKey !== target)!.cardKey))).toMatchObject({ code: "BAN_REFUSED", message: "One ban per offer" });
    game.pick("b"); expect(failure(() => game.ban("a", theirs.find((cell) => cell.cardKey !== target)!.cardKey)).code).toBe("CARD_TAKEN");
    expect(offerOf(game.view("a"), "b").some((cell) => cell.bannable)).toBe(true);
  });
  it.each([{ mode: "mega" }, { mode: "triple" }] as Partial<ArenaSettings>[])("the bot bans now and then: %o", async (board) => {
    let own = 0; let total = 0;
    for (let round = 0; round < 8; round += 1) {
      const arena = service(); const solo = arena.createRoom({ name: "Host", settings: { ...board, twist: "ban", timerMode: "per_pick", pickSeconds: 8 }, practice: true }); const { token } = solo.credential; const { id } = solo.room;
      const turns = new Set<string>(); arena.setReady(id, token, { ready: true, commandId: commandId() });
      arena.subscribe(id, token, (view) => { const last = view.bans?.at(-1); if (last?.revision === view.revision && !turns.has(last.cardKey)) { turns.add(last.cardKey); total += 1; if (view.activeSeat === "a") own += 1; } }, () => undefined);
      arena.setLoaded(id, token, { commandId: commandId() }); await vi.advanceTimersByTimeAsync(400_000); expect(arena.getView(id, token).phase).toBe("complete");
    }
    expect(total).toBeGreaterThan(8); expect(total).toBeLessThanOrEqual(24); expect(own).toBeGreaterThan(0);
  });
});

describe("Steal Triple", () => {
  it("swaps a card of the rival's deck for one of the thief's offer, once", () => {
    const game = pair({ mode: "triple", twist: "steal" }); const taken = game.pick("b"); const before = game.view("a"); const offer = offerOf(before, "a").map((cell) => cell.cardKey);
    const cell = before.board.find((item) => item.cardKey === taken)!; expect(cell).toMatchObject({ selectedBy: "b", position: 0 }); expect(cell).not.toHaveProperty("offeredTo"); expect(cell.legalForms.length).toBeGreaterThan(0); expect(player(before, "b").deck).toHaveLength(1);
    const lane = offerOf(game.view("b"), "b"); game.send("a", taken, cell.legalForms[0]!); const after = game.view("b"); const event = after.events.at(-1)!;
    expect(event).toMatchObject({ seat: "a", cardKey: taken, stolen: true, received: { seat: "b" } }); expect(offer).toContain(event.received!.cardKey);
    expect(player(after, "a")).toMatchObject({ canSteal: false, deckCount: 1 }); expect(player(after, "a").deck[0]).toMatchObject({ cardKey: taken, stolen: true });
    expect(player(after, "b").deck).toMatchObject([{ cardKey: event.received!.cardKey, received: true, pickedBy: "a" }]);
    // The victim's own offer still allows everything it did, so a pick on its way is not refused.
    expect(offerOf(after, "b")).toEqual(lane);
    expect(after.board.find((item) => item.cardKey === taken)!.legalForms).toEqual([]);
    game.pick("b"); expect(game.view("a").board.filter((item) => item.selectedBy).every((item) => !item.legalForms.length)).toBe(true);
    expect(player(game.view("b"), "b").canSteal).toBe(true); game.finish(); expect(game.view("a").exportError).toBeUndefined();
  });
  it("still works on a rival who has finished", () => {
    const game = pair({ mode: "triple", offerSize: 4, twist: "steal" }); for (let index = 0; index < 8; index += 1) game.pick("b");
    const cell = game.view("a").board.find((item) => item.selectedBy === "b" && item.legalForms.length)!; game.send("a", cell.cardKey, cell.legalForms[0]!);
    expect(player(game.view("a"), "b").deck).toHaveLength(8); game.finish(); expect(game.view("a").phase).toBe("complete"); expect(game.view("b").exportError).toBeUndefined();
  });
});

describe("rooms from before", () => {
  const rewrite = (database: string, id: string, change: (state: Record<string, unknown>) => void) => { const store = new DatabaseSync(database); const row = store.prepare("SELECT state_json FROM arena_rooms WHERE id = ?").get(id) as { state_json: string }; const state = JSON.parse(row.state_json) as Record<string, unknown>; change(state); store.prepare("UPDATE arena_rooms SET state_json = ? WHERE id = ?").run(JSON.stringify(state), id); store.close(); };
  const resume = (game: Game, database: string) => { const arena = service({ databasePath: database }); return { arena, view: (seat: ArenaSeat) => arena.getView(game.id, game.tokens[seat]) }; };
  it("carries on from the middle of the old opening bans", async () => {
    const database = folder(); const arena = service({ databasePath: database }); const game = pair({ mode: "mega", twist: "ban" }, {}, arena); const starter = game.view("a").megaStarter!; const keys = game.view("a").board.map((cell) => cell.cardKey);
    arena.close(); services.splice(0);
    rewrite(database, game.id, (state) => { state.bans = [{ cardKey: keys[0], seat: other(starter) }, { cardKey: keys[1], seat: starter }, { cardKey: keys[2], seat: other(starter) }]; state.activeSeat = starter; state.pickNumber = 4; delete state.turnRevision; });
    const old = resume(game, database); const view = old.view(starter);
    expect(view).toMatchObject({ phase: "drafting", activeSeat: starter, pickNumber: 1, totalPicks: 16 }); expect(player(view, starter).bansLeft).toBe(2); expect(player(view, other(starter)).bansLeft).toBe(1); expect(view.bans).toHaveLength(3); expect(view.bans!.every((ban) => typeof ban.at === "number")).toBe(true);
    old.arena.ban(game.id, game.tokens.a, { cardKey: keys[5], commandId: commandId() }); await vi.advanceTimersByTimeAsync(600_000);
    expect(old.view("a").phase).toBe("complete"); expect(old.view("a").exportError).toBeUndefined();
  });
  it("finishes a Quad room stored as a twist", async () => {
    const database = folder(); const arena = service({ databasePath: database }); const game = pair({ mode: "triple", offerSize: 4 }, {}, arena); game.pick("a"); arena.close(); services.splice(0);
    rewrite(database, game.id, (state) => { const settings = state.settings as Record<string, unknown>; delete settings.offerSize; settings.twist = "quad"; });
    const old = resume(game, database); expect(old.view("a").settings).toMatchObject({ mode: "triple", offerSize: 4 }); expect(old.view("a").settings).not.toHaveProperty("twist"); expect(offerOf(old.view("a"), "a")).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(600_000); expect(old.view("a").phase).toBe("complete"); expect(old.arena.result(game.id).settings).toMatchObject({ mode: "triple", offerSize: 4 });
  });
});

it("lets the player who stayed pick after the other left while the cards were loading", () => {
  const arena = service(); const host = arena.createRoom({ name: "Host", ready: true, settings: { mode: "triple" } }); const guest = arena.joinRoom({ inviteCode: host.room.inviteCode, name: "Guest", ready: true }); const { id } = host.room;
  arena.setLoaded(id, guest.credential.token, { commandId: commandId() }); arena.leave(id, host.credential.token);
  const view = arena.getView(id, guest.credential.token); const cell = view.board.find((item) => item.legalForms.length)!;
  expect(arena.pick(id, guest.credential.token, { cardKey: cell.cardKey, form: cell.legalForms[0] as ArenaForm, commandId: commandId(), expectedRevision: view.revision }).pickNumber).toBe(2);
});
