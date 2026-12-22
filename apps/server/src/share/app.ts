import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { ArenaCatalogResponse } from "@draft-royale/shared";
import { normalizeTag } from "@draft-royale/ledger";
import type { SiteService } from "../site/index.js";
import { within } from "./images.js";
import { cleanText } from "./text.js";

/** The visitor's own player, from a cookie the app sets: a public tag, the level they judge decks at and a name. Nothing secret, and nothing is unlocked by it. */
export interface Visitor { me: { tag: string; name: string } | null; level: number | null }
export function readVisitor(cookie: string | undefined): Visitor {
  const none = { me: null, level: null }; const sent = cookie?.match(/(?:^|;\s*)dr-me=([^;]{3,300})/)?.[1];
  if (!sent) return none;
  let text: string; try { text = decodeURIComponent(sent); } catch { return none; }
  const [bare = "", level = "", ...name] = text.split("."); const tag = normalizeTag(bare);
  return tag ? { me: { tag, name: cleanText(name.join(".")).slice(0, 40) || tag }, level: /^\d{1,2}$/.test(level) && Number(level) >= 1 && Number(level) <= 16 ? Number(level) : null } : none;
}

/** The answer the site API gives at an address, or null when it takes the API itself. */
export function answerFor(url: string, site: SiteService, mayLookUp: (tag: string, log?: boolean) => boolean): Promise<unknown> | null {
  const { pathname, searchParams } = new URL(url, "http://site"); const parts = pathname.split("/").slice(2).map((part) => decodeURIComponent(part));
  const [area, first = "", second, third] = parts; const target = Number(searchParams.get("target")) || undefined;
  if (area === "site") {
    if (first === "home" && parts.length === 2) return site.home();
    if (first === "deck" && third === "fixes" && parts.length === 4) { const own = searchParams.get("tag"); const known = own ? normalizeTag(own) : null; return own && !(known && mayLookUp(known)) ? null : site.fixes(second!, known ?? undefined); }
    if (parts.length !== 3) return null;
    return first === "decks" ? site.shelf(second!) : first === "deck" ? site.deck(second!) : null;
  }
  const tag = area === "players" ? normalizeTag(first) : null;
  if (!tag) return null;
  if (second === "vs") { const other = normalizeTag(third ?? ""); return other && mayLookUp(tag, true) && mayLookUp(other, true) ? site.versus(tag, other) : null; }
  if (parts.length > 3 || !mayLookUp(tag)) return null;
  if (!second) return site.player(tag);
  if (second === "decks") return site.playerDecks(tag, { shelf: searchParams.get("shelf") ?? undefined, target });
  if (second === "duel") return site.duel(tag, { target });
  if (second === "rivals") return site.rivals(tag);
  return null;
}

