/** What cards do in a deck, by card key. */

/** Troops and buildings that can hit air. */
export const HITS_AIR: ReadonlySet<string> = new Set(["archers", "minions", "witch", "musketeer", "baby-dragon", "wizard", "spear-goblins", "minion-horde", "ice-wizard", "princess", "three-musketeers", "ice-spirit", "fire-spirit", "inferno-dragon", "mega-minion", "dart-goblin", "goblin-gang", "electro-wizard", "hunter", "executioner", "night-witch", "bats", "zappies", "rascals", "flying-machine", "magic-archer", "electro-dragon", "firecracker", "archer-queen", "skeleton-dragons", "mother-witch", "electro-spirit", "phoenix", "little-prince", "goblinstein", "spirit-empress", "heal-spirit", "tesla", "inferno-tower", "goblin-hut", "furnace"]);
/** They hit air once and are gone, which stops nothing by itself. */
const ONE_HIT = new Set(["ice-spirit", "fire-spirit", "electro-spirit", "heal-spirit"]);
export const defendsAir = (key: string) => HITS_AIR.has(key) && !ONE_HIT.has(key);
/** Tornado counts: decks built on it clear swarms without a second small spell. */
export const SMALL_SPELLS: ReadonlySet<string> = new Set(["zap", "the-log", "giant-snowball", "barbarian-barrel", "arrows", "royal-delivery", "goblin-curse", "tornado"]);
export const BIG_SPELLS: ReadonlySet<string> = new Set(["fireball", "poison", "rocket", "lightning", "earthquake", "void"]);
export const OTHER_SPELLS: ReadonlySet<string> = new Set(["vines", "freeze"]);
export const DEFENSIVE_BUILDINGS: ReadonlySet<string> = new Set(["cannon", "goblin-hut", "inferno-tower", "bomb-tower", "barbarian-hut", "tesla", "tombstone", "furnace", "goblin-cage"]);

/** The newest cards these lists know. A deck with a newer one is not told what it lacks. */
const NEWEST: Record<number, number> = { 26: 26000108, 27: 27000013, 28: 28000026 };
export const roleKnown = (id: number) => id <= (NEWEST[Math.floor(id / 1_000_000)] ?? 0);
