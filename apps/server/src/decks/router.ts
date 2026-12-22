import express from "express";
import { createRateLimiter, ipKey, rateLimitBy } from "../rate-limit.js";
import type { SocialService } from "../social/service.js";
import { DeckError, type DeckService } from "./service.js";

export function createDeckRouter(service: DeckService, social: SocialService, seeds: () => unknown): express.Router {
  const router = express.Router();
  const guard = rateLimitBy(createRateLimiter({ maximum: 240, windowMs: 60_000 }), (request) => [ipKey(request.ip)], "Too many library requests. Try again shortly.");
  const auth = (header?: string) => social.authenticate(header?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? "");
  router.use("/api/decks", (_request, response, next) => { response.setHeader("Cache-Control", "no-store"); next(); }, guard);
  router.get("/api/decks/seeds", (_request, response) => response.json(seeds()));
  router.get("/api/decks/community", (request, response) => {
    if (!request.header("authorization")) { response.json({ decks: [] }); return; }
    const user = auth(request.header("authorization"));
    response.json({ decks: service.listPublishedBy([user.profile.id, ...social.getState(user).friends.map((friend) => friend.id)]) });
  });
  router.get("/api/decks/mine", (request, response) => response.json({ decks: service.list(auth(request.header("authorization")).profile.id) }));
  router.post("/api/decks", (request, response) => {
    const user = auth(request.header("authorization"));
    response.status(201).json({ deck: service.save(user.profile.id, user.profile.display_name, request.body) });
  });
  router.delete("/api/decks/:id", (request, response) => { service.remove(auth(request.header("authorization")).profile.id, request.params.id); response.json({ ok: true }); });
  router.use((error: unknown, _request: express.Request, response: express.Response, next: express.NextFunction) => {
    if (error instanceof DeckError) { response.status(error.status).json({ error: error.message }); return; }
    next(error);
  });
  return router;
}
