/** Names a deck by the card it wins with. First match wins, so heavier commitments outrank support cards. */
const WIN_CONDITIONS: ReadonlyArray<readonly [id: number, name: string]> = [
  [26000009, "Golem"], [26000029, "Lava Hound"], [26000085, "Electro Giant"], [26000067, "Elixir Golem"], [27000008, "X-Bow"],
  [26000028, "Three Musketeers"], [26000060, "Goblin Giant"], [26000024, "Royal Giant"], [28000010, "Graveyard"], [26000006, "Balloon"],
  [27000002, "Mortar"], [26000021, "Hog Rider"], [26000059, "Royal Hogs"], [27000013, "Goblin Drill"], [26000051, "Ram Rider"],
  [26000003, "Giant"], [26000036, "Battle Ram"], [28000004, "Goblin Barrel"], [26000033, "Sparky"], [26000004, "P.E.K.K.A"],
  [26000055, "Mega Knight"], [26000058, "Wall Breakers"], [26000032, "Miner"], [26000056, "Skeleton Barrel"], [26000043, "Elite Barbarians"],
  [26000047, "Royal Recruits"],
];
const OTHER = WIN_CONDITIONS.length;
/** Newer win conditions. They follow "Other" because stored rows refer to archetypes by position; only ever add to the end. */
const LATER: ReadonlyArray<readonly [id: number, name: string]> = [[26000107, "Minion Giant"], [26000101, "Rune Giant"]];
export const ARCHETYPES: readonly string[] = [...WIN_CONDITIONS.map(([, name]) => name), "Other", ...LATER.map(([, name]) => name)];
/** The cards a deck is built to win with; levels on these matter most. */
export const WIN_CONDITION_IDS: ReadonlySet<number> = new Set([...WIN_CONDITIONS, ...LATER].map(([id]) => id));
const rank = new Map(WIN_CONDITIONS.map(([id], index) => [id, index]));
/** Index into ARCHETYPES for a set of card ids. */
export function archetypeIndex(ids: Iterable<number>): number {
  let best = OTHER; let later = -1;
  for (const id of ids) {
    best = Math.min(best, rank.get(id) ?? best);
    const extra = LATER.findIndex(([known]) => known === id);
    if (extra >= 0) later = later < 0 ? extra : Math.min(later, extra);
  }
  return best === OTHER && later >= 0 ? OTHER + 1 + later : best;
}
