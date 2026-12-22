import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ArenaCard, ArenaCatalogResponse } from "@draft-royale/shared";
import { createArenaApp } from "../arena/index.js";
import { createAssets, sizedCatalogs } from "../share/index.js";
import { Renderer } from "../share/renderer.js";
import { CardKeeper, type ApiCardEntry, type CardKeeperOptions } from "./index.js";

const made = (id: number, key: string, name: string, rarity = "common"): ArenaCard => ({ key, id, name, elixir: 3, rarity, kind: "troop", families: ["old"], forms: [{ key: rarity === "champion" ? "champion" : "base", label: name, asset: `/assets/royale/cards/${key}.png` }] });
const bundled: ArenaCatalogResponse = { version: "test", updatedAt: "2026-12-01T00:00:00.000Z", cards: [...Array.from({ length: 20 }, (_, i) => made(26000000 + i, `card-${i}`, `Card ${i}`)), made(26000050, "queen", "Queen", "champion")] };
const icon = (name: string, kind = "cards") => `https://api-assets.clashroyale.com/${kind}/300/${name.padEnd(12, "x")}.png`;
const listed = (card: ArenaCard): ApiCardEntry => ({ id: card.id, name: card.name, rarity: card.rarity, elixirCost: 3, iconUrls: { medium: icon(card.key) } });
const everything = () => bundled.cards.map(listed);
const NEW: ApiCardEntry = { id: 26000200, name: "Sky King", rarity: "champion", elixirCost: 7, iconUrls: { medium: icon("sky") } };