interface Pages { ready: Promise<void>; fileFor(path: string): string | null; render(boot: unknown): { html: string; wanted: string[] } }
/** The app's own pages, run here. The code gets an empty browser of its own, so nothing else in this process thinks it is in one. */
function loadPages(file: string): Pages | null {
  let source: string; try { source = readFileSync(file, "utf8"); } catch { return null; }
  const nothing = () => undefined; const events = { addEventListener: nothing, removeEventListener: nothing };
  const window = { ...events, history: { state: null, replaceState: nothing, pushState: nothing }, location: {}, scrollTo: nothing, matchMedia: () => ({ matches: false, ...events }) };
  const module = { exports: {} as Pages };
  new Function("module", "exports", "require", "window", "document", "localStorage", "sessionStorage", "navigator", "matchMedia", source)(module, module.exports, createRequire(file), window, undefined, undefined, undefined, {}, window.matchMedia);
  return module.exports;
}
interface Chunk { file: string; css?: string[]; imports?: string[]; src?: string; isEntry?: boolean; assets?: string[] }
const read = (file: string) => { try { return readFileSync(file, "utf8"); } catch { return null; } };
/** Safe inside a script element, and without the marks that turn text around. */
const inScript = (json: string) => json.replace(/[<\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, (mark) => `\\u${mark.charCodeAt(0).toString(16).padStart(4, "0")}`);
const hash = (script: string) => `'sha256-${createHash("sha256").update(script).digest("base64")}'`;
const ROUNDS = 4;
/** Of every second, how long drawing pages for single visitors may take. The rest is for draft rooms and everyone else. */
const DRAWING_MS = 500;

/** One build of the web app: its HTML, what each page loads, and the code that draws pages. */
export class AppShell {
  readonly release: string; /** Hashes of the scripts written into the HTML. */ readonly scripts: string[]; readonly files: string[];
  private readonly template: string; private readonly manifest: Record<string, Chunk>; private readonly styles = new Map<string, string>(); private readonly pages: Pages | null; private readonly ready: Promise<boolean>; private second = 0; private spent = 0; private failed = new Set<string>();
  constructor(private readonly webRoot: string) {
    this.template = read(path.join(webRoot, "index.html")) ?? ""; const manifest = read(path.join(webRoot, ".vite/manifest.json"));
    this.manifest = manifest ? JSON.parse(manifest) as Record<string, Chunk> : {};
    const server = path.join(`${webRoot.replace(/\/$/, "")}-server`, "pages.cjs");
    this.release = createHash("sha256").update(this.template).update(manifest ?? "").update(read(server) ?? "").update(read(path.join(webRoot, "sw.js")) ?? "").digest("hex").slice(0, 12);
    this.scripts = [...this.template.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(([, text]) => hash(text!));
    const entry = this.template.match(/<script type="module" crossorigin src="([^"]+)">/)?.[1];
    if (entry) this.scripts.push(hash(this.starter(entry)));
    let built: string[] = []; try { built = readdirSync(path.join(webRoot, "assets")); } catch { /* No build yet. */ }
    this.files = Object.keys(this.manifest).length ? [...built.filter((file) => /\.(js|css)$/.test(file) || /-latin-wght-normal-.*\.woff2$/.test(file)).map((file) => `/assets/${file}`), "/assets/royale/ui/supercell-latin.woff2"] : [];
    this.pages = this.files.length ? loadPages(server) : null;
    this.ready = this.pages?.ready.then(() => true, (error: unknown) => { console.error("Pages:", error); return false; }) ?? Promise.resolve(false);
  }

  /** The worker script for this release, or one that removes every trace of itself. */
  worker(on: boolean): string {
    const script = read(path.join(this.webRoot, "sw.js"));
    if (!on || !script || !this.files.length) return `self.addEventListener("install", () => self.skipWaiting());\nself.addEventListener("activate", (event) => event.waitUntil((async () => { for (const name of await caches.keys()) await caches.delete(name); await self.registration.unregister(); })()));\n`;
    return script.replace("__RELEASE__", this.release).replace('["__FILES__"]', JSON.stringify(this.files));
  }

  /** The card list is the same in every page, so it is written out once. */
  private cards: { of: ArenaCatalogResponse; json: string } | null = null;
  private cardsJson(of: ArenaCatalogResponse) { if (this.cards?.of !== of) this.cards = { of, json: inScript(JSON.stringify(of)) }; return this.cards.json; }
  private hasTime() { const second = Math.floor(performance.now() / 1000); if (second !== this.second) { this.second = second; this.spent = 0; } return this.spent < DRAWING_MS; }
  private starter(entry: string) { return `{let go=()=>{go=()=>{};import(${JSON.stringify(entry)})};requestAnimationFrame(()=>setTimeout(go));setTimeout(go,400)}`; }
  private css(file: string) { let text = this.styles.get(file); if (text === undefined) { text = read(path.join(this.webRoot, file)) ?? ""; this.styles.set(file, text); } return text; }
  /** Everything a page's module needs, itself included. */
  private reach(key: string, seen = new Set<string>()): Chunk[] {
    const chunk = this.manifest[key];
    if (!chunk || seen.has(key)) return [];
    seen.add(key);
    return [...(chunk.imports ?? []).flatMap((next) => this.reach(next, seen)), chunk];
  }

  /** The page with its content in it. What is not known within `wait` is left for the app to fetch. */
  async draw(page: { path: string; search: string; visitor: Visitor; at: number; wait: number; worker: boolean; catalog: ArenaCatalogResponse; answer: (url: string) => Promise<unknown> | null }): Promise<{ html: string; whole: boolean }> {
    const { visitor, catalog, at } = page; const data: Record<string, unknown> = {}; const asked = new Set<string>(); const until = performance.now() + page.wait; let body = ""; let whole = true;
    const boot = { path: page.path, search: page.search, release: this.release, at, me: visitor.me, level: visitor.level, worker: page.worker, catalog, data };
    // In a rush, pages for one person come as the plain app, which draws them itself. Pages for everyone are always drawn: that happens once.
    if (this.pages && await this.ready && (!visitor.me || this.hasTime())) {
      try {
        for (let round = 0; round < ROUNDS; round += 1) {
          const began = performance.now(); const { html, wanted } = this.pages.render(boot); body = html; this.spent += performance.now() - began;
          const next = wanted.filter((url) => !asked.has(url)); let found = false;
          await Promise.all(next.map(async (url) => {
            asked.add(url); let work: Promise<unknown> | null = null; try { work = page.answer(url); } catch { /* Left to the app. */ }
            if (!work) return;
            const value = await within(work, Math.max(1, until - performance.now())).catch(() => null);
            if (value) { data[url] = JSON.parse(JSON.stringify(value)); found = true; if ((value as { stale?: true }).stale) whole = false; } else whole = false;
          }));
          if (!found) break;
        }
      } catch (error) {
        // The app still opens; it draws the page itself.
        body = ""; const kind = this.pages.fileFor(page.path) ?? page.path;
        if (!this.failed.has(kind)) { this.failed.add(kind); console.error(`Drawing ${kind}:`, error); }
      }
    }
    return { html: this.compose(page.path, body, `{"catalog":${this.cardsJson(catalog)},${inScript(JSON.stringify({ ...boot, catalog: undefined })).slice(1)}`), whole };
  }

  private compose(pathname: string, body: string, boot: string): string {
    const file = this.pages?.fileFor(pathname); const chunks = file ? this.reach(`src/site/pages/${file}.tsx`) : []; const entry = this.reach("index.html");
    const sheets = [...new Set([...entry, ...chunks].flatMap((chunk) => chunk.css ?? []))]; const modules = [...new Set([...entry, ...chunks].map((chunk) => chunk.file))].filter((name) => !this.template.includes(`src="/${name}"`));
    // React puts picture preloads in front of the markup; they belong in the head.
    const early = body.match(/^(?:<link rel="preload"[^>]*>)+/)?.[0] ?? "";
    const font = [...new Set(entry.flatMap((chunk) => chunk.assets ?? []))].find((name) => /-latin-wght-normal-/.test(name));
    const head = [
      font ? `<link rel="preload" href="/${font}" as="font" type="font/woff2" crossorigin />` : "",
      // Written into the page, so the first paint waits for nothing. The switched-off links tell the loader these styles are here.
      ...sheets.map((sheet) => `<style>${this.css(sheet)}</style><link rel="stylesheet" href="/${sheet}" disabled />`),
      early, ...modules.map((name) => `<link rel="modulepreload" crossorigin href="/${name}" />`),
    ].join("");
    let html = this.template;
    if (sheets.length) html = html.replace(/\s*<link rel="stylesheet"[^>]*>/g, "").replace(/\s*<link rel="modulepreload"[^>]*>/g, "");
    if (body) {
      // With the content in place the app can start one frame later, so running it never holds back the first picture of the page.
      const start = html.match(/<script type="module" crossorigin src="([^"]+)"><\/script>/);
      if (start) html = html.replace(start[0], `<link rel="modulepreload" crossorigin href="${start[1]}" />`).replace(/<\/body>/i, () => `<script>${this.starter(start[1]!)}</script></body>`);
    }
    return html.replace(/<\/head>/i, () => `${head}</head>`).replace(/<div id="root"><\/div>/, () => `<div id="root">${body.slice(early.length)}</div>${this.files.length ? `<script type="application/json" id="boot">${boot}</script>` : ""}`);
  }
}
