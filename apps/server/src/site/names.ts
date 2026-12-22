import type { SiteCard } from "@draft-royale/shared";
import { ARCHETYPES, archetypeIndex } from "@draft-royale/ledger";

export interface CardInfo { id: number; key: string; name: string; elixir: number | null; champion: boolean; evolution: boolean; hero: boolean }
export type CardIndex = ReadonlyMap<number, CardInfo>;

/** What players call a card when it is the second word of a deck name. */
const SHORT: Record<string, string> = {
  "hog-rider": "Hog", "electro-wizard": "E-Wiz", "inferno-dragon": "Inferno", "mega-knight": "Mega Knight", "electro-dragon": "E-Dragon",
  "elixir-collector": "Pump", "barbarian-barrel": "Barrel", "goblin-gang": "Gang", "giant-snowball": "Snowball", "the-log": "Log",
  "royal-recruits": "Recruits", "magic-archer": "Magic Archer", "skeleton-army": "Skarmy", "elite-barbarians": "E-Barbs", "rocket": "Rocket",
};
/** Cards that tell one deck from another, most telling first. */
const TELLING = [
  "goblinstein", "boss-bandit", "barbarian-king", "skeleton-king", "archer-queen", "golden-knight", "monk", "mighty-miner", "little-prince", "minion-giant", "rune-giant", "ronin",
  "spirit-empress", "pekka", "mega-knight", "night-witch", "prince", "lumberjack", "giant-skeleton", "electro-dragon", "witch", "executioner", "phoenix", "mother-witch",
  "bowler", "goblin-machine", "ice-wizard", "electro-wizard", "magic-archer", "cannon-cart", "hunter", "inferno-dragon", "elite-barbarians", "royal-recruits", "miner", "wall-breakers",
  "firecracker", "fisherman", "musketeer", "wizard", "flying-machine", "baby-dragon", "dark-prince", "mini-pekka", "battle-healer", "skeleton-dragons", "royal-ghost", "bandit",
  "goblin-demolisher", "barbarians", "minion-horde", "berserker", "zappies", "rascals", "princess", "dart-goblin", "valkyrie", "freeze", "clone", "mirror", "rage", "void", "vines",
  "earthquake", "rocket", "lightning", "poison", "tornado", "goblin-curse", "elixir-collector", "bomb-tower", "inferno-tower", "tesla", "goblin-hut", "furnace", "barbarian-hut", "goblin-cage",
  "cannon", "tombstone", "knight", "archers", "guards", "skeleton-army", "goblin-gang", "mega-minion", "suspicious-bush", "minions", "bats", "bomber", "ice-golem", "goblins", "spear-goblins",
  "fireball", "arrows", "royal-delivery", "electro-spirit", "ice-spirit", "fire-spirit", "heal-spirit", "skeletons", "barbarian-barrel", "giant-snowball", "the-log", "zap",
];
const telling = new Map(TELLING.map((key, index) => [key, index]));
/** Signature partners checked before the general order. */
const PARTNERS: Record<string, readonly string[]> = {
  golem: ["night-witch", "lumberjack", "prince"], "royal-giant": ["fisherman", "hunter", "mother-witch"], "electro-giant": ["golden-knight", "goblin-cage", "bowler"],
  "goblin-giant": ["sparky", "pekka"], miner: ["wall-breakers", "poison", "rocket"], "goblin-drill": ["wall-breakers", "mighty-miner"], "ram-rider": ["pekka", "mega-knight"],
  "battle-ram": ["pekka", "royal-ghost"], "x-bow": ["tesla"], sparky: ["mini-pekka", "electro-wizard"], "wall-breakers": ["mega-knight", "pekka"], "lava-hound": ["skeleton-dragons", "inferno-dragon"],
};
const BAIT = ["princess", "goblin-gang", "dart-goblin", "rascals", "skeleton-army", "spear-goblins", "goblins", "bats", "minion-horde", "goblin-barrel", "skeleton-barrel", "suspicious-bush"];

export const averageElixir = (cards: readonly SiteCard[], index: CardIndex) => {
  const costs = cards.flatMap((card) => index.get(card.id)?.elixir ?? []);
  return costs.length ? Math.round(costs.reduce((sum, cost) => sum + cost, 0) / costs.length * 10) / 10 : 0;
};
export const archetypeOf = (cards: readonly SiteCard[]) => ARCHETYPES[archetypeIndex(cards.map((card) => card.id))]!;

