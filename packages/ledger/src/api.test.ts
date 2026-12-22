import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClashApi, type ClashApiOptions } from "./api.js";

let asked: { path: string; at: number }[]; let answer: (path: string) => { status?: number; headers?: Record<string, string>; ms?: number };
const fetcher = (async (url: string, init: RequestInit) => {
  const path = url.slice("http://api".length); asked.push({ path, at: Date.now() });
  const { status = 200, headers, ms = 50 } = answer(path);
  await new Promise<void>((resolve, reject) => { const timer = setTimeout(resolve, ms); init.signal!.addEventListener("abort", () => { clearTimeout(timer); reject(new Error("aborted")); }); });
  return new Response(JSON.stringify({ path }), { status, headers });
}) as unknown as typeof fetch;
const client = (options: Partial<ClashApiOptions> = {}) => new ClashApi({ token: "t", baseUrl: "http://api", perSecond: 10, maxQueue: 100, fetcher, ...options });
const outcome = (work: Promise<unknown>) => { const at = Date.now(); return work.then(() => ({ ok: true, ms: Date.now() - at }), (error: { status: number; busy: boolean }) => ({ ok: false, status: error.status, busy: error.busy, ms: Date.now() - at })); };

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 }); asked = []; answer = () => ({});
  // The built-in timeout runs on real time.
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => { const stop = new AbortController(); setTimeout(() => stop.abort(), ms); return stop.signal; });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("the API client", () => {
  it("keeps to its rate and serves the most urgent first", async () => {
    const api = client();
    const all = [...Array.from({ length: 20 }, (_, at) => api.get(`/later${at}`, { priority: 2 })), api.get("/now")];
    await vi.advanceTimersByTimeAsync(3000); await Promise.all(all);
    expect(asked.findIndex(({ path }) => path === "/now")).toBeLessThan(5);
    const seconds = Math.max(...asked.map(({ at }) => asked.filter((other) => other.at >= at && other.at < at + 1000).length));
    expect(seconds).toBeLessThanOrEqual(13);
  });
  it("turns people away at once when their turn would come too late", async () => {
    const busy = vi.fn(); const api = client({ onBusy: busy });
    const all = Array.from({ length: 80 }, () => outcome(api.get("/x", { withinMs: 5000 })));
    await vi.advanceTimersByTimeAsync(7000);
    const done = await Promise.all(all);
    expect(done.filter((entry) => entry.ok).length).toBeGreaterThan(45);
    const refused = done.filter((entry) => !entry.ok);
    expect(refused.length).toBeGreaterThan(20);
    for (const entry of refused) expect(entry).toMatchObject({ status: 503, busy: true });
    expect(Math.max(...done.map((entry) => entry.ms))).toBeLessThanOrEqual(6000);
    expect(busy).toHaveBeenCalled();
  });
  it("finds the key's real limit, answers everyone all the same, and speeds up when it may", async () => {
    let cap = 6; let refused = 0;
    answer = () => { const recent = asked.filter(({ at }) => at > Date.now() - 1000).length; if (recent <= cap) return {}; refused += 1; return { status: 429 }; };
    const api = client(); const all: ReturnType<typeof outcome>[] = [];
    const visit = async (seconds: number, perSecond: number) => { for (let i = 0; i < seconds * perSecond; i += 1) { all.push(outcome(api.get("/x", { withinMs: 5000 }))); await vi.advanceTimersByTimeAsync(1000 / perSecond); } };
    await visit(60, 4);
    expect(refused).toBeLessThan(10); expect(all.length).toBe(240);
    await vi.advanceTimersByTimeAsync(6000); expect((await Promise.all(all.splice(0))).filter((entry) => !entry.ok).length).toBe(0);
    cap = 100; await visit(150, 4); all.length = 0; asked = [];
    await visit(10, 12); expect(asked.length).toBeGreaterThan(90); await vi.advanceTimersByTimeAsync(6000);
  });
  it("fails at once while the game is down, tries one at a time and recovers", async () => {
    answer = () => ({ status: 503 });
    const api = client(); const ask = () => outcome(api.get("/x", { withinMs: 5000 }));
    for (let i = 0; i < 3; i += 1) { const one = ask(); await vi.advanceTimersByTimeAsync(5000); await one; }
    asked = [];
    const all = Array.from({ length: 30 }, ask); await vi.advanceTimersByTimeAsync(10);
    expect(await Promise.all(all)).toEqual(Array.from({ length: 30 }, () => ({ ok: false, status: 503, busy: false, ms: 0 })));
    expect(asked.length).toBe(0);
    answer = () => ({}); await vi.advanceTimersByTimeAsync(30_000);
    const back = ask(); await vi.advanceTimersByTimeAsync(100); expect(await back).toMatchObject({ ok: true });
  });
  it("gives up on a silent game within six seconds, then stops making people wait", async () => {
    answer = () => ({ ms: 60_000 });
    const api = client(); const first = Array.from({ length: 12 }, () => outcome(api.get("/x", { withinMs: 5000 })));
    await vi.advanceTimersByTimeAsync(7000);
    for (const entry of await Promise.all(first)) expect(entry.ms).toBeLessThanOrEqual(6000);
    // People keep arriving; from the second silence on, all but one at a time hear at once.
    const later: ReturnType<typeof outcome>[] = []; for (let i = 0; i < 24; i += 1) { later.push(outcome(api.get("/x", { withinMs: 5000 }))); await vi.advanceTimersByTimeAsync(500); }
    await vi.advanceTimersByTimeAsync(6000);
    expect((await Promise.all(later)).filter((entry) => entry.ms === 0).length).toBeGreaterThan(8);
    void outcome(api.get("/x", { withinMs: 5000 })); await vi.advanceTimersByTimeAsync(6000);
    const next = outcome(api.get("/x", { withinMs: 5000 })); await vi.advanceTimersByTimeAsync(1);
    expect(await next).toMatchObject({ ok: false, ms: 0 });
  });
  it("lets a patient caller wait through a pause and follows a new limit", async () => {
    let first = true; answer = () => { const status = first ? 429 : 200; first = false; return { status, headers: { "retry-after": "20" } }; };
    const api = client({ perSecond: 3 }); const work = outcome(api.get("/clan"));
    await vi.advanceTimersByTimeAsync(25_000); expect(await work).toMatchObject({ ok: true });
    api.perSecond = 0.5; asked = [];
    for (let i = 0; i < 8; i += 1) void api.get("/x"); await vi.advanceTimersByTimeAsync(4000);
    expect(asked.length).toBeLessThanOrEqual(3);
  });
});
