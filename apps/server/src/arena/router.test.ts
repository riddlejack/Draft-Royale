import express from "express";
import request from "supertest";
import { expect, it } from "vitest";
import { createArenaRouter } from "./router.js";
import type { ArenaService } from "./service.js";

it("gives each seat its own request allowance, so players behind one address do not block each other", async () => {
  const app = express().use(createArenaRouter({} as ArenaService)).use((call, response) => { response.sendStatus(call.header("authorization")?.includes("made up") ? 401 : 200); });
  const statuses = async (token: string | null, count: number) => (await Promise.all(Array.from({ length: count }, () => { const call = request(app).get("/api/arena/nothing"); return token ? call.set("Authorization", `Bearer ${token}`) : call; }))).map((entry) => entry.status);
  const seats = ["one", "two", "three"];
  for (const seat of seats) await statuses(seat, 1);
  for (const seat of seats) expect(await statuses(seat, 59)).not.toContain(429);
  expect(await statuses("one", 1)).toEqual([429]);
  expect(await statuses(null, 50)).not.toContain(429);
  for (let guess = 0; guess < 7; guess += 1) await statuses(`made up ${guess}`, 1);
  expect(await statuses("made up again", 1)).toEqual([429]);
  expect(await statuses(null, 1)).toEqual([429]);
});
