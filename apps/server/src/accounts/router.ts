import { createHash } from "node:crypto";
import express from "express";
import { CollectionImportError, type CollectionImportService } from "../arena/collection-import.js";
import { createRateLimiter, ipKey, rateLimitBy } from "../rate-limit.js";
import type { SocialService } from "../social/service.js";
import { AccountError, type AccountService } from "./service.js";

const googleStateCookie = "draft_royale_google_state";
const bearer = (header?: string) => header?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? "";
const cookieValue = (header: string | undefined, name: string) => {
  for (const part of header?.split(";") ?? []) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return "";
};
const asyncRoute = (handler: (request: express.Request, response: express.Response) => Promise<void>): express.RequestHandler =>
  (request, response, next) => { handler(request, response).catch(next); };
const secureRequest = (request: express.Request) => request.secure || request.header("x-forwarded-proto")?.split(",")[0]?.trim() === "https";

export function createAccountRouter(accounts: AccountService, social: SocialService, collectionImport: CollectionImportService): express.Router {
  const router = express.Router();
  router.use("/api/accounts", (request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    next();
  });
  const bearerKey = (request: express.Request) => createHash("sha256").update(bearer(request.header("authorization"))).digest("hex").slice(0, 24);
  const rateLimit = (maximum: number, windowMs: number, suffixOf: (request: express.Request) => string = () => ""): express.RequestHandler =>
    rateLimitBy(createRateLimiter({ maximum, windowMs }), (request) => [`${ipKey(request.ip)}:${suffixOf(request)}`], "Too many attempts. Try again later.");
  const usernameOf = (request: express.Request) => {
    const username = request.body && typeof request.body === "object" && !Array.isArray(request.body) ? (request.body as Record<string, unknown>).username : undefined;
    return typeof username === "string" ? username.trim().toLowerCase().slice(0, 64) : "";
  };
  const tunnelBudget = rateLimit(300, 10 * 60_000);
  const credentialBudget = rateLimit(12, 10 * 60_000, usernameOf);
  const registrationBudget = rateLimit(60, 60 * 60_000);
  const providerBudget = rateLimit(120, 10 * 60_000);
  const mutationBudget = rateLimit(600, 10 * 60_000, bearerKey);
  const reauthenticationBudget = rateLimit(12, 10 * 60_000, bearerKey);
  // Saving a tag or importing cards calls the Clash Royale API, so one connection cannot spend everyone's share of it.
  const importMessage = "Too many tag changes. Try again in a few minutes.";
  const upstreamBudget: express.RequestHandler[] = [
    rateLimitBy(createRateLimiter({ maximum: 12, windowMs: 10 * 60_000 }), (request) => [bearerKey(request)], importMessage),
    rateLimitBy(createRateLimiter({ maximum: 40, windowMs: 10 * 60_000 }), (request) => [ipKey(request.ip)], importMessage),
  ];
  // Only accounts that are really created count, so a mistyped password or a returning Google player costs nothing.
  const created = createRateLimiter({ maximum: 20, windowMs: 60 * 60_000 });
  const ageOk = (request: express.Request) => (request.body as { ageOk?: unknown } | undefined)?.ageOk === true;
  const admitFrom = (request: express.Request, response: express.Response) => () => {
    if (!ageOk(request)) throw new AccountError(403, "Accounts are for people 13 and older. Reload the page to continue.", "AGE_REQUIRED");
    const waitMs = created.hit(ipKey(request.ip));
    if (!waitMs) return;
    response.setHeader("Retry-After", String(Math.ceil(waitMs / 1_000)));
    throw new AccountError(429, "Too many new accounts from this connection. Try again later.", "RATE_LIMITED");
  };

  /** Someone who has answered the age question is not asked again on another device. */
  const withAge = <T extends { credential: { profileId: string }; state: { profile: { ageOk: boolean } } }>(request: express.Request, session: T): T => {
    if (ageOk(request)) { social.confirmAge(session.credential.profileId); session.state.profile.ageOk = true; }
    return session;
  };

  const auth = (request: express.Request) => {
    const token = bearer(request.header("authorization"));
    const authenticated = social.authenticate(token);
    const account = accounts.forProfile(authenticated.profile.id);
    if (!account) throw new AccountError(401, "A signed-in Draft Royale account is required.", "ACCOUNT_REQUIRED");
    accounts.touchSession(token);
    return { ...authenticated, token, account };
  };

  router.get("/api/accounts/providers", (_request, response) => response.json(accounts.providerConfig()));
  router.post("/api/accounts/google/challenge", providerBudget, (request, response) => {
    const challenge = accounts.createGoogleChallenge();
    response.cookie(googleStateCookie, challenge.state, {
      httpOnly: true, sameSite: "lax", secure: secureRequest(request), maxAge: 10 * 60 * 1_000,
      path: "/api/accounts/google",
    });
    response.json(challenge);
  });
  router.post("/api/accounts/google", providerBudget, async (request, response, next) => {
    try {
      const state = request.body && typeof request.body === "object" ? (request.body as Record<string, unknown>).state : undefined;
      const cookie = cookieValue(request.header("cookie"), googleStateCookie);
      if (typeof state !== "string" || !cookie || cookie !== state) throw new AccountError(400, "Google sign-in could not confirm this browser. Try again.", "GOOGLE_STATE_MISMATCH");
      const action = request.body && typeof request.body === "object" ? (request.body as Record<string, unknown>).action : undefined;
      const profileId = action === "link" ? auth(request).profile.id : undefined;
      const result = await accounts.googleLogin(request.body, profileId, admitFrom(request, response));
      response.clearCookie(googleStateCookie, { httpOnly: true, sameSite: "lax", secure: secureRequest(request), path: "/api/accounts/google" });
      response.status(profileId ? 200 : 201).json(withAge(request, result));
    } catch (error) {
      response.clearCookie(googleStateCookie, { httpOnly: true, sameSite: "lax", secure: secureRequest(request), path: "/api/accounts/google" });
      next(error);
    }
  });
  router.post("/api/accounts/login", tunnelBudget, credentialBudget, asyncRoute(async (request, response) => { response.json(await accounts.login(request.body)); }));
  router.post("/api/accounts/register", tunnelBudget, registrationBudget, asyncRoute(async (request, response) => { response.status(201).json(withAge(request, await accounts.register(request.body, admitFrom(request, response)))); }));
  router.post("/api/accounts/recover", tunnelBudget, credentialBudget, asyncRoute(async (request, response) => { response.json(await accounts.recover(request.body)); }));
  router.post("/api/accounts/recovery/rotate", mutationBudget, reauthenticationBudget, asyncRoute(async (request, response) => {
    const user = auth(request);
    response.json(await accounts.rotateRecovery(user.profile.id, request.body));
  }));
  router.get("/api/accounts/session", (request, response) => {
    const user = auth(request);
    response.json(accounts.sessionFor(user.profile.id));
  });
  router.post("/api/accounts/logout", mutationBudget, (request, response) => {
    const result = accounts.logout(bearer(request.header("authorization")));
    response.json({ ok: true, ...result });
  });
  router.post("/api/accounts/delete", mutationBudget, reauthenticationBudget, asyncRoute(async (request, response) => {
    await accounts.remove(auth(request).profile.id, request.body);
    response.json({ ok: true });
  }));
  // For profiles made before the age question, signed in or not. Under 13 erases the profile, and only while the
  // question is still open, so a borrowed phone cannot use it to get around the password that deleting asks for.
  router.post("/api/accounts/age", mutationBudget, reauthenticationBudget, (request, response) => {
    const { profile } = social.authenticate(bearer(request.header("authorization")));
    if (ageOk(request)) social.confirmAge(profile.id);
    else if ((request.body as { ageOk?: unknown } | undefined)?.ageOk !== false) throw new AccountError(400, "ageOk must be true or false.", "INVALID_INPUT");
    else if (social.ageConfirmed(profile.id)) throw new AccountError(409, "This age question was already answered.", "AGE_ALREADY_CONFIRMED");
    else accounts.erase(profile.id);
    response.json({ ok: true });
  });
  router.patch("/api/accounts/profile", mutationBudget, ...upstreamBudget, asyncRoute(async (request, response) => {
    const user = auth(request);
    const body = request.body && typeof request.body === "object" ? request.body as Record<string, unknown> : {};
    let account = accounts.updateTag(user.profile.id, body.tag);
    if (!account.tag) { response.json({ account }); return; }
    // Saving a tag also brings in that player's name and cards, so there is no second step to forget.
    try {
      const imported = await collectionImport.importPlayer(account.tag);
      const collection = accounts.saveCollection(user.profile.id, imported.collection);
      account = accounts.setPlayerName(user.profile.id, imported.collection.profile?.name);
      response.json({ account, collection });
    } catch (error) {
      if (!(error instanceof CollectionImportError)) throw error;
      response.json({ account, importError: error.message });
    }
  }));
  router.put("/api/accounts/collection", mutationBudget, (request, response) => {
    const user = auth(request);
    const body = request.body && typeof request.body === "object" ? request.body as Record<string, unknown> : {};
    response.json({ collection: accounts.saveCollection(user.profile.id, body.collection) });
  });
  router.post("/api/accounts/collection/import", mutationBudget, ...upstreamBudget, async (request, response, next) => {
    try {
      const user = auth(request);
      if (!user.account.tag) throw new AccountError(409, "Add a Clash Royale tag before importing a collection.", "PLAYER_TAG_REQUIRED");
      const imported = await collectionImport.importPlayer(user.account.tag);
      const collection = accounts.saveCollection(user.profile.id, imported.collection);
      const account = accounts.setPlayerName(user.profile.id, imported.collection.profile?.name);
      response.json({ ...imported, collection, account });
    } catch (error) { next(error); }
  });

  router.use((error: unknown, _request: express.Request, response: express.Response, next: express.NextFunction) => {
    if (error instanceof AccountError) { response.status(error.status).json({ error: error.message, code: error.code }); return; }
    if (error instanceof CollectionImportError) { response.status(error.status).json({ error: error.message, code: error.code }); return; }
    next(error);
  });
  return router;
}