let picture: Buffer; let folder: string; let items: unknown; let served: string[]; let answer: (url: string) => Response;
const renderer = new Renderer();
beforeAll(async () => {
  const spots = Array.from({ length: 900 }, (_, i) => `<rect x="${(i * 37) % 300}" y="${(i * 53) % 360}" width="${5 + i % 9}" height="${4 + i % 7}" fill="hsl(${(i * 47) % 360} 70% ${20 + i % 60}%)"/>`).join("");
  picture = await renderer.render(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="360">${spots}</svg>`);
});
afterAll(() => renderer.close());
beforeEach(() => { folder = mkdtempSync(path.join(tmpdir(), "cards-")); items = everything(); served = []; answer = () => new Response(new Uint8Array(picture)); });
afterEach(() => rmSync(folder, { recursive: true, force: true }));
const keeper = (extra: Partial<CardKeeperOptions> = {}) => new CardKeeper({
  bundled, root: folder, folder: path.join(folder, "cache"), log: () => undefined, now: () => Date.parse("2026-12-22T00:00:00Z"),
  api: { get: async <T,>() => ({ items }) as T }, fetcher: (async (url: string) => { served.push(url); return answer(url); }) as unknown as typeof fetch, ...extra,
});
const size = (file: string) => { const data = readFileSync(file); return [data.readUInt32BE(16), data.readUInt32BE(20)]; };

describe("cards released after the site was built", () => {
  it("adds a new card and a new form once, at both sizes, and keeps them without the API", async () => {
    items = [...everything().map((card) => card.id === 26000050 ? { ...card, maxEvolutionLevel: 1, iconUrls: { ...card.iconUrls, evolutionMedium: icon("queen", "cardevolutions") } } : card), NEW];
    const cards = keeper(); const seen: string[] = []; cards.onChange((next) => seen.push(next.version));
    expect(await cards.refresh()).toBe(true);
    expect(cards.catalog.cards.find((card) => card.id === NEW.id)).toEqual({ key: "sky-king", id: 26000200, name: "Sky King", elixir: 7, rarity: "champion", kind: "troop", families: [], forms: [{ key: "champion", label: "Sky King", asset: "/assets/royale/cards/sky-king.png" }] });
    expect(cards.catalog.cards.find((card) => card.key === "queen")!.forms.map((form) => form.asset)).toEqual(["/assets/royale/cards/queen.png", "/assets/royale/cards/queen-ev1.png"]);
    expect(size(path.join(cards.art, "sky-king.png"))).toEqual([285, 420]); expect(size(path.join(cards.art, "s/sky-king.png"))).toEqual([200, 295]);
    expect(seen).toEqual([cards.catalog.version]); expect(served).toHaveLength(2);
    expect(await cards.refresh()).toBe(true); expect(served).toHaveLength(2); expect(seen).toHaveLength(1);

    const offline = keeper({ api: null });
    expect(offline.catalog).toEqual(cards.catalog);
    const { small } = sizedCatalogs(folder, offline.catalog, offline.art);
    expect(small.cards.at(-1)!.forms[0]!.asset).toBe("/assets/royale/cards/s/sky-king.png");
    const app = express(); app.use(createAssets({ root: folder, webRoot: folder, cardArt: offline.art }));
    for (const at of ["/assets/royale/cards/s/sky-king.png", "/assets/royale/cards/sky-king.png"]) { const response = await request(app).get(at); expect([response.status, response.type]).toEqual([200, "image/png"]); }
    expect((await request(app).get("/assets/royale/cards/cards.json")).status).toBe(404);
  });

  it("gives way to a release that has the card", async () => {
    items = [...everything(), NEW]; await keeper().refresh();
    const later = { ...bundled, version: "later", cards: [...bundled.cards, made(26000200, "sky-king", "Sky King", "champion")] };
    expect(keeper({ bundled: later, api: null }).catalog).toBe(later);
  });

  it("never changes or loses a card over a bad answer", async () => {
    const cards = keeper(); const wrong = everything().map((card) => ({ ...card, name: "Wrong", elixirCost: 9, rarity: "rare" }));
    for (const bad of [undefined, null, "no", [], {}, [NEW], everything().slice(0, 5).concat(NEW), [null, 7, "x", { id: "26000200" }], wrong]) { items = bad; await cards.refresh(); expect(cards.catalog).toBe(bundled); }
    const failing = keeper({ api: { get: async () => { throw new Error("down"); } } });
    expect(await failing.refresh()).toBe(false); expect(failing.catalog).toBe(bundled);
    items = [...everything(), NEW]; await cards.refresh(); const kept = cards.catalog; items = everything(); await cards.refresh(); expect(cards.catalog).toBe(kept);
  });

  it("leaves out entries that make no sense", async () => {
    items = [...everything(), { ...NEW, id: 159000004 }, { ...NEW, id: 26000201, name: "<b>x</b>" }, { ...NEW, id: 26000202, elixirCost: 40 }, { ...NEW, id: 26000203, rarity: "mythic" }, { ...NEW, id: 26000204, maxEvolutionLevel: 9 }, { ...NEW, id: 26000205, elixirCost: undefined }];
    const cards = keeper(); await cards.refresh();
    expect(cards.catalog).toBe(bundled); expect(served).toEqual([]);
  });

  it("waits with a card until its picture is real, and only downloads from the game", async () => {
    const answers: (() => Response)[] = [() => new Response("no", { status: 404 }), () => new Response("<html>"), () => new Response(new Uint8Array(picture.subarray(0, 3000)))];
    const cards = keeper(); items = [...everything(), NEW];
    for (const next of answers) { answer = next; expect(await cards.refresh()).toBe(false); expect(cards.catalog).toBe(bundled); expect(existsSync(path.join(cards.art, "sky-king.png"))).toBe(false); }
    served = []; items = [...everything(), { ...NEW, iconUrls: { medium: "http://127.0.0.1/cards/300/skyxxxxxxxxxxx.png" } }];
    expect(await cards.refresh()).toBe(false); expect(served).toEqual([]);
    items = [...everything(), NEW]; answer = () => new Response(new Uint8Array(picture)); expect(await cards.refresh()).toBe(true); expect(cards.catalog.cards).toHaveLength(22);
  });

  it("keeps two cards apart when their names make the same key, and tells kinds from ids", async () => {
    items = [...everything(), { ...NEW, id: 27000200, name: "Card 1", rarity: "rare" }, { ...NEW, id: 28000200, name: "Big Bolt", rarity: "epic" }];
    const cards = keeper(); await cards.refresh();
    expect(cards.catalog.cards.slice(-2).map(({ key, kind }) => [key, kind])).toEqual([["card-1-27000200", "building"], ["big-bolt", "spell"]]);
  });

  it("starts with the bundled cards when the saved list or a picture is damaged", async () => {
    items = [...everything(), NEW]; const cards = keeper(); await cards.refresh();
    rmSync(path.join(cards.art, "sky-king.png")); expect(keeper({ api: null }).catalog).toBe(bundled);
    writeFileSync(path.join(folder, "cache/cards.json"), "{\"cards\":[{"); const again = keeper(); expect(again.catalog).toBe(bundled);
    await again.refresh(); expect(again.catalog.cards).toHaveLength(22);
  });

  it("offers a new card in new drafts and leaves rooms that exist alone", async () => {
    const arena = createArenaApp({ catalog: bundled.cards, catalogVersion: bundled.version, databasePath: ":memory:" });
    const old = (await request(arena).post("/api/arena/rooms").send({ name: "Host" }).expect(201)).body as { room: { id: string; inviteCode: string }; credential: { token: string } };
    items = [...everything(), NEW]; const cards = keeper(); cards.onChange((next) => arena.locals.updateCatalog(next)); await cards.refresh();
    const list = async (session: typeof old) => ((await request(arena).get(`/api/arena/rooms/${session.room.id}/catalog`).set("Authorization", `Bearer ${session.credential.token}`).expect(200)).body as ArenaCatalogResponse);
    const fresh = (await request(arena).post("/api/arena/rooms").send({ name: "Host", settings: { includeCards: ["sky-king"] } }).expect(201)).body as typeof old;
    expect((await list(fresh)).cards.map((card) => card.key)).toContain("sky-king"); expect((await list(fresh)).version).toBe(cards.catalog.version);
    expect((await list(old)).cards).toHaveLength(21); expect((await list(old)).version).toBe("test");
    // Someone who owns the new card can still join a room made before it.
    await request(arena).post("/api/arena/join").send({ inviteCode: old.room.inviteCode, name: "Guest", collection: { cards: [...bundled.cards.map((card) => card.key), "sky-king"], forms: { "sky-king": ["champion"] }, source: "manual" } }).expect(201);
    arena.locals.arenaService.close();
  });
});
