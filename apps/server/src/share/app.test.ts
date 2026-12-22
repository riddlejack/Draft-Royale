import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SiteService } from "../site/index.js";
import { SiteError } from "../site/index.js";
import { answerFor, readVisitor } from "./app.js";
import { createAssets, createShare, packJson, securityHeaders } from "./index.js";

const PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1";
const HOSTILE = "</script><script>alert(1)</script>\u202e";
/** Stands in for the built web app: asks for one answer, then shows it. */
const PAGES = `
exports.ready = Promise.resolve();
exports.fileFor = (path) => path === "/" ? "HomePage" : path.startsWith("/p/") ? "PlayerPage" : null;
exports.render = (boot) => {
  if (boot.path === "/saved") throw new Error("broken page");
  const url = boot.path === "/" ? "/api/site/home" : "/api/players/PPP2"; const known = boot.data[url];
  return { html: '<link rel="preload" as="image" href="/a.webp"/><main>' + (boot.me ? boot.me.tag : "nobody") + (known ? " knows" : " waits") + (typeof window === "object" ? "" : " no window") + "</main>", wanted: known ? [] : [url] };
};`;
let folder: string; let site: Record<string, ReturnType<typeof vi.fn>>; let close: () => void; let clock: number;
function start() {
  const share = createShare({ site: site as unknown as SiteService, catalog: [], root: folder, webRoot: path.join(folder, "dist"), arenaDatabase: null, now: () => clock, workerOff: path.join(folder, "worker-off"), renderer: { render: async () => Buffer.from("png"), close: () => undefined } });
  close = share.close; const app = express();
  app.use(securityHeaders, share.router, createAssets({ root: folder, webRoot: path.join(folder, "dist") }), share.pages);
  return app;
}
const visit = (app: express.Express, at: string, headers: Record<string, string> = {}) => request(app).get(at).set({ "User-Agent": PHONE, "Accept-Encoding": "gzip, br", ...headers }).buffer(true).parse((response, done) => { let text = ""; response.on("data", (part: Buffer) => { text += part.toString(); }); response.on("end", () => done(null, text)); });

beforeEach(() => {
  clock = 1_000_000; folder = mkdtempSync(path.join(tmpdir(), "app-")); const web = path.join(folder, "dist"); mkdirSync(path.join(web, "assets"), { recursive: true }); mkdirSync(path.join(web, ".vite")); mkdirSync(path.join(folder, "dist-server"));
  writeFileSync(path.join(web, "index.html"), '<!doctype html><html><head><title>Old</title><script>early()</script><script type="module" crossorigin src="/assets/index-1.js"></script><link rel="stylesheet" crossorigin href="/assets/index-1.css"></head><body><div id="root"></div></body></html>');
  writeFileSync(path.join(web, ".vite/manifest.json"), JSON.stringify({ "index.html": { file: "assets/index-1.js", css: ["assets/index-1.css"] }, "src/site/pages/HomePage.tsx": { file: "assets/HomePage-1.js", imports: ["index.html"], css: ["assets/HomePage-1.css"] } }));
  for (const [name, text] of [["index-1.js", "app()"], ["index-1.css", "a{color:red}"], ["HomePage-1.js", "home()"], ["HomePage-1.css", "b{color:blue}"]] as const) writeFileSync(path.join(web, "assets", name), text);
  writeFileSync(path.join(web, "sw.js"), 'const RELEASE = "__RELEASE__"; const FILES = ["__FILES__"];'); writeFileSync(path.join(folder, "dist-server/pages.cjs"), PAGES);
  site = { home: vi.fn(async () => ({ battles: HOSTILE })), player: vi.fn(async () => ({ player: { name: "Ann", trophies: 1 }, overall: { games: 0 }, bestDecks: [], nemeses: [], victims: [] })), isFresh: vi.fn(() => true), isLogFresh: vi.fn(() => true), isKnown: vi.fn(() => true) };
});
afterEach(() => { close?.(); rmSync(folder, { recursive: true, force: true }); vi.restoreAllMocks(); });

