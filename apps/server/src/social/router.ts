import { createHash } from "node:crypto";
import express, { type Request, type RequestHandler, type Router } from "express";
import { createRateLimiter, ipKey, rateLimitBy } from "../rate-limit.js";
import type { AuthenticatedSocialProfile, SocialService } from "./service.js";
import { SocialError } from "./service.js";

const tokenFromHeader = (request: Request) => {
  const authorization = request.header("authorization");
  const match = authorization?.match(/^Bearer\s+(.+)$/i);
  if (!match) throw new SocialError(401, "Bearer profile credentials are required", "UNAUTHORIZED");
  return match[1]?.trim() ?? "";
};

const asyncRoute = (handler: RequestHandler): RequestHandler => (request, response, next) => {
  Promise.resolve(handler(request, response, next)).catch(next);
};

type AuthRoute = (auth: AuthenticatedSocialProfile, request: Request, response: express.Response) => unknown;

export const createSocialRouter = (service: SocialService): Router => {
  const router = express.Router();
  const rateLimit = rateLimitBy(createRateLimiter({ maximum: 60, windowMs: 10_000 }), (request) => {
    const bearer = request.header("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
    return [`ip:${ipKey(request.ip)}`, ...(bearer ? [`auth:${createHash("sha256").update(bearer).digest("hex")}`] : [])];
  }, "Too many social requests");
  // Restoring a profile the browser already has is free; only new rows count.
  const creations = createRateLimiter({ maximum: 60, windowMs: 60 * 60_000 });
  const authenticated = (handler: AuthRoute): RequestHandler => asyncRoute((request, response) => {
    const auth = service.authenticate(tokenFromHeader(request));
    return handler(auth, request, response);
  });

  router.use("/api/social", (_request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Vary", "Authorization");
    next();
  }, rateLimit);

  router.post("/api/social/profiles", asyncRoute((request, response) => {
    const ageOk = (request.body as { ageOk?: unknown } | undefined)?.ageOk === true;
    const result = service.createProfile(request.body ?? {}, () => {
      if (!ageOk) throw new SocialError(403, "Friends are for people 13 and older. Reload the page to continue.", "AGE_REQUIRED");
      const waitMs = creations.hit(ipKey(request.ip));
      if (!waitMs) return;
      response.setHeader("Retry-After", String(Math.ceil(waitMs / 1_000)));
      throw new SocialError(429, "Too many new profiles from this connection. Try again later.", "RATE_LIMITED");
    });
    if (ageOk) { service.confirmAge(result.credential.profileId); result.state.profile.ageOk = true; }
    const { created, ...payload } = result;
    response.status(created ? 201 : 200).json(payload);
  }));
  const pageFrom = (request: Request) => ({ page: request.query.page, is: request.query.is });
  router.get("/api/social/state", authenticated((auth, request, response) => {
    if (request.query.page !== undefined) service.here(auth, pageFrom(request));
    response.json({ state: service.getState(auth) });
  }));
  router.get("/api/social/events", authenticated((auth, request, response) => {
    const page = pageFrom(request); let opened = false;
    const write = (text: string) => { if (!response.writableEnded && !response.destroyed) response.write(text); };
    const leave = service.subscribe(auth, page, (state) => {
      if (!opened) {
        opened = true;
        response.status(200).set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
        response.flushHeaders();
      }
      write(`event: social\ndata: ${JSON.stringify({ state })}\n\n`);
    }, () => response.end());
    const heartbeat = setInterval(() => write(": heartbeat\n\n"), 15_000); heartbeat.unref?.();
    response.once("close", () => { clearInterval(heartbeat); leave(); });
  }));
  router.patch("/api/social/profile", authenticated((auth, request, response) => response.json({ state: service.updateProfile(auth, request.body ?? {}) })));

  router.post("/api/social/friend-links", authenticated((auth, request, response) => response.status(201).json({ friendLink: service.createFriendLink(auth, request.body ?? {}) })));
  router.post("/api/social/friend-links/accept", authenticated((auth, request, response) => response.json(service.acceptFriendLink(auth, request.body ?? {}))));
  router.post("/api/social/friends/:id/remove", authenticated((auth, request, response) => response.json({ state: service.removeFriend(auth, request.params.id, request.body ?? {}) })));

  router.post("/api/social/invites", authenticated((auth, request, response) => response.status(201).json(service.createInvite(auth, request.body ?? {}))));
  router.post("/api/social/invites/:id/accept", authenticated((auth, request, response) => response.json(service.acceptInvite(auth, request.params.id, request.body ?? {}))));
  router.post("/api/social/invites/:id/decline", authenticated((auth, request, response) => response.json(service.declineInvite(auth, request.params.id, request.body ?? {}))));
  router.post("/api/social/invites/:id/cancel", authenticated((auth, request, response) => response.json(service.cancelInvite(auth, request.params.id, request.body ?? {}))));
  router.get("/api/social/invites/:id/session", authenticated((auth, request, response) => response.json(service.getInviteSession(auth, request.params.id))));

  router.use((error: unknown, _request: Request, response: express.Response, next: express.NextFunction) => {
    if (error instanceof SocialError) {
      response.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    next(error);
  });

  return router;
};
