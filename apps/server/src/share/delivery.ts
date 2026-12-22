import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { brotliCompress, brotliCompressSync, constants } from "node:zlib";
import express, { type RequestHandler, type Response, type Router } from "express";
import type { ArenaCatalogResponse } from "@draft-royale/shared";
import { cardAssetExists } from "../cards/art.js";

const google = "https://accounts.google.com/gsi";
/** Scripts written into the HTML are named by their hash; nothing else inline may run. */
export const contentPolicy = (scripts: readonly string[] = []) => [
  "default-src 'self'", ["script-src 'self'", ...scripts, `${google}/client`].join(" "), `style-src 'self' 'unsafe-inline' ${google}/style`, "img-src 'self' data: blob:", "font-src 'self' data:",
  `connect-src 'self' ${google}/`, `frame-src ${google}/`, "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
].join("; ");
const policy = contentPolicy();

export const securityHeaders: RequestHandler = (_request, response, next) => {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
  response.setHeader("Strict-Transport-Security", "max-age=31536000");
  response.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  response.setHeader("Content-Security-Policy", policy);
  next();
};

/** The catalog with full-size WebP art, for drafts, and with the 200-pixel art that pages full of cards load. Art downloaded since the release is PNG at both sizes. */
export function sizedCatalogs(root: string, catalog: ArenaCatalogResponse, cardArt?: string): { full: ArenaCatalogResponse; small: ArenaCatalogResponse } {
  const pick = (choices: (asset: string) => string[]): ArenaCatalogResponse => ({ ...catalog, cards: catalog.cards.map((card) => ({ ...card, forms: card.forms.map((form) => ({ ...form, asset: choices(form.asset).find((asset) => cardAssetExists(root, cardArt, asset)) ?? form.asset })) })) });
  const webp = (asset: string) => asset.replace(/\.png$/, ".webp");
  return { full: pick((asset) => [webp(asset)]), small: pick((asset) => [webp(asset).replace("/cards/", "/cards/s/"), asset.replace("/cards/", "/cards/s/"), webp(asset)]) };
}

/** The same lists go out again and again, so the last few stay packed. */
const recent = new Map<string, Buffer>();
/** Sends JSON packed. The connection from this machine to the visitor's nearest Cloudflare server is the slow one, and Cloudflare only packs after it. */
export const packJson: RequestHandler = (request, response, next) => {
  if (!request.acceptsEncodings("br")) { next(); return; }
  response.json = (value: unknown) => {
    const text = JSON.stringify(value) ?? "null"; response.vary("Accept-Encoding"); response.type("json");
    if (text.length < 1200) return response.send(text);
    response.setHeader("Content-Encoding", "br");
    let packed = recent.get(text);
    if (!packed) {
      packed = brotliCompressSync(text, { params: { [constants.BROTLI_PARAM_QUALITY]: 4, [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT, [constants.BROTLI_PARAM_SIZE_HINT]: text.length } });
      recent.set(text, packed); if (recent.size > 40) recent.delete(recent.keys().next().value!);
    }
    return response.send(packed);
  };
  next();
};

const DAY = 86_400;
const pack = promisify(brotliCompress);
/** The built scripts and styles, packed as small as they go and kept in memory. Until a file is ready it is sent as it is. */
function packFiles(folder: string): ReadonlyMap<string, Buffer> {
  const packed = new Map<string, Buffer>(); let names: string[] = []; try { names = readdirSync(folder).filter((name) => /\.(js|css)$/.test(name)); } catch { /* No build yet. */ }
  void (async () => { for (const name of names) packed.set(`/${name}`, await pack(readFileSync(path.join(folder, name)), { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } })); })().catch((error: unknown) => console.error("Packing:", error));
  return packed;
}
export interface AssetOptions { root: string; webRoot: string; /** Folder with the card pictures downloaded since the release. */ cardArt?: string }
export function createAssets({ root, webRoot, cardArt }: AssetOptions): Router {
  const router = express.Router(); const royale = path.join(root, "public/assets/royale"); const pictures = new Map<string, boolean>();
  // A path that cannot be decoded is no file; it goes on to the page that says so.
  router.use((request, _response, next) => { try { decodeURIComponent(request.path); next(); } catch { next("router"); } });
  // Some pages ask for the PNG originals, which are eight times the size of the WebP copies beside them.
  router.use("/assets/royale", (request, response, next) => {
    if (!/^\/(cards|ui)\/[\w-]+\.png$/.test(request.path) || !/image\/webp/.test(request.get("accept") ?? "")) { next(); return; }
    const webp = request.path.replace(/\.png$/, ".webp"); let known = pictures.get(webp);
    if (known === undefined) { known = existsSync(path.join(royale, webp)); if (pictures.size < 1000) pictures.set(webp, known); }
    if (!known) { next(); return; }
    response.vary("Accept"); request.url = webp; next();
  });
  const kept = { index: false as const, redirect: false, setHeaders: (response: Response) => { response.setHeader("Cache-Control", `public, max-age=${30 * DAY}, stale-while-revalidate=${30 * DAY}`); } };
  router.use("/assets/royale", express.static(royale, kept));
  if (cardArt) router.use("/assets/royale/cards", express.static(cardArt, kept));
  // The tiniest size exists for the cards of the release; newer ones have the next size up.
  router.get("/assets/royale/cards/t/:name", (request, response, next) => { const name = String(request.params.name).replace(/\.webp$/, ""); if (cardArt && /^[\w-]+$/.test(name) && existsSync(path.join(cardArt, "s", `${name}.png`))) response.sendFile(path.join(cardArt, "s", `${name}.png`)); else next(); });
  router.use("/assets/royale", missing);
  // Built files carry a hash in their name, so a new version is always a new address.
  const packed = packFiles(path.join(webRoot, "assets"));
  router.get("/assets/:file", (request, response, next) => {
    const file = packed.get(request.path.slice("/assets".length));
    if (!file || !request.acceptsEncodings("br")) { next(); return; }
    response.vary("Accept-Encoding"); response.setHeader("Cache-Control", `public, max-age=${365 * DAY}, immutable`); response.setHeader("Content-Encoding", "br");
    response.type(path.extname(request.path)).send(file);
  });
  router.use("/assets", express.static(path.join(webRoot, "assets"), { index: false, redirect: false, immutable: true, maxAge: "1y" }), missing);
  router.use(express.static(webRoot, { index: false, redirect: false, maxAge: "1d", setHeaders: (response, file) => { if (file.endsWith(".html")) response.setHeader("Cache-Control", "no-cache"); if (file.endsWith(".webmanifest")) response.type("application/manifest+json"); } }));
  return router;
}
const missing: RequestHandler = (_request, response) => { response.status(404).setHeader("Cache-Control", "public, max-age=60"); response.type("text").send("Not found"); };
