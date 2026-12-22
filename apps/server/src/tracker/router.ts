import { createHash } from "node:crypto";
import express, { type NextFunction, type Request, type RequestHandler, type Response, type Router } from "express";
import { createRateLimiter, ipKey, rateLimitBy } from "../rate-limit.js";
import type { AuthenticatedSocialProfile, SocialService } from "../social/service.js";
import { SocialError } from "../social/service.js";
import type { TrackerService } from "./service.js";
import { TrackerError } from "./service.js";

const bearerToken = (request: Request) => {
  const match = request.header("authorization")?.match(/^Bearer\s+(.+)$/i);
  if (!match?.[1]?.trim()) throw new TrackerError(401, "Sign in to view game history", "UNAUTHORIZED");
  return match[1].trim();
};

const visibleProfiles = (auth: AuthenticatedSocialProfile, social: SocialService) => {
  const socialState = social.getState(auth);
  return new Set([auth.profile.id, ...socialState.friends.map((friend) => friend.id)]);
};

const queryText = (value: unknown) => typeof value === "string" && value.length <= 100 ? value : undefined;
const queryFlag = (value: unknown) => value === "1" || value === "true";
// A silently ignored offset would put every hour and weekday bucket in the wrong place, so a bad one is rejected.
const queryTzOffset = (value: unknown) => {
  if (value === undefined) return undefined;
  const offset = typeof value === "string" && /^-?\d{1,3}$/.test(value) ? Number(value) : Number.NaN;
  if (!(Math.abs(offset) <= 840)) throw new TrackerError(400, "tzOffsetMinutes must be an integer from -840 to 840", "INVALID_INPUT");
  return offset;
};

export const createTrackerRouter = (tracker: TrackerService, social: SocialService): Router => {
  const router = express.Router();
  // The signed-in limit is per session; the wider one per connection stops made-up tokens from dodging it.
  const sessionBudget = rateLimitBy(createRateLimiter({ maximum: 100, windowMs: 10_000 }), (request) => {
    const bearer = request.header("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
    return [bearer ? `auth:${createHash("sha256").update(bearer).digest("hex")}` : `ip:${ipKey(request.ip)}`];
  }, "Too many tracker requests");
  const connectionBudget = rateLimitBy(createRateLimiter({ maximum: 400, windowMs: 10_000 }), (request) => [ipKey(request.ip)], "Too many tracker requests");
  const authenticated = (handler: (auth: AuthenticatedSocialProfile, scope: ReadonlySet<string>, request: Request, response: Response) => unknown): RequestHandler =>
    (request, response, next) => {
      try {
        const auth = social.authenticate(bearerToken(request));
        Promise.resolve(handler(auth, visibleProfiles(auth, social), request, response)).catch(next);
      } catch (error) { next(error); }
    };

  router.use("/api/tracker", (_request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Vary", "Authorization");
    next();
  }, connectionBudget, sessionBudget);

  router.get("/api/tracker/status", authenticated((_auth, scope, _request, response) => response.json({ status: tracker.getStatus(scope) })));
  router.get("/api/tracker/summary", authenticated((auth, scope, request, response) => response.json({ summary: tracker.getSummary({
    actorProfileId: auth.profile.id,
    visibleProfileIds: scope,
    filters: {
      playerTag: queryText(request.query.playerTag),
      opponentTag: queryText(request.query.opponentTag),
      relationship: queryText(request.query.relationship) as "all" | "versus" | "alongside" | undefined,
      mode: queryText(request.query.mode),
      dateFrom: queryText(request.query.dateFrom),
      dateTo: queryText(request.query.dateTo),
    },
  }) })));
  router.get("/api/tracker/decks", authenticated((auth, scope, request, response) => response.json({ deckLog: tracker.getDeckLog({ actorProfileId: auth.profile.id, visibleProfileIds: scope, playerTag: queryText(request.query.playerTag) }) })));
  router.get("/api/tracker/insights", authenticated((auth, scope, request, response) => response.json({ insights: tracker.getInsights({
    actorProfileId: auth.profile.id,
    visibleProfileIds: scope,
    filters: {
      playerTag: queryText(request.query.playerTag),
      rivalTag: queryText(request.query.rivalTag),
      mode: queryText(request.query.mode),
      dateFrom: queryText(request.query.dateFrom),
      dateTo: queryText(request.query.dateTo),
      includeAssigned: queryFlag(request.query.includeAssigned),
      tzOffsetMinutes: queryTzOffset(request.query.tzOffsetMinutes),
    },
  }) })));
  router.get("/api/tracker/card-stats", authenticated((auth, scope, request, response) => response.json({ cardStats: tracker.getCardStats({ actorProfileId: auth.profile.id, visibleProfileIds: scope, playerTag: queryText(request.query.playerTag) }) })));
  router.get("/api/tracker/deck-record", authenticated((auth, scope, request, response) => response.json({ deckRecord: tracker.getDeckRecord({ actorProfileId: auth.profile.id, visibleProfileIds: scope, playerTag: queryText(request.query.playerTag), cards: queryText(request.query.cards) }) })));
  router.get("/api/tracker/battle-count-audit", authenticated((_auth, scope, request, response) => response.json({ audit: tracker.getBattleCountAudit(scope, queryText(request.query.playerTag)) })));
  router.post("/api/tracker/sync", authenticated(async (auth, scope, request, response) =>
    response.status(202).json({ status: await tracker.requestSync(auth.profile.id, scope, request.body?.playerTag) })));
  router.post("/api/tracker/manual", authenticated((auth, scope, request, response) =>
    response.status(201).json(tracker.addManualResult(auth.profile.id, scope, request.body ?? {}))));
  router.post("/api/tracker/manual/:id/undo", authenticated((auth, scope, request, response) =>
    response.json(tracker.undoManualResult(auth.profile.id, scope, request.params.id, request.body ?? {}))));

  router.use((error: unknown, _request: Request, response: Response, next: NextFunction) => {
    if (error instanceof TrackerError || error instanceof SocialError) {
      response.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    next(error);
  });
  return router;
};
