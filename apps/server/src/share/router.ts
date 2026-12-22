import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants } from "node:zlib";
import express, { type NextFunction, type Request, type Response, type Router } from "express";
import type { ArenaCard, ArenaCatalogResponse, SiteDeck } from "@draft-royale/shared";
import { ART_PREFIX, cardAssetExists } from "../cards/art.js";
import { Budget, clientKey, type SiteService } from "../site/index.js";
import { answerFor, AppShell, readVisitor } from "./app.js";
import { contentPolicy } from "./delivery.js";
import { Drafts } from "./drafts.js";
import { imageFor, Images, within, type ImagesOptions } from "./images.js";
import { genericMeta, injectMeta, pageMeta, type PageDeps } from "./pages.js";
import { Renderer } from "./renderer.js";
import { Scenes } from "./scenes.js";

export interface ShareOptions extends ImagesOptions {
  site: SiteService; catalog: readonly ArenaCard[]; root: string; webRoot: string; arenaDatabase: string | null; origin?: string;
  /** Folder with the card pictures downloaded since the release. */ cardArt?: string;
  /** New images one address may cause per minute, and new player lookups per minute. */
  limits?: { images: number; lookups: number };
  /** How long a link preview may wait for a player. */ previewMs?: number;
  /** The card list pages are drawn with; the one above has the pictures for share images. */ pageCatalog?: ArenaCatalogResponse;
  /** Creating this file switches off the copy browsers keep, without a restart. */ workerOff?: string;
}
const PREVIEWERS = /bot\b|bot[/;]|crawl|spider|facebookexternalhit|facebot|preview|embed|whatsapp|telegram|slack|discord|pinterest|linkedin|skype|vkshare|iframely|mastodon|bluesky|cardyb|snapchat|google-inspectiontool/i;
export const isPreviewer = (agent: string | undefined) => PREVIEWERS.test(agent ?? "");

const pack = promisify(brotliCompress); const SHARED_MS = 30_000;
interface Page { status: number; text: string; packed: Buffer; at: number; shared: boolean }

