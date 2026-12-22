import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import type { ArenaCard } from "@draft-royale/shared";
import type { AccountService } from "../accounts/service.js";
import { repoRoot } from "../config.js";
import type { DeckService } from "../decks/service.js";
import { createArenaApp } from "./index.js";
import { createRoomCleanup } from "./room-cleanup.js";

const catalog = (JSON.parse(readFileSync(path.join(repoRoot, "data/catalog/arena-catalog.json"), "utf8")) as { cards: ArenaCard[] }).cards;
const DAY = 24 * 60 * 60_000;
const START = Date.parse("2026-12-01T00:00:00Z");
const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).reverse().forEach((close) => close()));

const database = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "draft-cleanup-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const databasePath = path.join(dir, "test.sqlite");
  const app = createArenaApp({ catalog, catalogVersion: "test", databasePath });
  cleanup.push(() => app.locals.arenaService.close());
  const db = new DatabaseSync(databasePath);
  cleanup.push(() => db.close());
  db.exec("DELETE FROM room_cleanup_meta; PRAGMA foreign_keys=ON;");
  const arena = (id: string, phase: string, updatedAt: number) => {
    db.prepare("INSERT INTO arena_rooms VALUES(?,?,?,?,?)").run(id, id, JSON.stringify({ phase }), updatedAt, updatedAt + 7 * DAY);
    db.prepare("INSERT INTO arena_credentials VALUES(?,?,?,?)").run(id, "a", id, updatedAt);
    db.prepare("INSERT INTO arena_commands VALUES(?,?,?,?,?,?)").run(id, "a", "one", "hash", 1, updatedAt);
  };
  const mirror = (id: string, guestName: string | null, updatedAt: number) => db.prepare("INSERT INTO mirror_rooms VALUES(?,?,?,?)").run(id, id, JSON.stringify({ guestName }), updatedAt);
  const ids = (table: string) => (db.prepare(`SELECT id FROM ${table} ORDER BY id`).all() as Array<{ id: string }>).map((row) => row.id);
  return { app, db, databasePath, arena, mirror, ids };
};
const sweepAll = (rooms: ReturnType<typeof createRoomCleanup>) => {
  let slices = 1;
  while (rooms.sweepSlice().more) slices += 1;
  return slices;
};

describe("room cleanup", () => {
  it("removes unstarted drafts after a day, empty deck rooms after 3 and played rooms after 30, with everything attached to them", () => {
    const { db, databasePath, arena, mirror, ids } = database();
    let time = START;
    const rooms = createRoomCleanup({ databasePath, now: () => time });
    cleanup.push(rooms.close);
    arena("played", "complete", START); arena("half-played", "drafting", START); arena("unstarted", "waiting", START);
    mirror("joined", "Guest", START); mirror("alone", null, START);
    time = START + DAY / 2; sweepAll(rooms);
    expect([...ids("arena_rooms"), ...ids("mirror_rooms")]).toEqual(["half-played", "played", "unstarted", "alone", "joined"]);
    time = START + 4 * DAY; sweepAll(rooms);
    expect([...ids("arena_rooms"), ...ids("mirror_rooms")]).toEqual(["half-played", "played", "joined"]);
    time = START + 29 * DAY; sweepAll(rooms);
    expect(ids("arena_rooms")).toEqual(["half-played", "played"]);
    time = START + 31 * DAY; sweepAll(rooms);
    expect([...ids("arena_rooms"), ...ids("mirror_rooms")]).toEqual([]);
    for (const table of ["arena_credentials", "arena_commands"]) expect(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()).toMatchObject({ n: 0 });
  });

  it("keeps drafts played before cleanup existed, across restarts", () => {
    const { databasePath, arena, ids } = database();
    arena("old-draft", "complete", START - 90 * DAY); arena("old-empty", "waiting", START - 90 * DAY);
    const first = createRoomCleanup({ databasePath, now: () => START });
    sweepAll(first); first.close();
    const later = createRoomCleanup({ databasePath, now: () => START + 200 * DAY });
    cleanup.push(later.close);
    sweepAll(later);
    expect(ids("arena_rooms")).toEqual(["old-draft"]);
  });

  it("works in small slices and survives an unreadable room", () => {
    const { db, databasePath, arena, ids } = database();
    let time = START;
    const rooms = createRoomCleanup({ databasePath, now: () => time, slice: 10 });
    cleanup.push(rooms.close);
    for (let index = 0; index < 45; index += 1) arena(`room-${String(index).padStart(2, "0")}`, index % 9 ? "waiting" : "complete", START + index);
    db.prepare("INSERT INTO arena_rooms VALUES('broken','broken','{',?,?)").run(START, START);
    time = START + 4 * DAY;
    expect(sweepAll(rooms)).toBe(5);
    expect(ids("arena_rooms")).toEqual(["broken", "room-00", "room-09", "room-18", "room-27", "room-36"]);
  });
});

describe("what a deck room offers strangers", () => {
  it("never includes a deck a player published for friends", async () => {
    const { app } = database();
    const owner = await (app.locals.accountService as AccountService).register({ displayName: "DeckOwner", password: "a secure local password" });
    const seeds = await request(app).get("/api/decks/seeds").expect(200);
    const template = seeds.body.collections.flatMap((collection: { decks: unknown[] }) => collection.decks)[0];
    const cards = catalog.filter((card) => card.forms.some((form) => form.key === "base")).slice(20, 28).map((card) => card.key);
    (app.locals.deckService as DeckService).save(owner.account.profileId, "DeckOwner", { commandId: "one", visibility: "public", deck: { ...template, id: "", name: "Friends only secret", mode: "custom", cards, forms: {} } });
    const host = await request(app).post("/api/mirror/rooms").send({ name: "Stranger", playlist: "community" }).expect(201);
    const count = host.body.room.playlistCount;
    let room = host.body.room;
    for (let index = 0; index < count; index += 1) {
      expect(JSON.stringify(room)).not.toMatch(/Friends only secret|DeckOwner/);
      room = (await request(app).post(`/api/mirror/rooms/${room.id}/command`).set("Authorization", `Bearer ${host.body.credential.token}`).send({ action: "next", expectedRevision: room.revision, commandId: `n${index}` }).expect(200)).body.room;
    }
    expect(count).toBeGreaterThan(0);
  });
});
