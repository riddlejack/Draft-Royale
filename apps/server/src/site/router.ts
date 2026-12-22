import express, { type NextFunction, type Request, type RequestHandler, type Response, type Router } from "express";
import { normalizeTag } from "@draft-royale/ledger";
import { SiteError, type SiteService } from "./service.js";

/** One address for a household: whole IPv4 addresses, and the /64 that an IPv6 connection owns. */
export function clientKey(ip: string | undefined): string {
  const address = (ip ?? "").replace(/^::ffff:(?=\d+\.)/i, "").replace(/%.*$/, "");
  if (!address.includes(":")) return address;
  const [head = "", tail] = address.toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const full = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return `${full.slice(0, 4).map((part) => part.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/** Counts requests in fixed windows and never remembers more than a few thousand addresses. */
export class Budget {
  private readonly used = new Map<string, { count: number; resetsAt: number }>();
  constructor(private readonly limits: readonly { count: number; windowMs: number }[], private readonly now: () => number = Date.now) {}
  /** Seconds to wait, or zero when the request may go ahead. */
  spend(key: string, cost = 1): number {
    const at = this.now();
    if (this.used.size > 8000) { for (const [name, entry] of this.used) if (entry.resetsAt <= at) this.used.delete(name); while (this.used.size > 8000) this.used.delete(this.used.keys().next().value!); }
    let wait = 0;
    for (const { count, windowMs } of this.limits) {
      const name = `${windowMs}:${key}`;
      let entry = this.used.get(name);
      if (!entry || entry.resetsAt <= at) this.used.set(name, entry = { count: 0, resetsAt: at + windowMs });
      entry.count += cost;
      if (entry.count > count) wait = Math.max(wait, Math.ceil((entry.resetsAt - at) / 1000));
    }
    return wait;
  }
}

export interface SiteRouterOptions { now?: () => number; /** New players one address may open per minute and per hour. */ lookups?: [minute: number, hour: number]; searches?: number }

export function createSiteRouter(service: SiteService, options: SiteRouterOptions = {}): Router {
  const router = express.Router();
  const [minute, hour] = options.lookups ?? [40, 400];
  // The first limit keeps one address from filling the queue everyone else waits in.
  const lookups = new Budget([{ count: Math.min(minute, 15), windowMs: 10_000 }, { count: minute, windowMs: 60_000 }, { count: hour, windowMs: 3_600_000 }], options.now);
  const searches = new Budget([{ count: options.searches ?? 90, windowMs: 60_000 }], options.now);
  const reads = new Budget([{ count: 600, windowMs: 60_000 }], options.now);
  const local = (key: string) => key === "127.0.0.1" || key === "0:0:0:0::/64";
  const spend = (budget: Budget, request: Request, response: Response, cost = 1) => {
    const key = clientKey(request.ip);
    // Behind the tunnel every visitor has a public address; loopback is this machine's own tools.
    if (local(key) && !options.lookups) return;
    const wait = budget.spend(key, cost);
    if (wait) { response.setHeader("Retry-After", String(wait)); throw new SiteError(429, "RATE_LIMITED", `Too many lookups. Try again in ${wait > 90 ? `${Math.ceil(wait / 60)} minutes` : `${wait} seconds`}.`); }
  };
  const answer = (cache: string, work: (request: Request, response: Response) => Promise<unknown>): RequestHandler => (request, response, next) => {
    Promise.resolve().then(() => { spend(reads, request, response); return work(request, response); }).then((value) => { response.setHeader("Cache-Control", (value as { stale?: true }).stale ? "no-store" : cache); response.json(value); }).catch(next);
  };
  const SHARED = "public, max-age=60, s-maxage=300";
  const OWN = "private, max-age=15";
  const param = (request: Request, name: string) => String(request.params[name] ?? "");
  const query = (request: Request, name: string) => { const value = request.query[name]; return typeof value === "string" && value ? value.slice(0, 80) : undefined; };
  const level = (request: Request) => { const value = Number(query(request, "target")); return Number.isFinite(value) && value > 0 ? value : undefined; };
  /**
   * Only a player nobody has opened in the last minute or so costs a request to the game. Past the limit, someone on record
   * still has a page.
   */
  const charge = (tag: string | null, request: Request, response: Response, log = false) => {
    if (!tag || (log ? service.isLogFresh(tag) : service.isFresh(tag))) return;
    try { spend(lookups, request, response); } catch (error) { if (!service.isKnown(tag)) throw error; response.removeHeader("Retry-After"); }
  };
  const lookup = (request: Request, response: Response, name = "tag", log = false) => { charge(normalizeTag(param(request, name)), request, response, log); return param(request, name); };

  router.get("/api/site/home", answer(SHARED, () => service.home()));
  router.get("/api/site/decks/:shelf", answer(SHARED, (request) => service.shelf(param(request, "shelf"), query(request, "all") === "1")));
  router.get("/api/site/deck/:key", answer(SHARED, (request) => service.deck(param(request, "key"))));
  router.get("/api/site/deck/:key/fixes", (request, response, next) => {
    const tag = query(request, "tag");
    answer(tag ? OWN : SHARED, async () => {
      const known = tag ? normalizeTag(tag) : null; charge(known, request, response);
      if (known && query(request, "wait")) await service.settle([known]);
      return service.fixes(param(request, "key"), tag);
    })(request, response, next);
  });
  router.get("/api/players/search", answer(OWN, async (request, response) => {
    spend(searches, request, response);
    const text = query(request, "q") ?? "";
    // A tag that is not on record goes to the game, so it counts as a lookup too.
    if (service.searchesFor(text)) spend(lookups, request, response);
    return { players: await service.search(text) };
  }));
  /** `?wait=1` answers once the refresh that a stale answer started is done. */
  const settled = (names: readonly string[], logsOnly = false): RequestHandler => (request, response, next) => {
    if (!query(request, "wait")) { next(); return; }
    const tags = names.flatMap((name) => normalizeTag(param(request, name)) ?? []);
    Promise.resolve().then(() => { spend(reads, request, response); names.forEach((name) => lookup(request, response, name, logsOnly)); return service.settle(tags, logsOnly); }).then(() => next(), next);
  };
  router.get("/api/players/:a/vs/:b", settled(["a", "b"], true)); router.get(["/api/players/:tag", "/api/players/:tag/:page"], settled(["tag"]));
  router.get("/api/players/:tag", answer(OWN, (request, response) => service.player(lookup(request, response))));
  router.get("/api/players/:tag/decks", answer(OWN, (request, response) => service.playerDecks(lookup(request, response), { shelf: query(request, "shelf"), target: level(request) })));
  router.get("/api/players/:tag/duel", answer(OWN, (request, response) => service.duel(lookup(request, response), { target: level(request) })));
  router.get("/api/players/:tag/battles", answer(OWN, (request, response) => service.battles(lookup(request, response), { before: query(request, "before"), mode: query(request, "mode"), vs: query(request, "vs") })));
  router.get("/api/players/:tag/rivals", answer(OWN, (request, response) => service.rivals(lookup(request, response))));
  router.get("/api/players/:a/vs/:b", answer(OWN, (request, response) => service.versus(lookup(request, response, "a", true), lookup(request, response, "b", true))));

  router.use((error: unknown, _request: Request, response: Response, next: NextFunction) => {
    if (response.headersSent) { next(error); return; }
    response.setHeader("Cache-Control", "no-store");
    if (error instanceof SiteError) { response.status(error.status).json({ error: error.message, code: error.code }); return; }
    if (error instanceof URIError) { response.status(400).json({ error: "That address is not valid.", code: "BAD_REQUEST" }); return; }
    console.error("Site API:", error);
    response.status(500).json({ error: "Something went wrong. Try again.", code: "INTERNAL_ERROR" });
  });
  return router;
}
