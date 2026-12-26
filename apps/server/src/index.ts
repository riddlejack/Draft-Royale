import express, { type ErrorRequestHandler } from "express";
import { readFileSync, mkdirSync, existsSync } from "node:fs";
import path from "node:path";
import type { ArenaCatalogResponse } from "@draft-royale/shared";
import { ClashApi } from "@draft-royale/ledger";
import { createArenaApp } from "./arena/index.js";
import { CardKeeper } from "./cards/index.js";
import { repoRoot, serverPort } from "./config.js";
import { createAssets, createShare, packJson, securityHeaders, sizedCatalogs } from "./share/index.js";
import { createSiteRouter, createSiteService } from "./site/index.js";

const trackerEnvPath = process.env.DRAFT_ROYALE_TRACKER_ENV_PATH
  ? path.resolve(process.env.DRAFT_ROYALE_TRACKER_ENV_PATH)
  : path.join(repoRoot, "data/private/tracker.env");
if (existsSync(trackerEnvPath)) process.loadEnvFile(trackerEnvPath);

const databasePath = process.env.ARENA_DATABASE_PATH ?? path.join(repoRoot, "data/private/arena.sqlite");
mkdirSync(path.dirname(databasePath), { recursive: true });
const apiToken = process.env.CLASH_ROYALE_API_TOKEN;
const cards = new CardKeeper({
  bundled: JSON.parse(readFileSync(path.join(repoRoot, "data/catalog/arena-catalog.json"), "utf8")) as ArenaCatalogResponse,
  root: repoRoot, folder: path.resolve(process.env.DRAFT_ROYALE_CARD_CACHE || path.join(path.dirname(databasePath), "cards")),
  api: apiToken ? new ClashApi({ token: apiToken, baseUrl: process.env.CLASH_ROYALE_API_BASE_URL, perSecond: 1 }) : null,
});
let { full: catalog, small: pageCatalog } = sizedCatalogs(repoRoot, cards.catalog, cards.art);
const arenaApp = createArenaApp({ catalog: catalog.cards, catalogVersion: catalog.version, catalogUpdatedAt: catalog.updatedAt, databasePath });
const siteService = createSiteService({
  catalog: catalog.cards, root: repoRoot, ledger: process.env.DRAFT_ROYALE_LEDGER_PATH ?? path.join(path.dirname(databasePath), "ledger.sqlite"),
  apiToken, apiBaseUrl: process.env.CLASH_ROYALE_API_BASE_URL, profiles: path.join(path.dirname(databasePath), "profiles.sqlite"),
  hiddenTags: (process.env.DRAFT_ROYALE_HIDDEN_TAGS ?? "").split(","),
});
const app = express();
const trustLoopbackProxy = (address: string) => address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
// The packaged tunnel connects over loopback. Never trust forwarded client IPs from a non-local peer.
app.set("trust proxy", trustLoopbackProxy);
arenaApp.set("trust proxy", trustLoopbackProxy);
const webRoot = process.env.DRAFT_ROYALE_WEB_ROOT ?? path.join(repoRoot, "apps/web/dist");
app.disable("x-powered-by");
arenaApp.disable("x-powered-by");
const share = createShare({ site: siteService, catalog: catalog.cards, root: repoRoot, webRoot, arenaDatabase: databasePath, origin: process.env.DRAFT_ROYALE_ORIGIN, cardArt: cards.art, pageCatalog, workerOff: path.join(path.dirname(databasePath), "worker-off") });
cards.onChange((next) => {
  ({ full: catalog, small: pageCatalog } = sizedCatalogs(repoRoot, next, cards.art));
  arenaApp.locals.updateCatalog(catalog); siteService.updateCatalog(catalog.cards); share.updateCatalog(catalog.cards, pageCatalog);
});
app.use(securityHeaders);
app.use(["/api/site", "/api/players", "/api/arena/catalog"], packJson);
// Pages show dozens of cards at once and get small pictures. Draft rooms keep their own catalog, with full-size ones.
app.get("/api/arena/catalog", (_request, response) => { response.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=86400"); response.json(pageCatalog); });
app.use(share.router);
app.use(createSiteRouter(siteService));
app.use(arenaApp);
app.get("/health", (_request, response) => response.json({ status: "ok", catalogVersion: catalog.version }));
app.use("/api", (_request, response) => response.status(404).json({ error: "Unknown endpoint", code: "NOT_FOUND" }));
app.use(createAssets({ root: repoRoot, webRoot, cardArt: cards.art }));
app.use(share.pages);
app.use((_request, response) => response.status(404).json({ error: "Unknown endpoint", code: "NOT_FOUND" }));
const handleError: ErrorRequestHandler = (error: { status?: number }, _request, response, _next) => {
  const status = error.status === 413 ? 413 : error.status === 400 ? 400 : 500;
  response.status(status).json({ error: status === 413 ? "Request is too large" : status === 400 ? "Invalid request" : "Unable to process the request", code: "REQUEST_ERROR" });
};
app.use(handleError);
const server = app.listen(serverPort, process.env.HOST ?? "127.0.0.1", () => {
  console.log(`Draft Royale listening on http://localhost:${serverPort}`);
  cards.start(); void share.prepare();
});
const shutdown = () => {
  cards.close();
  share.close();
  siteService.close();
  arenaApp.locals.arenaService.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
