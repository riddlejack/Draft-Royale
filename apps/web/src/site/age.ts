import { storage } from "../arena/client";

/** Accounts and friends are for people this old. Drafting and looking up players are for everyone. */
export const MIN_AGE = 13;
const YOUNG_FOR_MS = 24 * 60 * 60_000;

/** Whether someone born in that month has turned 13. Their birthday this month may still be ahead, so the month itself does not count. */
export function isOldEnough(year: number, month: number, today = new Date()) {
  return (today.getFullYear() - year) * 12 + (today.getMonth() + 1 - month) > MIN_AGE * 12;
}
/** Only the outcome is kept, never the date. "young" lasts a day, so the question cannot simply be tried again but a shared computer is not closed to others for good. */
export type Age = "ok" | "young" | null;
export function readAge(now = Date.now()): Age {
  const kept = storage.get<{ ok: boolean; at: number } | null>("age", null);
  return !kept ? null : kept.ok ? "ok" : now - kept.at < YOUNG_FOR_MS ? "young" : null;
}
export function keepAge(ok: boolean) { storage.set("age", { ok, at: Date.now() }); }
