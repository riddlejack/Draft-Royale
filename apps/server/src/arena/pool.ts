import type { ArenaCard } from "@draft-royale/shared";

export const winConditions: ReadonlySet<string> = new Set(["hog-rider", "giant", "golem", "balloon", "lava-hound", "royal-giant", "x-bow", "mortar", "goblin-barrel", "graveyard", "miner", "battle-ram", "ram-rider", "wall-breakers", "royal-hogs", "electro-giant", "goblin-giant", "goblin-drill", "elixir-golem", "skeleton-barrel", "three-musketeers", "rune-giant"]);
export const smallSpells: ReadonlySet<string> = new Set(["zap", "the-log", "arrows", "giant-snowball", "barbarian-barrel", "royal-delivery", "earthquake", "tornado", "goblin-curse", "vines"]);
export const bigSpells: ReadonlySet<string> = new Set(["fireball", "poison", "rocket", "lightning", "void"]);

export type PoolRole = "win" | "small" | "big" | "building" | "air";
/** A card counts for one role only, so a board that meets every number has that many different cards for it. */
export const poolRoleOf = (card: ArenaCard): PoolRole | null =>
  winConditions.has(card.key) ? "win"
    : smallSpells.has(card.key) ? "small"
      : bigSpells.has(card.key) ? "big"
        : card.kind === "building" && card.key !== "elixir-collector" ? "building"
          // Spirits reach air but die doing it, so they do not hold off an air deck.
          : card.kind !== "spell" && card.families.includes("anti-air") && !card.families.includes("spirit") ? "air"
            : null;

/** How many of each a Mega board holds at the smallest (16) and largest (36) size: enough for two decks, with a choice on big boards. */
const quotas: { role: PoolRole; least: number; most: number }[] = [
  { role: "win", least: 2, most: 5 },
  { role: "small", least: 2, most: 4 },
  { role: "big", least: 2, most: 3 },
  { role: "building", least: 2, most: 3 },
  { role: "air", least: 4, most: 8 },
];
export const poolQuotas = (size: number): Record<PoolRole, number> => {
  const share = Math.max(0, Math.min(1, (size - 16) / 20));
  return Object.fromEntries(quotas.map(({ role, least, most }) => [role, Math.round(least + (most - least) * share)])) as Record<PoolRole, number>;
};

/**
 * Puts the cards two decks cannot do without at the front of a shuffled list; taking the first `size` cards then deals a fair board.
 * Filters that leave fewer of a role simply give what there is. `usableBy` counts the players who may draft the card:
 * essentials both can take come first, and a card nobody can take comes last.
 */
export const essentialsFirst = (shuffled: readonly string[], cards: ReadonlyMap<string, ArenaCard>, size: number, usableBy: (key: string) => number, preferShared = false): string[] => {
  const usable = new Map(shuffled.map((key) => [key, usableBy(key)]));
  const byUse = (rank: (count: number) => number) => (left: string, right: string) => rank(usable.get(right)!) - rank(usable.get(left)!);
  const wanted = poolQuotas(size);
  const front: string[] = [];
  for (const { role } of quotas) {
    front.push(...shuffled.filter((key) => { const card = cards.get(key); return card && usable.get(key)! > 0 && poolRoleOf(card) === role; }).sort(byUse((count) => count)).slice(0, wanted[role]));
  }
  const taken = new Set(front);
  return [...front, ...shuffled.filter((key) => !taken.has(key)).sort(byUse((count) => preferShared ? count : Math.min(1, count)))];
};