/** Link previews, share images and the app's own HTML. */
export function createShare(options: ShareOptions) {
  const now = options.now ?? Date.now; const origin = (options.origin ?? "https://draft-royale.com").replace(/\/$/, ""); const { site } = options;
  // Only what exists is remembered: a picture that is missing now may be downloaded later.
  const art = new Set<string>();
  const hasArt = (file: string) => { if (art.has(file)) return true; const found = cardAssetExists(options.root, options.cardArt, file.replace(/^cards\//, ART_PREFIX)); if (found) art.add(file); return found; };
  const scenes = new Scenes(options.catalog, hasArt, now); const drafts = new Drafts(options.arenaDatabase);
  const images = new Images(async () => scenes.home(await within(site.home(), 3000).catch(() => null)), { spare: path.join(options.webRoot, "apple-touch-icon.png"), ...options, renderer: options.renderer ?? new Renderer({ cardArt: options.cardArt, format: "jpeg" }) });
  const newImages = new Budget([{ count: options.limits?.images ?? 60, windowMs: 60_000 }], now); const lookups = new Budget([{ count: 15, windowMs: 10_000 }, { count: options.limits?.lookups ?? 40, windowMs: 60_000 }, { count: (options.limits?.lookups ?? 40) * 10, windowMs: 3_600_000 }], now);
  const allowed = (budget: Budget, request: Request) => { const key = clientKey(request.ip); return (!options.limits && (key === "127.0.0.1" || key === "0:0:0:0::/64")) || budget.spend(key) === 0; };
  const depsFor = (request: Request): PageDeps => ({ site, scenes, drafts, mayLookUp: (tag, log) => (log ? site.isLogFresh(tag) : site.isFresh(tag)) || allowed(lookups, request) || site.isKnown(tag) });

  const router: Router = express.Router();
  router.use("/og", (request, response, next) => {
    const wanted = request.path.slice(1).match(/^(.{1,200})\.(?:jpg|png)$/)?.[1];
    if (!wanted) { response.status(404).type("text").send("Not found"); return; }
    let image: ReturnType<typeof imageFor> = null;
    if (wanted !== "home") { try { image = imageFor(decodeURIComponent(wanted), depsFor(request)); } catch { image = null; } if (image && !images.has(image.key) && !allowed(newImages, request)) image = null; }
    (wanted === "home" ? images.fallback() : images.get(image)).then(({ image: picture, maxAge }) => {
      response.setHeader("Cache-Control", `public, max-age=${maxAge}`); response.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
      // Links shared before the pictures became JPEGs still end in .png.
      response.type(picture[0] === 0x89 ? "png" : "jpeg").send(picture);
    }).catch(next);
  });

  router.get("/robots.txt", (_request, response) => {
    // Preview bots may open anything people share. Search engines stay on the pages that do not cost a lookup per visit.
    response.setHeader("Cache-Control", "public, max-age=3600");
    response.type("text").send([`User-agent: *`, "Disallow: /api/", "Disallow: /p/", "Disallow: /vs/", "Disallow: /me", "Disallow: /saved", "Disallow: /draft/", "", ...["Twitterbot", "facebookexternalhit", "Facebot", "Discordbot", "Slackbot", "Slackbot-LinkExpanding", "TelegramBot", "WhatsApp", "LinkedInBot", "redditbot"].map((name) => `User-agent: ${name}`), "Disallow: /api/", "", `Sitemap: ${origin}/sitemap.xml`, ""].join("\n"));
  });

  let sitemap: { xml: string; until: number } | null = null;
  router.get("/sitemap.xml", (_request, response, next) => {
    (async () => {
      if (sitemap && sitemap.until > now()) return sitemap.xml;
      const { shelves } = await within(site.home(), 5000); const decks = new Map<string, SiteDeck>();
      for (const shelf of shelves) for (const deck of (await site.shelf(shelf.key)).decks.slice(0, 40)) decks.set(deck.key, deck);
      const day = new Date(now()).toISOString().slice(0, 10);
      const url = (at: string, changes?: string) => `<url><loc>${origin}${at}</loc><lastmod>${day}</lastmod>${changes ? `<changefreq>${changes}</changefreq>` : ""}</url>`;
      const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${[url("/", "daily"), url("/decks", "daily"), ...shelves.map((shelf) => url(`/decks/${encodeURIComponent(shelf.key)}`, "daily")), ...["/draft", "/roulette", "/build"].map((at) => url(at)), ...[...decks.keys()].map((key) => url(`/deck/${key}`, "daily"))].join("\n")}\n</urlset>\n`;
      sitemap = { xml, until: now() + 3_600_000 };
      return xml;
    })().then((xml) => { response.setHeader("Cache-Control", "public, max-age=3600"); response.type("application/xml").send(xml); }).catch(next);
  });

  const shell = new AppShell(options.webRoot); const policy = contentPolicy(shell.scripts); let pageCatalog: ArenaCatalogResponse = options.pageCatalog ?? { version: "", updatedAt: "", cards: [...options.catalog] };
  const workerOn = () => process.env.DRAFT_ROYALE_WORKER !== "off" && !(options.workerOff && existsSync(options.workerOff));
  router.get("/sw.js", (_request, response) => { response.setHeader("Cache-Control", "no-store"); response.type("text/javascript").send(shell.worker(workerOn())); });

  /** Pages that look the same to everyone are drawn once and handed out for a while. */
  const drawn = new Map<string, { until: number; page: Promise<Page> }>();
  /** Every page address gets the app, with its own title and preview, an honest status and the content already in it. */
  const pages = async (request: Request, response: Response, next: NextFunction) => {
    if (request.method !== "GET" && request.method !== "HEAD") { next(); return; }
    if (/\.[^/]*$/.test(request.path)) { response.status(404).setHeader("Cache-Control", "public, max-age=60"); response.type("text").send("Not found"); return; }
    const agent = request.get("user-agent"); const previewer = isPreviewer(agent); const deps = depsFor(request); const search = request.originalUrl.match(/\?.*$/)?.[0] ?? "";
    const visitor = readVisitor(request.get("cookie")); const at = now(); const known = visitor.me || search || previewer ? undefined : drawn.get(request.path);
    let made = known && known.until > at ? known.page : null;
    if (!made) {
      // People do not wait for a player the app will ask for anyway, but starting the lookup now has it ready when it does.
      const wait = previewer ? options.previewMs ?? 2500 : 60;
      made = (async (): Promise<Page> => {
        const looked = pageMeta(request.path, deps); looked.catch(() => undefined);
        const drawing = shell.draw({ path: request.path, search: search.slice(0, 400), visitor, at, wait, worker: workerOn(), catalog: pageCatalog, answer: (url) => answerFor(url, site, deps.mayLookUp) });
        const [meta, { html, whole }] = await Promise.all([within(looked, wait).catch(() => genericMeta(request.path)), drawing]);
        const text = injectMeta(html || await readFile(path.join(options.webRoot, "index.html"), "utf8"), meta, origin, new Date(at).toISOString().slice(0, 10));
        const shared = !visitor.me && !search && whole;
        return { status: meta.status, text, at, shared, packed: await pack(text, { params: { [constants.BROTLI_PARAM_QUALITY]: shared ? 7 : 5, [constants.BROTLI_PARAM_SIZE_HINT]: Buffer.byteLength(text) } }) };
      })();
      if (!visitor.me && !search && !previewer) {
        const entry = { until: at + SHARED_MS, page: made }; drawn.delete(request.path); drawn.set(request.path, entry); if (drawn.size > 300) drawn.delete(drawn.keys().next().value!);
        const drop = () => { if (drawn.get(request.path) === entry) drawn.delete(request.path); };
        made.then((page) => { if (!page.shared) drop(); }, drop);
      }
    }
    const page = await made;
    response.status(page.status).setHeader("Content-Security-Policy", policy); response.vary("Accept-Encoding"); response.vary("Cookie");
    // The browser's own copy is only for public pages; an invite or a draft is never kept.
    if (page.status === 200 && !/^\/draft\/./.test(request.path)) { response.setHeader("X-Release", shell.release); response.setHeader("X-Drawn", String(page.at)); }
    // Packed here at once. `no-transform` keeps Cloudflare from unpacking it to add a script the policy forbids; link previewers, which may not read Brotli, get plain text.
    const packed = !previewer && /Mozilla\/5/.test(agent ?? "") && Boolean(request.acceptsEncodings("br"));
    response.setHeader("Cache-Control", packed ? "private, no-cache, no-transform" : "private, no-cache"); response.type("html");
    if (packed) response.setHeader("Content-Encoding", "br");
    response.send(packed ? page.packed : page.text);
  };
  /** Draws the picture that stands in for others, before anyone needs it. */
  const prepare = () => images.fallback().then(() => undefined, (error: unknown) => console.error("Share image:", error instanceof Error ? error.message : error));
  return { router, pages, prepare, updateCatalog: (cards: readonly ArenaCard[], small?: ArenaCatalogResponse) => { scenes.setCatalog(cards); pageCatalog = small ?? { ...pageCatalog, cards: [...cards] }; drawn.clear(); }, close() { images.close(); drafts.close(); } };
}
