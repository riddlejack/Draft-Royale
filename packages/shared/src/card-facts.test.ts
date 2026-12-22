import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cardFacts, cardType, hasCardFacts, HITS_AIR, type ArenaCard, type CardFact } from "./index.js";

interface Unit { range?: string; target?: string; count?: string; transport?: string; type?: string }
const read = <T>(name: string) => JSON.parse(readFileSync(new URL(`../../../data/catalog/${name}`, import.meta.url), "utf8")) as T;
const { cards } = read<{ cards: ArenaCard[] }>("arena-catalog.json");
const source = read<{ cards: Record<string, { units: Unit[]; area?: true; flies?: true; hp?: number }> }>("card-facts.sources.json").cards;
const keys = (test: (card: ArenaCard) => boolean) => cards.filter(test).map((card) => card.key);
const having = (fact: CardFact) => keys((card) => cardFacts(card).has(fact));
const count = (unit: Unit) => Number(unit.count?.replace(/\D/g, "") || 1);

describe("card facts", () => {
  it("covers every card in the catalog", () => { expect(keys((card) => !hasCardFacts(card.key))).toEqual([]); });
  it("says how every troop moves and attacks", () => {
    for (const card of cards.filter((entry) => cardType(entry) === "troop")) {
      const facts = cardFacts(card); expect([card.key, facts.has("ground") || facts.has("air"), facts.has("hits-air") || facts.has("hits-ground") || facts.has("hits-buildings")]).toEqual([card.key, true, true]);
    }
  });
  it("agrees with the source on air, range and what the main body hits", () => {
    for (const card of cards.filter((entry) => cardType(entry) !== "spell")) {
      const facts = cardFacts(card); const { units, flies } = source[card.key]!; const main = units.find((unit) => unit.range && unit.target); const where = card.key;
      if (cardType(card) === "troop") expect([where, facts.has("air")]).toEqual([where, Boolean(flies) || units.some((unit) => unit.type === "Troop" && unit.transport === "Air")]);
      if (!main || (!main.type && cardType(card) === "building")) continue;
      if (!/spirit$/.test(card.key) && card.key !== "goblin-hut" && !["barbarian-hut", "tombstone", "goblin-cage", "goblin-drill"].includes(card.key)) expect([where, facts.has(main.range!.startsWith("Melee") ? "melee" : "ranged")]).toEqual([where, true]);
      const hits: CardFact[] = /^Building/.test(main.target!) ? ["hits-buildings"] : /Air/.test(main.target!) ? ["hits-air"] : ["hits-ground", "hits-air"];
      expect([where, hits.some((fact) => facts.has(fact))]).toEqual([where, true]);
    }
  });
  it("agrees with the source on splash, tanks and swarms", () => {
    // Firecracker's shot splits into shrapnel that goes through everything behind; the source files it under single target.
    expect(having("splash").sort()).toEqual([...keys((card) => cardType(card) !== "spell" && Boolean(source[card.key]!.area)), "firecracker"].sort());
    expect(having("tank").sort()).toEqual(keys((card) => (source[card.key]!.hp ?? 0) >= 2500).sort());
    for (const card of cards.filter((entry) => entry.kind === "troop" && (source[entry.key]!.units[0]?.type || "") === "Troop" && count(source[entry.key]!.units[0]!) >= 3)) expect(having("swarm")).toContain(card.key);
  });
  it("sorts damaging spells by cost", () => {
    const cost = (key: string) => cards.find((card) => card.key === key)!.elixir as number;
    expect(having("small-spell").every((key) => cost(key) <= 3)).toBe(true); expect(having("big-spell").every((key) => cost(key) >= 4)).toBe(true);
    expect(keys((card) => card.kind === "spell" && !cardFacts(card).has("small-spell") && !cardFacts(card).has("big-spell")).sort()).toEqual(["clone", "freeze", "goblin-barrel", "graveyard", "mirror", "rage"]);
  });
  it("counts everything the deck checks count against air", () => { expect([...HITS_AIR].filter((key) => !having("hits-air").includes(key))).toEqual([]); });
  it("still places a card nobody has described yet", () => {
    const next = (kind: string, families: string[] = []) => [...cardFacts({ key: "brand-new", kind, families })];
    expect(next("troop")).toEqual(["ground"]); expect(next("troop", ["flying", "anti-air"])).toEqual(["air", "hits-air"]); expect(next("spell")).toEqual([]);
  });
});