/** Names from plainest to most specific, so that a list can give each deck the shortest one still free. */
export function deckNames(cards: readonly SiteCard[], index: CardIndex): string[] {
  const infos = cards.map((card) => index.get(card.id) ?? { id: card.id, key: String(card.id), name: "Card", elixir: null, champion: false, evolution: false, hero: false });
  const keys = new Set(infos.map((card) => card.key));
  const has = (...wanted: string[]) => wanted.every((key) => keys.has(key));
  const count = (wanted: readonly string[]) => wanted.filter((key) => keys.has(key)).length;
  const short = (key: string) => SHORT[key] ?? infos.find((card) => card.key === key)?.name ?? key;
  const order = infos.map((card) => card.key).sort((a, b) => (telling.get(a) ?? 0) - (telling.get(b) ?? 0));
  const elixir = averageElixir(cards, index).toFixed(1);
  const archetype = archetypeOf(cards);
  const lead = infos.find((card) => card.name === archetype)?.key ?? order[0]!;
  const leadName = infos.find((card) => card.key === lead)?.name ?? archetype;

  let base: string | null = null; let used: string[] = [lead];
  const call = (name: string, ...with_: string[]) => { if (base === null) { base = name; used = with_; } };
  if (has("lava-hound", "balloon")) call("LavaLoon", "lava-hound", "balloon");
  if (lead === "balloon" && has("lumberjack")) call("LumberLoon", "balloon", "lumberjack");
  if (lead === "balloon" && has("miner")) call("Miner Balloon", "balloon", "miner");
  if (lead === "graveyard" && has("tornado") && count(["baby-dragon", "ice-wizard", "valkyrie", "executioner", "bowler"]) >= 2) call("Splashyard", "graveyard", "tornado", "baby-dragon", "ice-wizard");
  if (lead === "graveyard" && has("freeze")) call("Graveyard Freeze", "graveyard", "freeze");
  if (lead === "golem" && has("night-witch")) call("Golem Night Witch", "golem", "night-witch");
  if (lead === "giant" && has("prince", "dark-prince")) call("Giant Double Prince", "giant", "prince", "dark-prince");
  if (lead === "elixir-golem" && has("battle-healer")) call("Elixir Golem Healer", "elixir-golem", "battle-healer");
  if (lead === "hog-rider" && has("earthquake")) call("Hog Earthquake", "hog-rider", "earthquake");
  if (lead === "hog-rider" && has("executioner", "tornado")) call("Hog ExeNado", "hog-rider", "executioner", "tornado");
  if (lead === "royal-hogs" && has("royal-recruits")) call("Royal Hogs Recruits", "royal-hogs", "royal-recruits");
  if (lead === "royal-hogs" && has("earthquake")) call("Royal Hogs Earthquake", "royal-hogs", "earthquake");
  if (has("pekka") && count(["battle-ram", "ram-rider", "bandit", "royal-ghost"]) >= 2 && ["battle-ram", "ram-rider", "pekka"].includes(lead)) call("P.E.K.K.A Bridge Spam", "pekka", "battle-ram", "bandit", "royal-ghost");
  if (has("mega-knight") && ["goblin-barrel", "mega-knight", "wall-breakers", "miner", "skeleton-barrel"].includes(lead) && count(BAIT) >= 3) call("Mega Knight Bait", "mega-knight", "goblin-barrel");
  if (lead === "goblin-barrel" && count(BAIT) >= 3 && has("the-log")) call("Log Bait", "goblin-barrel", "the-log", "princess", "goblin-gang");
  if (lead === "mortar" && count(BAIT) >= 3) call("Mortar Bait", "mortar", "goblin-gang");
  if (lead === "wall-breakers" && has("miner")) call("Miner Wall Breakers", "miner", "wall-breakers");
  if (lead === "x-bow") call(`X-Bow ${elixir}`, "x-bow", "tesla");
  if (Number(elixir) <= 3 && ["hog-rider", "balloon", "miner", "mortar", "royal-giant", "goblin-drill", "minion-giant", "wall-breakers"].includes(lead)) {
    const partner = PARTNERS[lead]?.find((key) => keys.has(key));
    if (!partner) call(`${leadName} ${elixir} Cycle`, lead);
  }
  if (base === null) {
    const partner = PARTNERS[lead]?.find((key) => keys.has(key)) ?? order.find((key) => key !== lead)!;
    call(`${leadName} ${short(partner)}`, lead, partner);
  }
  const rest = order.filter((key) => !used.includes(key));
  const stem = base!;
  const out = [stem];
  // "Hog Rider 2.6 Cycle" becomes "Hog Rider Mighty Miner", not a longer version of itself.
  const root = stem.endsWith(" Cycle") ? leadName : stem;
  for (const key of rest) out.push(`${root} ${short(key)}`);
  for (let a = 0; a < rest.length; a += 1) for (let b = a + 1; b < rest.length; b += 1) out.push(`${root} ${short(rest[a]!)} ${short(rest[b]!)}`);
  return out;
}

const baseKey = (cards: readonly SiteCard[]) => cards.map((card) => card.id).sort((a, b) => a - b).join("-");
export { baseKey };
/** Gives every deck one name for the whole site; the first decks added get the plainest names. */
export class DeckNames {
  private readonly byDeck = new Map<string, string>();
  private readonly taken = new Set<string>();
  constructor(private readonly index: CardIndex) {}
  claim(cards: readonly SiteCard[], preferred?: string): string {
    const key = baseKey(cards);
    const known = this.byDeck.get(key);
    if (known) return known;
    const options = deckNames(cards, this.index);
    const name = [...(preferred ? [preferred] : []), ...options].find((option) => !this.taken.has(option.toLowerCase())) ?? options[0]!;
    this.byDeck.set(key, name); this.taken.add(name.toLowerCase());
    return name;
  }
  /** For one-off decks: the known name, else the plainest that is not another deck's. */
  read(cards: readonly SiteCard[]): string {
    const options = deckNames(cards, this.index);
    return this.byDeck.get(baseKey(cards)) ?? options.find((option) => !this.taken.has(option.toLowerCase())) ?? options[0]!;
  }
}
