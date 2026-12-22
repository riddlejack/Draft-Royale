import type { Ledger } from "./store.js";

export interface FriendlyMode {
  id: number;
  label: string;
  /** Two against two. */
  duo: boolean;
  /** True when friends can bring any deck, so a deck drafted on the site can be played there. */
  ownDeck: boolean;
  games: number;
  lastSeen: number;
}
const DAY = 86_400_000;
const NAMES: Record<number, string> = {
  72000007: "1v1", 72000014: "2v2", 72000232: "7x Elixir", 72000032: "Triple Elixir", 72000286: "2v2 Triple Elixir", 72000011: "Double Elixir",
  72000031: "Overtime", 72000071: "Rage", 72000091: "Heist", 72000033: "Ramp Up", 72000050: "Touchdown Draft", 72000051: "2v2 Touchdown Draft",
  72000005: "Draft", 72000042: "Mega Draft", 72000194: "Triple Draft", 72000254: "Mirror", 72000087: "Classic Decks", 72000314: "Duel", 72000505: "C.H.A.O.S Draft",
};
export const friendlyLabel = (id: number, name: string) => NAMES[id]
  ?? name.replace(/^TeamVsTeam_?/, "2v2 ").replace(/_?Friendly$/, "").replace(/^RR_/, "").replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim();

/**
 * Friendly modes open right now. A mode counts as closed once it has been quiet for far longer than its usual
 * gap between games, so a busy event drops off within a day of ending and a rare permanent mode stays listed.
 */
export function openFriendlyModes(ledger: Ledger, now = Date.now()): FriendlyMode[] {
  const rows = ledger.all<{ id: number; name: string; own: number; duo: number; n: number; last: number; days: number }>(
    `SELECT f.mode id, m.name, f.own, f.duo, sum(f.n) n, max(f.last) last, count(DISTINCT f.day) days
     FROM friendly_day f JOIN mode m ON m.id=f.mode WHERE f.day>=? GROUP BY f.mode, f.own, f.duo`, Math.floor(now / DAY) - 7);
  return rows.filter((row) => row.n >= 5).flatMap((row) => {
    const usualGap = row.days * DAY / row.n;
    if (now - row.last > Math.min(4 * DAY, Math.max(DAY, usualGap * 8))) return [];
    return [{ id: row.id, label: friendlyLabel(row.id, row.name), duo: row.duo === 1, ownDeck: row.own === 1, games: row.n, lastSeen: row.last }];
  }).sort((a, b) => b.games - a.games);
}
