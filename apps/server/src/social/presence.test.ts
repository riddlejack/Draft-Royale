import type { AddressInfo } from "node:net";
import type { Express } from "express";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ArenaCard, SocialProfileResponse, SocialState } from "@draft-royale/shared";
import { createArenaApp } from "../arena/index.js";
import type { ArenaService } from "../arena/service.js";
import { createPresence, PRESENCE_AWAY_MS, PRESENCE_TTL_MS } from "./presence.js";

const catalog: ArenaCard[] = Array.from({ length: 64 }, (_, index) => ({
  key: `card-${index + 1}`, id: 26_000_000 + index, name: `Card ${index + 1}`, elixir: (index % 9) + 1, rarity: "common", kind: "troop", families: [],
  forms: [{ key: "base", label: "Base", asset: `/card-${index + 1}.png` }],
}));
const settings = { mode: "mega", poolSize: 36, pickSeconds: 15, timerMode: "per_pick", specialForms: true, battleMode: "Friendly 1v1" };
const closers: (() => void)[] = [];
afterEach(() => { for (const close of closers.splice(0).reverse()) close(); vi.useRealTimers(); });

const running = async () => {
  const app: Express = createArenaApp({ catalog, catalogVersion: "presence-v1", databasePath: ":memory:", initialDealMs: 0 });
  const server = app.listen(0, "127.0.0.1"); await new Promise((done) => server.once("listening", done));
  closers.push(() => { (app.locals.arenaService as ArenaService).close(); server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const person = async (displayName: string, byte: number) => (await request(app).post("/api/social/profiles").send({ displayName, credentialToken: Buffer.alloc(32, byte).toString("base64url"), ageOk: true }).expect(201)).body as SocialProfileResponse;
  const auth = (who: SocialProfileResponse) => ({ Authorization: `Bearer ${who.credential.token}` });
  const post = (who: SocialProfileResponse, path: string, body: object) => request(app).post(`/api/social${path}`).set(auth(who)).send({ commandId: `c-${Math.random()}`, ...body });
  /** A page with its live connection open. `until` waits for a state that passes. */
  const page = async (who: SocialProfileResponse, id: string, is = "online") => {
    const abort = new AbortController(); closers.push(() => abort.abort());
    const response = await fetch(`${base}/api/social/events?page=${id}&is=${is}`, { headers: auth(who), signal: abort.signal });
    const seen: SocialState[] = []; const waiting = new Set<() => void>(); let ended = false;
    void (async () => {
      let text = ""; const decoder = new TextDecoder();
      try {
        for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
          text += decoder.decode(chunk, { stream: true });
          for (let end = text.indexOf("\n\n"); end >= 0; end = text.indexOf("\n\n")) { const line = text.slice(0, end).split("\n").find((part) => part.startsWith("data: ")); text = text.slice(end + 2); if (line) seen.push((JSON.parse(line.slice(6)) as { state: SocialState }).state); }
          waiting.forEach((check) => check());
        }
      } catch { /* Closed by the test. */ }
      ended = true; waiting.forEach((check) => check());
    })();
    const when = (passes: () => boolean) => new Promise<void>((done, fail) => { const timer = setTimeout(() => fail(new Error(`Not seen: ${JSON.stringify(seen.at(-1))}`)), 8_000); const check = () => { if (passes()) { clearTimeout(timer); waiting.delete(check); done(); } }; waiting.add(check); check(); });
    return { status: response.status, seen, close: () => abort.abort(), ended: () => when(() => ended), until: async (passes: (state: SocialState) => boolean) => { await when(() => seen.some(passes)); return seen.find(passes)!; } };
  };
  const befriend = async (a: SocialProfileResponse, b: SocialProfileResponse) => { const { body } = await post(a, "/friend-links", {}).expect(201); await post(b, "/friend-links/accept", { token: body.friendLink.token }).expect(200); };
  return { app, person, auth, post, page, befriend };
};

describe("friends who are online", () => {
  it("shows a friend arriving, drafting and leaving, and nothing to people who are not friends", async () => {
    const { app, person, page, befriend, auth } = await running();
    const [ann, ben, eve] = [await person("Ann", 1), await person("Ben", 2), await person("Eve", 3)]; await befriend(ann, ben);
    const watching = await page(ann, "ann-1"); const outsider = await page(eve, "eve-1");
    expect(watching.seen[0] ?? await watching.until(() => true)).toMatchObject({ friends: [{ displayName: "Ben", presence: "offline", seenAt: null }] });
    const arrived = await page(ben, "ben-1"); await watching.until((state) => state.friends[0]!.presence === "online");
    await request(app).get("/api/social/state?page=ben-1&is=drafting").set(auth(ben)).expect(200); await watching.until((state) => state.friends[0]!.presence === "drafting");
    arrived.close(); const gone = await watching.until((state) => state.friends[0]!.presence === "offline" && state.friends[0]!.seenAt !== null);
    expect(Math.abs(Date.now() - gone.friends[0]!.seenAt!)).toBeLessThan(20_000);
    expect(outsider.seen.every((state) => state.friends.length === 0)).toBe(true); expect(outsider.seen).toHaveLength(1);
  }, 15_000);

  it("delivers an invite, its answer and a cancellation the moment they happen", async () => {
    const { person, page, befriend, post } = await running();
    const [ann, ben] = [await person("Ann", 1), await person("Ben", 2)]; await befriend(ann, ben);
    const [a, b] = [await page(ann, "a"), await page(ben, "b")];
    const send = async () => (await post(ann, "/invites", { friendId: ben.credential.profileId, settings }).expect(201)).body.invite.id as string;
    const first = await send(); expect((await b.until((state) => state.incomingInvites[0]?.id === first)).incomingInvites[0]).toMatchObject({ status: "pending", friend: { displayName: "Ann" } });
    await post(ben, `/invites/${first}/decline`, {}).expect(200); await a.until((state) => state.outgoingInvites.some((invite) => invite.id === first && invite.status === "declined"));
    const second = await send(); await b.until((state) => state.incomingInvites.some((invite) => invite.id === second && invite.status === "pending"));
    await post(ann, `/invites/${second}/cancel`, {}).expect(200); await b.until((state) => state.incomingInvites.some((invite) => invite.id === second && invite.status === "canceled"));
    const third = await send(); await b.until((state) => state.incomingInvites.some((invite) => invite.id === third)); await post(ben, `/invites/${third}/accept`, {}).expect(200);
    await a.until((state) => state.outgoingInvites.some((invite) => invite.id === third && invite.status === "accepted"));
  }, 15_000);

  it("stops a page whose sign-in ended, and refuses strangers and nonsense", async () => {
    const { app, person, page, befriend, post } = await running(); const [ann, ben] = [await person("Ann", 1), await person("Ben", 2)]; await befriend(ann, ben);
    const open = await page(ann, "a"); await open.until(() => true); app.locals.socialService.deleteProfile(ann.credential.profileId); await open.ended();
    expect((await page(ben, "no spaces")).status).toBe(400); expect((await page(ben, "b", "sleeping")).status).toBe(400);
    expect((await page({ ...ben, credential: { ...ben.credential, token: "wrong" } }, "b")).status).toBe(401);
    await post(ben, "/friend-links", {}).expect(201);
  });
});

describe("presence", () => {
  it("counts the liveliest page, waits out a reload, and lets silent and forgotten pages go", () => {
    vi.useFakeTimers({ now: 1_000_000 }); const said: string[] = []; const gone: number[] = [];
    const presence = createPresence({ now: Date.now, onChange: (id) => said.push(presence.of(id)), onGone: (_, at) => gone.push(at) }); closers.push(() => presence.close());
    const leave = presence.connect("p", "one", "online"); presence.mark("p", "two", "drafting"); presence.mark("p", "two", "online");
    leave(); const back = presence.connect("p", "one", "online"); vi.advanceTimersByTime(6_000); expect(said).toEqual(["online", "drafting", "online"]);
    presence.mark("p", "one", "away"); expect(presence.of("p")).toBe("online");
    vi.advanceTimersByTime(PRESENCE_TTL_MS - 20_000); presence.mark("p", "one", "away"); vi.advanceTimersByTime(40_000); expect(presence.of("p")).toBe("away");
    for (let spent = 0; spent < PRESENCE_AWAY_MS; spent += 30_000) { presence.mark("p", "one", "away"); vi.advanceTimersByTime(30_000); }
    expect(presence.of("p")).toBe("offline"); expect(said).toEqual(["online", "drafting", "online", "away", "offline"]); expect(gone).toEqual([1_000_000]); back();
  });
  it("keeps a page behind others away while its connection is open, then offline for good, and survives a failed write", () => {
    vi.useFakeTimers({ now: 1_000_000 }); vi.spyOn(console, "error").mockImplementation(() => undefined); const said: string[] = [];
    const presence = createPresence({ now: Date.now, onChange: (id) => said.push(presence.of(id)), onGone: () => { throw new Error("disk full"); } }); closers.push(() => presence.close());
    presence.connect("p", "one", "online"); presence.mark("p", "one", "away");
    for (let minute = 0; minute < 40; minute += 6) { vi.advanceTimersByTime(6 * 60_000); presence.mark("p", "one", "away"); }
    expect(presence.of("p")).toBe("offline"); presence.mark("p", "one", "online"); expect(said).toEqual(["online", "away", "online"]);
  });
});
