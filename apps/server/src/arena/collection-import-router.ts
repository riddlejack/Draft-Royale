import express, { type Router } from "express";
import { createRateLimiter, ipKey, rateLimitBy } from "../rate-limit.js";
import { CollectionImportError, type CollectionImportService } from "./collection-import.js";

export const createCollectionImportRouter = (service: CollectionImportService): Router => {
  const router = express.Router();
  const rateLimit = rateLimitBy(createRateLimiter({ maximum: 6, windowMs: 60_000 }), (request) => [ipKey(request.ip)], "Too many collection imports. Try again shortly.");

  router.post("/api/arena/collection/import", rateLimit, async (request, response, next) => {
    try {
      const body = request.body && typeof request.body === "object" && !Array.isArray(request.body)
        ? request.body as Record<string, unknown>
        : {};
      response.json(await service.importPlayer(body.tag));
    } catch (error) { next(error); }
  });

  router.use((error: unknown, _request: express.Request, response: express.Response, next: express.NextFunction) => {
    if (error instanceof CollectionImportError) {
      response.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    next(error);
  });
  return router;
};
