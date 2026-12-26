import { afterEach, describe, expect, it } from "vitest";
import { createHash, createHmac, randomBytes, scryptSync } from "node:crypto";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import express from "express";
import request from "supertest";
import type { ArenaCard } from "@draft-royale/shared";
import { createArenaApp } from "../arena/index.js";
import { repoRoot } from "../config.js";
import { CollectionImportError } from "../arena/collection-import.js";
import type { SocialService } from "../social/service.js";
import { createAccountRouter } from "./router.js";
import { createPasswordHasher } from "./password-hash.js";
import { createAccountService, type AccountService } from "./service.js";

const catalog = (JSON.parse(readFileSync(path.join(repoRoot, "data/catalog/arena-catalog.json"), "utf8")) as { cards: ArenaCard[] }).cards;
const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).reverse().forEach((close) => close()));
describe("remembered player accounts", () => {
  it("starts without a personal roster and keeps securely registered profiles stable across restarts", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "draft-accounts-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const options = { catalog, catalogVersion: "test", databasePath: path.join(dir, "test.sqlite") };
    const app = createArenaApp(options);
    const accounts = app.locals.accountService as AccountService;
    expect(accounts.list()).toEqual([]);
    await expect(accounts.register({ displayName: "NewFriend", tag: "#P0LYQ", password: "NewFriend" })).rejects.toThrow(/12–128/);
    const first = await accounts.register({ displayName: "NewFriend", tag: "#P0LYQ", password: "correct horse battery" });
    expect(first.account.tag).toBe("#P0LYQ");
    expect(first.recoveryCode).toMatch(/^DR-(?:[A-F0-9]{4}-){5}[A-F0-9]{4}$/);
    expect(first.state.friends).toEqual([]);
    await expect(accounts.login({ username: "NewFriend", password: "wrong password value" })).rejects.toThrow("incorrect");
    app.locals.arenaService.close();
    const restored = createArenaApp(options);
    cleanup.push(() => restored.locals.arenaService.close());
    const second = await (restored.locals.accountService as AccountService).login({ username: "newfriend", password: "correct horse battery" });
    expect(second.credential.profileId).toBe(first.credential.profileId);
    expect(second.credential.token).not.toBe(first.credential.token);
    expect(second.state.friends).toHaveLength(0);
  });
  it("allows separate accounts to track the same public tag while keeping sessions and resources profile-scoped", async () => {
    const app = createArenaApp({ catalog, catalogVersion: "test", databasePath: ":memory:" });
    cleanup.push(() => app.locals.arenaService.close());
    const accounts = app.locals.accountService as AccountService;
    const first = await accounts.register({ displayName: "NewFriend", tag: "#P0LYQ", password: "a secure local password" });
    const second = await accounts.register({ displayName: "Someone", tag: "#P0LYQ", password: "another secure password" });
    expect(first.account.tag).toBe(second.account.tag);
    expect(first.account.profileId).not.toBe(second.account.profileId);
    expect((await accounts.login({ username: "NewFriend", password: "a secure local password" })).credential.profileId).toBe(first.account.profileId);
    const firstBearer = { Authorization: `Bearer ${first.credential.token}` };
    const secondBearer = { Authorization: `Bearer ${second.credential.token}` };
    await request(app).post("/api/decks").set(firstBearer).send({
      commandId: "private-first", deck: { id: "first", name: "First private", mode: "classic", cards: ["hog-rider", "musketeer", "ice-golem", "skeletons", "ice-spirit", "cannon", "fireball", "the-log"] },
    }).expect(201);
    expect((await request(app).get("/api/decks/mine").set(firstBearer).expect(200)).body.decks).toHaveLength(1);
    expect((await request(app).get("/api/decks/mine").set(secondBearer).expect(200)).body.decks).toHaveLength(0);
    await request(app).post("/api/accounts/logout").set(firstBearer).expect(200, { ok: true, alreadyRevoked: false });
    await request(app).post("/api/accounts/logout").set(firstBearer).expect(200, { ok: true, alreadyRevoked: true });
    await request(app).get("/api/accounts/session").set(firstBearer).expect(401);
    await request(app).get("/api/accounts/session").set(secondBearer).expect(200);
  });
  it("erases an account and everything kept for it, and nobody else's, once the password is given", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "draft-delete-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const databasePath = path.join(dir, "test.sqlite");
    const app = createArenaApp({ catalog, catalogVersion: "test", databasePath });
    cleanup.push(() => app.locals.arenaService.close());
    const accounts = app.locals.accountService as AccountService; const social = app.locals.socialService as SocialService;
    const leaving = await accounts.register({ displayName: "Leaving", tag: "#P0LYQ", password: "a secure local password" });
    const staying = await accounts.register({ displayName: "Staying", tag: "#P0LY8", password: "another secure password" });
    const as = (session: typeof leaving) => social.authenticate(session.credential.token);
    const { token } = social.createFriendLink(as(leaving), { commandId: "link" }); social.acceptFriendLink(as(staying), { token, commandId: "accept" });
    for (const [from, to] of [[leaving, staying], [staying, leaving]] as const) {
      const { invite } = social.createInvite(as(from), { friendId: to.account.profileId, settings: {}, commandId: "invite" }); social.acceptInvite(as(to), invite.id, { commandId: "play" });
    }
    const bearer = (session: typeof leaving) => ({ Authorization: `Bearer ${session.credential.token}` });
    const cards = ["hog-rider", "musketeer", "ice-golem", "skeletons", "ice-spirit", "cannon", "fireball", "the-log"];
    for (const session of [leaving, staying]) {
      await request(app).post("/api/decks").set(bearer(session)).send({ commandId: "one", visibility: "public", deck: { id: "first", name: "Hog", mode: "classic", cards } }).expect(201);
      await request(app).post("/api/tracker/manual").set(bearer(session)).send({ commandId: `result-${session.account.username}`, teamAProfileIds: [leaving.account.profileId], teamBProfileIds: [staying.account.profileId], winner: session === leaving ? "a" : "b", battleTime: session === leaving ? "2026-09-08T20:30:00.000Z" : "2026-09-09T20:30:00.000Z" }).expect(201);
    }

    await request(app).post("/api/accounts/delete").send({ password: "a secure local password" }).expect(401);
    await request(app).post("/api/accounts/delete").set(bearer(leaving)).send({ password: "wrong password value" }).expect(401);
    await request(app).post("/api/accounts/delete").set(bearer(leaving)).send({}).expect(401);
    await request(app).get("/api/accounts/session").set(bearer(leaving)).expect(200);
    await request(app).post("/api/accounts/delete").set(bearer(leaving)).send({ password: "a secure local password" }).expect(200, { ok: true });

    await request(app).get("/api/accounts/session").set(bearer(leaving)).expect(401);
    await expect(accounts.login({ username: "Leaving", password: "a secure local password" })).rejects.toThrow("incorrect");
    // Every table that mentions a profile is searched, so a table added later cannot be forgotten here.
    const database = new DatabaseSync(databasePath); cleanup.push(() => database.close());
    const mentions = (profileId: string) => (database.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[])
      .filter(({ name }) => (database.prepare(`SELECT * FROM "${name}"`).all()).some((row) => JSON.stringify(row).includes(profileId))).map(({ name }) => name);
    expect(mentions(leaving.account.profileId)).toEqual([]);
    expect(mentions(staying.account.profileId)).toEqual(expect.arrayContaining(["club_accounts", "library_decks", "social_profiles", "tracker_profile_tag_links"]));
    expect(database.prepare("SELECT count(*) AS n FROM tracker_battles").get()?.n).toBe(1);
    expect(social.getState(as(staying)).friends).toEqual([]);
    expect((await accounts.register({ displayName: "Leaving", password: "a brand new password" })).state.friends).toEqual([]);
  });
  it("makes no account, Google account or friend profile until the visitor has said they are 13 or older", async () => {
    let nonce = "";
    const app = createArenaApp({
      catalog, catalogVersion: "test", databasePath: ":memory:", googleClientId: "client",
      verifyGoogleIdToken: async () => ({ sub: "one", iss: "https://accounts.google.com", aud: "client", exp: Math.floor(Date.now() / 1_000) + 600, nonce, name: "Real Name" }),
    });
    cleanup.push(() => app.locals.arenaService.close());
    const accounts = app.locals.accountService as AccountService; const agent = request.agent(app);
    const google = async (extra: object) => { const { body } = await agent.post("/api/accounts/google/challenge").send({}).expect(200); nonce = body.nonce; return agent.post("/api/accounts/google").send({ credential: "valid", state: body.state, ...extra }); };
    for (const ageOk of [undefined, false, "true"]) {
      expect((await request(app).post("/api/accounts/register").send({ displayName: "Newcomer", password: "a secure local password", ageOk }).expect(403)).body.code).toBe("AGE_REQUIRED");
      expect((await request(app).post("/api/social/profiles").send({ displayName: "Guest", ageOk }).expect(403)).body.code).toBe("AGE_REQUIRED");
      expect(await google({ ageOk })).toMatchObject({ status: 403, body: { code: "AGE_REQUIRED" } });
    }
    expect(accounts.list()).toEqual([]);
    const made = await request(app).post("/api/accounts/register").send({ displayName: "Newcomer", password: "a secure local password", ageOk: true }).expect(201);
    expect(made.body.state.profile.ageOk).toBe(true);
    expect((await google({ ageOk: true })).status).toBe(201);
    // Someone who already has an account can still get in, and is asked once inside.
    expect((await google({})).status).toBe(201);
  });
  it("asks profiles from before the age question once, and erases one whose owner is under 13", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "draft-age-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const databasePath = path.join(dir, "test.sqlite");
    const app = createArenaApp({ catalog, catalogVersion: "test", databasePath });
    cleanup.push(() => app.locals.arenaService.close());
    const accounts = app.locals.accountService as AccountService; const social = app.locals.socialService as SocialService;
    const old = await accounts.register({ displayName: "Older", password: "a secure local password" });
    const young = await accounts.register({ displayName: "Younger", tag: "#P0LYQ", password: "a secure local password" });
    const guest = social.createProfile({ displayName: "Guest" });
    const answer = (token: string, ageOk: unknown) => request(app).post("/api/accounts/age").set({ Authorization: `Bearer ${token}` }).send({ ageOk });
    expect(old.state.profile.ageOk).toBe(false);
    await answer("nobody", true).expect(401);
    await answer(old.credential.token, "yes").expect(400);
    await answer(old.credential.token, true).expect(200);
    expect(social.getState(social.authenticate(old.credential.token)).profile.ageOk).toBe(true);
    // Once answered, this cannot stand in for the password that deleting an account asks for.
    expect((await answer(old.credential.token, false).expect(409)).body.code).toBe("AGE_ALREADY_CONFIRMED");
    await answer(young.credential.token, false).expect(200);
    await answer(guest.credential.token, false).expect(200);
    const database = new DatabaseSync(databasePath); cleanup.push(() => database.close());
    for (const gone of [young.credential.profileId, guest.credential.profileId]) for (const { name } of database.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]) {
      expect(JSON.stringify(database.prepare(`SELECT * FROM "${name}"`).all()), name).not.toContain(gone);
    }
    expect(accounts.list().map((account) => account.username)).toEqual(["older"]);
  });
  it("takes a Google name off accounts that started under one, and keeps names people chose", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "draft-google-name-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const databasePath = path.join(dir, "test.sqlite");
    const before = createArenaApp({ catalog, catalogVersion: "test", databasePath });
    const accounts = before.locals.accountService as AccountService;
    const shown = await accounts.register({ displayName: "Real Name", password: "a secure local password" });
    const chosen = await accounts.register({ displayName: "Chosen", password: "a secure local password" });
    await before.locals.arenaService.close();
    const database = new DatabaseSync(databasePath);
    database.prepare("UPDATE club_accounts SET username='google_0123' WHERE profile_id=?").run(shown.account.profileId);
    for (const [subject, account, name] of [["1", shown, "Real Name"], ["2", chosen, "Chosen"]] as const) database.prepare("INSERT INTO account_providers(provider,subject,profile_id,display_name,created_at) VALUES('google',?,?,?,1)").run(subject, account.account.profileId, name);
    database.close();
    const after = createArenaApp({ catalog, catalogVersion: "test", databasePath });
    cleanup.push(() => after.locals.arenaService.close());
    const names = Object.fromEntries((after.locals.accountService as AccountService).list().map((account) => [account.username, account.displayName]));
    expect(names).toEqual({ google_0123: "Player", chosen: "Chosen" });
    expect((after.locals.socialService as SocialService).authenticate(shown.credential.token).profile.display_name).toBe("Player");
    const check = new DatabaseSync(databasePath); cleanup.push(() => check.close());
    expect(check.prepare("SELECT count(*) AS n FROM account_providers WHERE display_name IS NOT NULL").get()?.n).toBe(0);
  });
  it("does not expose the account roster over HTTP", async () => {
    const app = createArenaApp({ catalog, catalogVersion: "test", databasePath: ":memory:" });
    cleanup.push(() => app.locals.arenaService.close());
    await request(app).get("/api/accounts").expect(404);
  });
  it("upgrades the original six-column account table without changing profile identity or retaining a unique tag constraint", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "draft-original-schema-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const databasePath = path.join(dir, "test.sqlite");
    const database = new DatabaseSync(databasePath);
    const secret = randomBytes(32).toString("hex");
    const username = "original";
    const profileId = "sp_original_profile";
    const token = createHmac("sha256", secret).update(`club-profile:${username}`).digest("base64url");
    const salt = randomBytes(16).toString("hex");
    database.exec(`
      CREATE TABLE club_account_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE social_profiles (id TEXT PRIMARY KEY,display_name TEXT NOT NULL,token_hash TEXT NOT NULL UNIQUE,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
      CREATE TABLE club_accounts (username TEXT PRIMARY KEY,display_name TEXT NOT NULL,tag TEXT NOT NULL UNIQUE,salt TEXT NOT NULL,password_hash TEXT NOT NULL,profile_id TEXT NOT NULL UNIQUE);
    `);
    database.prepare("INSERT INTO club_account_meta VALUES('identity_secret',?)").run(secret);
    database.prepare("INSERT INTO social_profiles VALUES(?,?,?,?,?)").run(profileId, "Original", createHash("sha256").update(token).digest("hex"), 1, 1);
    database.prepare("INSERT INTO club_accounts VALUES(?,?,?,?,?,?)").run(username, "Original", "#P0LYQ", salt, scryptSync("old display password", salt, 32).toString("hex"), profileId);
    database.close();

    const app = createArenaApp({ catalog, catalogVersion: "test", databasePath });
    const accounts = app.locals.accountService as AccountService;
    expect(accounts.list()).toEqual([expect.objectContaining({ profileId, tag: "#P0LYQ" })]);
    await expect(accounts.login({ username: "Original", password: "old display password" })).rejects.toThrow(/administrator reset/i);
    await expect(accounts.register({ displayName: "Original", password: "replacement durable password" })).rejects.toThrow(/already has an account/i);
    expect((await accounts.register({ displayName: "AlsoTracking", tag: "#P0LYQ", password: "different durable password" })).account.tag).toBe("#P0LYQ");
    app.locals.arenaService.close();

    const migrated = new DatabaseSync(databasePath);
    const columns = (migrated.prepare("PRAGMA table_info(club_accounts)").all() as Array<{ name: string }>).map((column) => column.name);
    const tagIndexes = (migrated.prepare("PRAGMA index_list(club_accounts)").all() as Array<{ name: string; unique: number }>).filter((index) => {
      const indexed = migrated.prepare(`PRAGMA index_info(${JSON.stringify(index.name)})`).all() as Array<{ name: string }>;
      return indexed.some((column) => column.name === "tag");
    });
    expect(columns).toEqual(expect.arrayContaining(["password_version", "credential_version", "collection_json"]));
    expect(tagIndexes).toEqual([expect.objectContaining({ unique: 0 })]);
    expect(migrated.prepare("SELECT count(*) AS count FROM social_profiles WHERE id=?").get(profileId)?.count).toBe(1);
    migrated.close();
  });
  it("revokes a legacy bearer across every protected surface and preserves data after credential migration", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "draft-legacy-accounts-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const databasePath = path.join(dir, "test.sqlite");
    const options = { catalog, catalogVersion: "test", databasePath };
    let app = createArenaApp(options);
    let accounts = app.locals.accountService as AccountService;
    const legacy = await accounts.register({ displayName: "LegacyPlayer", tag: "#P0LYQ", password: "temporary secure pass" });
    const friend = await accounts.register({ displayName: "TrustedFriend", tag: "#28PYL", password: "another secure phrase" });
    const legacyBearer = { Authorization: `Bearer ${legacy.credential.token}` };
    const friendBearer = { Authorization: `Bearer ${friend.credential.token}` };
    const link = await request(app).post("/api/social/friend-links").set(legacyBearer).send({ commandId: "legacy-link" }).expect(201);
    await request(app).post("/api/social/friend-links/accept").set(friendBearer)
      .send({ token: link.body.friendLink.token, commandId: "friend-accept" }).expect(200);
    await request(app).post("/api/decks").set(legacyBearer).send({
      commandId: "saved-before-upgrade",
      deck: { id: "legacy-deck", name: "Preserved deck", mode: "classic", cards: ["hog-rider", "musketeer", "ice-golem", "skeletons", "ice-spirit", "cannon", "fireball", "the-log"] },
    }).expect(201);
    await request(app).post("/api/tracker/manual").set(legacyBearer).send({
      commandId: "history-before-upgrade", battleTime: "2026-09-20T12:00:00Z", type: "friendly",
      mode: { name: "Friendly" }, teamAProfileIds: [legacy.account.profileId], teamBProfileIds: [friend.account.profileId],
      winner: "a", crownsA: 1, crownsB: 0,
    }).expect(201);
    app.locals.arenaService.close();

    let database = new DatabaseSync(databasePath);
    const identitySecret = String(database.prepare("SELECT value FROM club_account_meta WHERE key='identity_secret'").get()?.value);
    const oldToken = createHmac("sha256", identitySecret).update("club-profile:legacyplayer").digest("base64url");
    database.prepare("UPDATE club_accounts SET password_version=0,credential_version=0 WHERE username='legacyplayer'").run();
    database.prepare("UPDATE social_profiles SET token_hash=? WHERE id=?").run(createHash("sha256").update(oldToken).digest("hex"), legacy.account.profileId);
    database.close();

    app = createArenaApp(options);
    accounts = app.locals.accountService as AccountService;
    expect(accounts.list().map((account) => account.displayName)).toEqual(["LegacyPlayer", "TrustedFriend"]);
    await expect(accounts.login({ username: "LegacyPlayer", password: "temporary secure pass" })).rejects.toThrow(/administrator reset/i);
    const oldBearer = { Authorization: `Bearer ${oldToken}` };
    await request(app).get("/api/accounts/session").set(oldBearer).expect(401);
    await request(app).get("/api/social/state").set(oldBearer).expect(401);
    await request(app).get("/api/decks/mine").set(oldBearer).expect(401);
    await request(app).get("/api/tracker/summary").set(oldBearer).expect(401);
    app.locals.arenaService.close();

    database = new DatabaseSync(databasePath);
    const salt = randomBytes(16).toString("hex");
    const migratedPassword = "new migrated password";
    const credentialVersion = 1;
    const migratedToken = createHmac("sha256", identitySecret).update(`club-profile:legacyplayer:v${credentialVersion}`).digest("base64url");
    database.exec("BEGIN IMMEDIATE;");
    database.prepare("UPDATE club_accounts SET salt=?,password_hash=?,password_version=1,credential_version=? WHERE username='legacyplayer'")
      .run(salt, scryptSync(migratedPassword, salt, 32).toString("hex"), credentialVersion);
    database.prepare("UPDATE social_profiles SET token_hash=? WHERE id=?")
      .run(createHash("sha256").update(migratedToken).digest("hex"), legacy.account.profileId);
    database.exec("COMMIT;");
    database.close();

    app = createArenaApp(options);
    accounts = app.locals.accountService as AccountService;
    await expect(accounts.login({ username: "LegacyPlayer", password: "temporary secure pass" })).rejects.toThrow("incorrect");
    const migrated = await accounts.login({ username: "LegacyPlayer", password: migratedPassword });
    expect(migrated.credential.profileId).toBe(legacy.account.profileId);
    expect(migrated.credential.token).not.toBe(migratedToken);
    await request(app).get("/api/accounts/session").set(oldBearer).expect(401);
    await request(app).get("/api/accounts/session").set({ Authorization: `Bearer ${migratedToken}` }).expect(401);
    const migratedBearer = { Authorization: `Bearer ${migrated.credential.token}` };
    expect((await request(app).get("/api/social/state").set(migratedBearer).expect(200)).body.state.friends).toHaveLength(1);
    expect((await request(app).get("/api/decks/mine").set(migratedBearer).expect(200)).body.decks).toEqual([expect.objectContaining({ name: "Preserved deck" })]);
    expect((await request(app).get("/api/tracker/summary").set(migratedBearer).expect(200)).body.summary.recentGames).toHaveLength(1);
    app.locals.arenaService.close();

    app = createArenaApp(options);
    cleanup.push(() => app.locals.arenaService.close());
    expect((await (app.locals.accountService as AccountService).login({ username: "LegacyPlayer", password: migratedPassword })).credential.profileId).toBe(legacy.account.profileId);
    await request(app).get("/api/social/state").set(oldBearer).expect(401);
  });

  it("lets a reset account choose a new password without losing its profile, friends, decks, tag, or history", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "draft-reset-account-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const databasePath = path.join(dir, "test.sqlite");
    const options = { catalog, catalogVersion: "test", databasePath };
    let app = createArenaApp(options);
    let accounts = app.locals.accountService as AccountService;
    const reset = await accounts.register({ displayName: "ResetFriend", tag: "#P0LYQ", password: "temporary secure pass" });
    const friend = await accounts.register({ displayName: "TrustedFriend", tag: "#28PYL", password: "another secure phrase" });
    const resetBearer = { Authorization: `Bearer ${reset.credential.token}` };
    const friendBearer = { Authorization: `Bearer ${friend.credential.token}` };
    const link = await request(app).post("/api/social/friend-links").set(resetBearer).send({ commandId: "reset-link" }).expect(201);
    await request(app).post("/api/social/friend-links/accept").set(friendBearer)
      .send({ token: link.body.friendLink.token, commandId: "reset-friend-accept" }).expect(200);
    await request(app).post("/api/decks").set(resetBearer).send({
      commandId: "reset-deck", deck: { id: "reset-deck", name: "Still here", mode: "classic", cards: ["hog-rider", "musketeer", "ice-golem", "skeletons", "ice-spirit", "cannon", "fireball", "the-log"] },
    }).expect(201);
    await request(app).post("/api/tracker/manual").set(resetBearer).send({
      commandId: "reset-history", battleTime: "2026-09-20T12:00:00Z", type: "friendly",
      mode: { name: "Friendly" }, teamAProfileIds: [reset.account.profileId], teamBProfileIds: [friend.account.profileId],
      winner: "a", crownsA: 1, crownsB: 0,
    }).expect(201);
    const collection = { cards: ["knight", "archers"], forms: { archers: ["base"] }, source: "manual" };
    accounts.saveCollection(reset.account.profileId, collection);
    app.locals.arenaService.close();

    const database = new DatabaseSync(databasePath);
    const resetCode = "DR-RESET-TEST-ONLY-CODE";
    database.exec("BEGIN IMMEDIATE;");
    database.prepare("UPDATE club_accounts SET salt=lower(hex(randomblob(16))),password_hash=lower(hex(randomblob(32))),password_version=-1,credential_version=credential_version+1,password_enabled=0 WHERE profile_id=?")
      .run(reset.account.profileId);
    database.prepare("DELETE FROM account_sessions WHERE profile_id=?").run(reset.account.profileId);
    database.prepare("DELETE FROM account_recovery WHERE profile_id=?").run(reset.account.profileId);
    database.prepare("DELETE FROM account_providers WHERE profile_id=?").run(reset.account.profileId);
    database.prepare("DELETE FROM social_profile_credentials WHERE profile_id=?").run(reset.account.profileId);
    database.prepare("UPDATE social_profiles SET token_hash=lower(hex(randomblob(32))) WHERE id=?").run(reset.account.profileId);
    database.prepare("INSERT INTO account_reset_claims(profile_id,code_hash,created_at,consumed_at) VALUES(?,?,?,NULL)")
      .run(reset.account.profileId, createHash("sha256").update(resetCode).digest("hex"), Date.now());
    database.exec("COMMIT;");
    database.close();

    app = createArenaApp(options);
    cleanup.push(() => app.locals.arenaService.close());
    accounts = app.locals.accountService as AccountService;
    await expect(accounts.login({ username: "ResetFriend", password: "temporary secure pass" })).rejects.toThrow(/use Create account/i);
    await expect(accounts.register({ displayName: "ResetFriend", password: "replacement durable password" })).rejects.toThrow(/one-time reset code/i);
    await expect(accounts.register({ displayName: "ResetFriend", password: "replacement durable password", resetCode: "wrong code" })).rejects.toThrow(/one-time reset code/i);
    const claimed = await accounts.register({ displayName: "ResetFriend", tag: "#28PYL", password: "replacement durable password", resetCode });
    expect(claimed.account).toMatchObject({ profileId: reset.account.profileId, tag: "#P0LYQ" });
    expect(claimed.collection).toEqual(collection);
    expect(claimed.recoveryCode).toMatch(/^DR-/);
    const claimedBearer = { Authorization: `Bearer ${claimed.credential.token}` };
    expect((await request(app).get("/api/social/state").set(claimedBearer).expect(200)).body.state.friends).toHaveLength(1);
    expect((await request(app).get("/api/decks/mine").set(claimedBearer).expect(200)).body.decks).toEqual([expect.objectContaining({ name: "Still here" })]);
    expect((await request(app).get("/api/tracker/summary").set(claimedBearer).expect(200)).body.summary.recentGames).toHaveLength(1);
    await request(app).get("/api/accounts/session").set(resetBearer).expect(401);
    await request(app).get("/api/social/state").set(resetBearer).expect(401);
    await request(app).get("/api/decks/mine").set(resetBearer).expect(401);
    await request(app).get("/api/tracker/summary").set(resetBearer).expect(401);
    await expect(accounts.register({ displayName: "ResetFriend", password: "another durable password", resetCode })).rejects.toThrow(/already has an account/i);
  });

  it("persists account-owned collections and uses one-time recovery to revoke every older session", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "draft-account-recovery-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const options = { catalog, catalogVersion: "test", databasePath: path.join(dir, "test.sqlite") };
    let app = createArenaApp(options);
    const registered = await (app.locals.accountService as AccountService).register({ displayName: "Recoverable", password: "first durable password" });
    const firstBearer = { Authorization: `Bearer ${registered.credential.token}` };
    const second = await (app.locals.accountService as AccountService).login({ username: "Recoverable", password: "first durable password" });
    const secondBearer = { Authorization: `Bearer ${second.credential.token}` };
    await request(app).patch("/api/accounts/profile").set(firstBearer).send({ tag: "#P0LYQ" }).expect(200);
    const collection = { cards: ["knight", "archers"], forms: { archers: ["base"] }, source: "manual" };
    await request(app).put("/api/accounts/collection").set(firstBearer).send({ collection }).expect(200);
    await request(app).post("/api/accounts/collection/import").set(firstBearer).send({}).expect(503, {
      error: "Automatic collection import is not configured on this server.", code: "API_NOT_CONFIGURED",
    });
    app.locals.arenaService.close();

    app = createArenaApp(options);
    cleanup.push(() => app.locals.arenaService.close());
    expect((await request(app).get("/api/accounts/session").set(firstBearer).expect(200)).body).toMatchObject({
      account: { tag: "#P0LYQ", profileId: registered.account.profileId }, collection,
    });
    await request(app).post("/api/accounts/recovery/rotate").set(firstBearer).send({ password: "wrong durable password" }).expect(401);
    const rotated = await request(app).post("/api/accounts/recovery/rotate").set(firstBearer).send({ password: "first durable password" }).expect(200);
    expect(rotated.body.recoveryCode).toMatch(/^DR-/);
    expect(rotated.body.recoveryCode).not.toBe(registered.recoveryCode);
    await request(app).post("/api/accounts/recover").send({
      username: "Recoverable", recoveryCode: registered.recoveryCode, newPassword: "replacement durable password",
    }).expect(401);
    const recovered = await request(app).post("/api/accounts/recover").send({
      username: "Recoverable", recoveryCode: rotated.body.recoveryCode, newPassword: "replacement durable password",
    }).expect(200);
    expect(recovered.body.recoveryCode).toMatch(/^DR-/);
    expect(recovered.body.recoveryCode).not.toBe(registered.recoveryCode);
    await request(app).get("/api/accounts/session").set(firstBearer).expect(401);
    await request(app).get("/api/accounts/session").set(secondBearer).expect(401);
    await request(app).get("/api/accounts/session").set({ Authorization: `Bearer ${recovered.body.credential.token}` }).expect(200);
    await request(app).post("/api/accounts/recover").send({
      username: "Recoverable", recoveryCode: registered.recoveryCode, newPassword: "another durable password",
    }).expect(401);
  });

  it("reopens an accepted battle invitation after either player signs in again, on any device", async () => {
    const app = createArenaApp({ catalog, catalogVersion: "test", databasePath: ":memory:", initialDealMs: 0 });
    cleanup.push(() => app.locals.arenaService.close());
    const accounts = app.locals.accountService as AccountService;
    const host = await accounts.register({ displayName: "HostFriend", password: "a secure local password" });
    const guest = await accounts.register({ displayName: "GuestFriend", password: "another secure password" });
    const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
    const link = await request(app).post("/api/social/friend-links").set(bearer(host.credential.token)).send({ commandId: "link" }).expect(201);
    await request(app).post("/api/social/friend-links/accept").set(bearer(guest.credential.token)).send({ token: link.body.friendLink.token, commandId: "accept-link" }).expect(200);
    const invite = await request(app).post("/api/social/invites").set(bearer(host.credential.token)).send({
      friendId: guest.credential.profileId, commandId: "invite", collection: null,
      settings: { mode: "mega", poolSize: 36, pickSeconds: 15, timerMode: "per_pick", specialForms: true, battleMode: "Friendly 1v1" },
    }).expect(201);
    const inviteId = invite.body.invite.id as string;
    const accepted = await request(app).post(`/api/social/invites/${inviteId}/accept`).set(bearer(guest.credential.token)).send({ collection: null, commandId: "accept" }).expect(200);
    const firstHost = await request(app).get(`/api/social/invites/${inviteId}/session`).set(bearer(host.credential.token)).expect(200);

    const hostAgain = await accounts.login({ username: "HostFriend", password: "a secure local password" });
    const guestAgain = await accounts.login({ username: "GuestFriend", password: "another secure password" });
    const secondHost = await request(app).get(`/api/social/invites/${inviteId}/session`).set(bearer(hostAgain.credential.token)).expect(200);
    const secondGuest = await request(app).get(`/api/social/invites/${inviteId}/session`).set(bearer(guestAgain.credential.token)).expect(200);
    // Both devices of one account hold the same room seat instead of evicting each other.
    expect(secondHost.body.session.credential).toEqual(firstHost.body.session.credential);
    expect(secondGuest.body.session.credential).toEqual(accepted.body.session.credential);
    await request(app).get(`/api/social/invites/${inviteId}/session`).set(bearer(host.credential.token)).expect(200);
  });
  it("befriends only the accounts that already held the club tags, and never anyone who types one in later", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "draft-club-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const databasePath = path.join(dir, "test.sqlite");
    const clubTags = ["#P0LYQ", "#2CGYR", "8QQ2"];
    const open = (tags?: string[]) => {
      const app = createArenaApp({ catalog, catalogVersion: "test", databasePath, ...(tags ? { clubTags: tags } : {}) });
      return { app, accounts: app.locals.accountService as AccountService, close: () => app.locals.arenaService.close() };
    };
    const before = open();
    const olderStranger = await before.accounts.register({ displayName: "OlderStranger", password: "an older secure password" });
    const first = await before.accounts.register({ displayName: "FirstFriend", tag: "#P0LYQ", password: "a secure local password" });
    await before.accounts.register({ displayName: "SecondFriend", tag: "#2CGYR", password: "another secure password" });
    // The stranger's account is older, but it only took the tag after its real holder had it.
    await new Promise((resolve) => setTimeout(resolve, 5));
    before.accounts.updateTag(olderStranger.account.profileId, "#P0LYQ");
    before.close();
    const reset = new DatabaseSync(databasePath);
    reset.exec("DELETE FROM club_account_meta WHERE key='club_owners_recorded'; DELETE FROM club_tag_owners;");
    reset.close();

    const running = open(clubTags);
    const friendsOf = async (accounts: AccountService, username: string, password: string) => (await accounts.login({ username, password })).state.friends.map((friend) => friend.displayName).sort();
    expect(await friendsOf(running.accounts, "FirstFriend", "a secure local password")).toEqual(["SecondFriend"]);
    expect(await friendsOf(running.accounts, "OlderStranger", "an older secure password")).toEqual([]);
    const claimant = await running.accounts.register({ displayName: "Claimant", tag: "#8QQ2", password: "a third secure password" });
    running.accounts.updateTag(first.account.profileId, "#9999");
    running.accounts.updateTag(claimant.account.profileId, "#P0LYQ");
    running.close();

    const restarted = open(clubTags);
    cleanup.push(restarted.close);
    expect(await friendsOf(restarted.accounts, "FirstFriend", "a secure local password")).toEqual(["SecondFriend"]);
    expect(await friendsOf(restarted.accounts, "SecondFriend", "another secure password")).toEqual(["FirstFriend"]);
    expect(await friendsOf(restarted.accounts, "Claimant", "a third secure password")).toEqual([]);
    expect(await friendsOf(restarted.accounts, "OlderStranger", "an older secure password")).toEqual([]);
  });
  it("keeps a reset stand-in account and its friendships when someone else types its tag, and fixes names from saved imports", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "draft-club-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const databasePath = path.join(dir, "test.sqlite");
    const seeded = createArenaApp({ catalog, catalogVersion: "test", databasePath });
    const seedAccounts = seeded.locals.accountService as AccountService;
    const owner = await seedAccounts.register({ displayName: "OwnerFriend", tag: "#P0LYQ", password: "a secure local password" });
    const standIn = await seedAccounts.register({ displayName: "StandIn", tag: "#2CGYR", password: "another secure password" });
    const other = await seedAccounts.register({ displayName: "Typed Rude Name", password: "a third secure password" });
    seedAccounts.saveCollection(other.account.profileId, { cards: [catalog[0]!.key], forms: {}, source: "api", profile: { tag: "#2CGYR", name: "RealInGame", fetchedAt: new Date().toISOString() } });
    (seeded.locals.socialService as SocialService).ensureFriendship(owner.account.profileId, standIn.account.profileId);
    seedAccounts.updateTag(other.account.profileId, "#2CGYR");
    seeded.locals.arenaService.close();
    const edit = new DatabaseSync(databasePath);
    edit.prepare("UPDATE club_accounts SET password_version=-1, password_enabled=0 WHERE profile_id=?").run(standIn.account.profileId);
    edit.prepare("DELETE FROM account_sessions WHERE profile_id=?").run(standIn.account.profileId);
    edit.close();

    const restarted = createArenaApp({ catalog, catalogVersion: "test", databasePath, clubTags: ["#P0LYQ", "#2CGYR"] });
    cleanup.push(() => restarted.locals.arenaService.close());
    const accounts = restarted.locals.accountService as AccountService;
    expect(accounts.list().map((account) => account.username)).toContain("standin");
    expect(accounts.forProfile(other.account.profileId)?.displayName).toBe("RealInGame");
    const friends = (await accounts.login({ username: "OwnerFriend", password: "a secure local password" })).state.friends;
    expect(friends.map((friend) => friend.displayName)).toEqual(["StandIn"]);
  });
  it("limits account creation per connection without counting failed attempts, and stops at the abuse ceiling", async () => {
    const app = createArenaApp({ catalog, catalogVersion: "test", databasePath: ":memory:" });
    cleanup.push(() => app.locals.arenaService.close());
    const register = (displayName: string, password = "a secure local password") => request(app).post("/api/accounts/register").send({ displayName, password, ageOk: true });
    await register("Player0", "short").expect(400);
    for (let index = 0; index < 20; index += 1) await register(`Player${index}`).expect(201);
    await register("Player0").expect(409);
    const refused = await register("OneTooMany").expect(429);
    expect(refused.body.code).toBe("RATE_LIMITED");
    expect(Number(refused.headers["retry-after"])).toBeGreaterThan(0);
    await request(app).post("/api/accounts/login").send({ username: "Player3", password: "a secure local password" }).expect(200);

    const small = createAccountService({ databasePath: ":memory:", social: app.locals.socialService as SocialService, normalizeCollection: (input) => input as never, maxAccounts: 1 });
    cleanup.push(() => small.close());
    await small.register({ displayName: "Only One", password: "a secure local password" });
    await expect(small.register({ displayName: "Second One", password: "a secure local password" })).rejects.toMatchObject({ status: 503, code: "ACCOUNT_LIMIT" });
  });
  it("creates one account when the same name is registered twice at once, and spends a recovery code once", async () => {
    const app = createArenaApp({ catalog, catalogVersion: "test", databasePath: ":memory:" });
    cleanup.push(() => app.locals.arenaService.close());
    const accounts = app.locals.accountService as AccountService;
    const attempts = await Promise.allSettled([1, 2, 3].map(() => accounts.register({ displayName: "SameName", password: "a secure local password" })));
    const created = attempts.filter((attempt) => attempt.status === "fulfilled");
    expect(created).toHaveLength(1);
    expect(attempts.filter((attempt) => attempt.status === "rejected").map((attempt) => (attempt.reason as { code: string }).code)).toEqual(["USERNAME_TAKEN", "USERNAME_TAKEN"]);
    const recoveryCode = created[0]!.value.recoveryCode;
    const recoveries = await Promise.allSettled(["first new password", "second new password"].map((newPassword) => accounts.recover({ username: "SameName", recoveryCode, newPassword })));
    expect(recoveries.map((attempt) => attempt.status).sort()).toEqual(["fulfilled", "rejected"]);
  });
  it("hashes a bounded number of passwords at once and turns the rest away", async () => {
    const hash = createPasswordHasher({ concurrency: 1, maxQueued: 2 });
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => hash("password", "salt")));
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled", "fulfilled", "rejected", "rejected"]);
    expect((await hash("password", "salt")).equals(scryptSync("password", "salt", 32))).toBe(true);
  });
  it("limits how often one session can make the server call the Clash Royale API", async () => {
    const arena = createArenaApp({ catalog, catalogVersion: "test", databasePath: ":memory:" });
    cleanup.push(() => arena.locals.arenaService.close());
    const session = await (arena.locals.accountService as AccountService).register({ displayName: "TagChanger", password: "a secure local password" });
    const change = () => request(arena).patch("/api/accounts/profile").set({ Authorization: `Bearer ${session.credential.token}` }).send({ tag: "#PPP2" });
    for (let index = 0; index < 12; index += 1) await change().expect(200);
    expect((await change().expect(429)).body.code).toBe("RATE_LIMITED");
  });
  it("names an account after the Clash Royale profile it tracks and ignores names typed in the browser", async () => {
    const arena = createArenaApp({ catalog, catalogVersion: "test", databasePath: ":memory:" });
    cleanup.push(() => arena.locals.arenaService.close());
    const accounts = arena.locals.accountService as AccountService;
    const importPlayer = async (tag: unknown) => {
      if (tag === "#9999") throw new CollectionImportError(503, "Clash Royale is unavailable.", "API_UNAVAILABLE");
      return {
        collection: { cards: [catalog[0]!.key], forms: {}, source: "api" as const, profile: { tag: String(tag), name: "InGameName", fetchedAt: new Date().toISOString() } },
        fetchedAt: new Date().toISOString(), expiresAt: new Date().toISOString(), cached: false, stale: false, warnings: [],
      };
    };
    const app = express();
    app.use(express.json());
    app.use(createAccountRouter(accounts, arena.locals.socialService as SocialService, { importPlayer }));
    const session = await accounts.register({ displayName: "TypedName", password: "a secure local password" });
    const bearer = { Authorization: `Bearer ${session.credential.token}` };
    const saved = await request(app).patch("/api/accounts/profile").set(bearer).send({ tag: "#P0LYQ" }).expect(200);
    expect(saved.body.account).toMatchObject({ tag: "#P0LYQ", displayName: "InGameName", username: "typedname" });
    expect(saved.body.collection.cards).toEqual([catalog[0]!.key]);
    const renamed = await request(arena).patch("/api/social/profile").set(bearer).send({ displayName: "Something rude", commandId: "rename" }).expect(200);
    expect(renamed.body.state.profile.displayName).toBe("InGameName");
    expect((await accounts.login({ username: "TypedName", password: "a secure local password" })).account.displayName).toBe("InGameName");
    const offline = await request(app).patch("/api/accounts/profile").set(bearer).send({ tag: "#9999" }).expect(200);
    expect(offline.body).toMatchObject({ account: { tag: "#9999", displayName: "InGameName" }, importError: "Clash Royale is unavailable." });
  });
  it("keeps Google disabled without operator configuration and validates nonce, issuer, audience, expiry, and safe linking when configured", async () => {
    const disabled = createArenaApp({ catalog, catalogVersion: "test", databasePath: ":memory:" });
    cleanup.push(() => disabled.locals.arenaService.close());
    expect((await request(disabled).get("/api/accounts/providers").expect(200)).body.google).toEqual({ enabled: false });
    await request(disabled).post("/api/accounts/google/challenge").send({}).expect(503);

    let nonce = "";
    const app = createArenaApp({
      catalog, catalogVersion: "test", databasePath: ":memory:", googleClientId: "browser-client.apps.googleusercontent.com",
      verifyGoogleIdToken: async (token) => {
        if (token === "rejected") throw new Error("invalid signature");
        return { sub: "google-subject-1", iss: "https://accounts.google.com", aud: "browser-client.apps.googleusercontent.com", exp: Math.floor(Date.now() / 1_000) + 600, nonce, email: "verified@example.test", email_verified: true, name: "Google Friend" };
      },
    });
    cleanup.push(() => app.locals.arenaService.close());
    const agent = request.agent(app);
    let challenge = await agent.post("/api/accounts/google/challenge").send({}).expect(200);
    nonce = challenge.body.nonce;
    await agent.post("/api/accounts/google").send({ credential: "rejected", state: challenge.body.state }).expect(401);
    challenge = await agent.post("/api/accounts/google/challenge").send({}).expect(200);
    nonce = challenge.body.nonce;
    const challengeCookie = String(challenge.headers["set-cookie"]?.[0] ?? "").split(";")[0] ?? "";
    const google = await agent.post("/api/accounts/google").send({ credential: "valid", state: challenge.body.state, ageOk: true }).expect(201);
    // Google sends a real name, and friends would see it.
    expect(google.body.account.displayName).toBe("Player");
    expect(JSON.stringify(google.body)).not.toContain("Google Friend");
    expect(google.body.account).toMatchObject({ profileId: google.body.credential.profileId, tag: null, providers: ["google"], passwordEnabled: false });
    const replay = await request(app).post("/api/accounts/google").set("Cookie", challengeCookie)
      .send({ credential: "valid", state: challenge.body.state }).expect(400);
    expect(replay.body).toMatchObject({ code: "GOOGLE_CHALLENGE_USED" });
    const custom = await (app.locals.accountService as AccountService).register({ displayName: "Custom Friend", password: "custom durable password" });
    challenge = await agent.post("/api/accounts/google/challenge").send({}).expect(200);
    nonce = challenge.body.nonce;
    await agent.post("/api/accounts/google").set({ Authorization: `Bearer ${custom.credential.token}` })
      .send({ credential: "valid", state: challenge.body.state, action: "link" }).expect(409);
    // There is no password to ask for, and the same Google account can start over afterwards.
    await request(app).post("/api/accounts/delete").set({ Authorization: `Bearer ${google.body.credential.token}` }).send({}).expect(200, { ok: true });
    challenge = await agent.post("/api/accounts/google/challenge").send({}).expect(200);
    nonce = challenge.body.nonce;
    const again = await agent.post("/api/accounts/google").send({ credential: "valid", state: challenge.body.state, ageOk: true }).expect(201);
    expect(again.body.account.profileId).not.toBe(google.body.account.profileId);
  });
});