describe("pages with their content in them", () => {
  it("sends the content, its answers, styles and scripts in one response", async () => {
    const app = start(); const { body, headers } = await visit(app, "/"); const html = String(body);
    expect(html).toContain("<main>nobody knows"); expect(html).toContain("<style>a{color:red}</style>"); expect(html).toContain("<style>b{color:blue}</style>"); expect(html).toContain('rel="modulepreload" crossorigin href="/assets/HomePage-1.js"');
    expect(html.indexOf('as="image" href="/a.webp"')).toBeLessThan(html.indexOf("</head>")); expect(html).not.toContain("no window");
    expect(headers["cache-control"]).toBe("private, no-cache, no-transform"); expect(headers["x-release"]).toMatch(/^[0-9a-f]{12}$/);
  });
  it("keeps what players typed inside the data", async () => {
    const html = String((await visit(start(), "/")).body); const boot = html.match(/<script type="application\/json" id="boot">(.*?)<\/script>/s)![1]!;
    expect(boot).not.toMatch(/<|\u202e/); expect((JSON.parse(boot) as { data: Record<string, { battles: string }> }).data["/api/site/home"]!.battles).toBe(HOSTILE);
  });
  it("lets only its own inline scripts run", async () => {
    const { body, headers } = await visit(start(), "/"); const policy = String(headers["content-security-policy"]); const inline = [...String(body).matchAll(/<script>([\s\S]*?)<\/script>/g)].map(([, script]) => script!);
    expect(inline.length).toBe(2); for (const script of inline) expect(policy).toContain(`'sha256-${createHash("sha256").update(script).digest("base64")}'`);
    expect(policy.match(/script-src[^;]*/)![0]).not.toContain("unsafe-inline");
  });
  it("draws a shared page once and a visitor's own page for them alone", async () => {
    const app = start(); await visit(app, "/"); await visit(app, "/"); expect(site.home).toHaveBeenCalledTimes(1);
    const own = await visit(app, "/", { Cookie: `dr-me=${encodeURIComponent("PPP2.14.Ann")}` }); expect(String(own.body)).toContain("<main>#PPP2 knows");
    expect(String((await visit(app, "/")).body)).toContain("<main>nobody"); clock += 60_000; const before = site.home!.mock.calls.length; await visit(app, "/"); expect(site.home!.mock.calls.length).toBe(before + 1);
  });
  it("leaves a slow answer to the app and does not keep that page", async () => {
    site.home!.mockImplementationOnce(() => new Promise(() => undefined)); const app = start();
    expect(String((await visit(app, "/")).body)).toContain("nobody waits"); expect(String((await visit(app, "/")).body)).toContain("nobody knows");
  });
  it("still opens the app when a page cannot be drawn", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined); const { body, status } = await visit(start(), "/saved");
    expect(status).toBe(200); expect(String(body)).toContain('<div id="root"></div>'); expect(String(body)).toContain('<script type="module" crossorigin src="/assets/index-1.js">');
  });
  it("gives link previewers plain text, and never marks a draft as worth keeping", async () => {
    const app = start(); const bot = await visit(app, "/", { "User-Agent": "Twitterbot/1.0" }); expect(bot.headers["content-encoding"]).toBeUndefined(); expect(bot.headers["cache-control"]).toBe("private, no-cache");
    expect((await visit(app, "/draft/ABCD123")).headers["x-release"]).toBeUndefined();
  });
});

describe("the browser's own copy", () => {
  it("names the release and its files, and removes itself when switched off", async () => {
    const app = start(); const on = await visit(app, "/sw.js"); expect(on.headers["cache-control"]).toBe("no-store"); expect(String(on.body)).toContain("/assets/HomePage-1.js"); expect(String(on.body)).not.toContain("__");
    expect(String(on.body)).toContain(String((await visit(app, "/")).headers["x-release"]));
    writeFileSync(path.join(folder, "worker-off"), ""); expect(String((await visit(app, "/sw.js")).body)).toContain("unregister"); clock += 60_000; expect(String((await visit(app, "/")).body)).toContain('"worker":false');
  });
});

describe("what the server knows about a visitor", () => {
  it("reads only a real tag, a real level and a clean name", () => {
    const read = (text: string) => readVisitor(`a=b; dr-me=${encodeURIComponent(text)}`);
    expect(read("PPP2.14.Ann.B")).toEqual({ me: { tag: "#PPP2", name: "Ann.B" }, level: 14 }); expect(read("PPP2..")).toEqual({ me: { tag: "#PPP2", name: "#PPP2" }, level: null });
    expect(read("PPP2.99.Ann").level).toBeNull(); expect(read("<b>.1.x").me).toBeNull(); expect(readVisitor("dr-me=%E0%A4%A").me).toBeNull(); expect(readVisitor(undefined).me).toBeNull();
  });
  it("does not cause a lookup that is not allowed", () => {
    const service = site as unknown as SiteService; expect(answerFor("/api/players/PPP2", service, () => false)).toBeNull(); expect(site.player).not.toHaveBeenCalled();
    expect(answerFor("/api/players/PPP2", service, () => true)).not.toBeNull(); expect(answerFor("/api/arena/results/x", service, () => true)).toBeNull(); expect(answerFor("/api/players/PPP2/battles", service, () => true)).toBeNull();
  });
});

describe("packing", () => {
  it("packs answers and built files for browsers that can read them", async () => {
    const app = express(); app.use(packJson); app.get("/big", (_request, response) => { response.json({ text: "a".repeat(5000) }); }); app.get("/small", (_request, response) => { response.json({ ok: 1 }); }); app.get("/bad", () => { throw new SiteError(404, "NOT_FOUND", "no"); });
    const big = await visit(app, "/big"); expect(big.headers["content-encoding"]).toBe("br"); expect(JSON.parse(String(big.body))).toEqual({ text: "a".repeat(5000) }); expect(big.headers["content-type"]).toContain("application/json");
    expect((await visit(app, "/small")).headers["content-encoding"]).toBeUndefined(); expect((await visit(app, "/big", { "Accept-Encoding": "gzip" })).headers["content-encoding"]).toBeUndefined();
    const site = start(); await visit(site, "/assets/index-1.js"); await new Promise((done) => { setTimeout(done, 50); });
    const file = await visit(site, "/assets/index-1.js"); expect(file.headers["content-encoding"]).toBe("br"); expect(String(file.body)).toBe("app()"); expect(file.headers["cache-control"]).toContain("immutable"); expect(file.headers["content-type"]).toContain("javascript");
  });
});
