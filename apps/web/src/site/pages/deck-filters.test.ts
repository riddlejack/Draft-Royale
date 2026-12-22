import { describe, expect, it } from "vitest";
import type { DeckShelf, FitDeck, SiteDeck, SiteForm } from "@draft-royale/shared";
import { forMe, groupFor, modeGroups, readFilters, sift, tally, writeFilters } from "./deck-filters";

const deck = (name: string, first: number, elixir: number, games: number, winRate: number, over: Partial<SiteDeck> & { forms?: SiteForm[] } = {}): SiteDeck =>
  ({ key: name, name, archetype: "Hog Rider", elixir, labels: [], stat: games ? { games, players: games / 10, winRate, usage: 0 } : null, cards: Array.from({ length: 8 }, (_, slot) => ({ id: first + slot, form: over.forms?.[slot] ?? "base" })), ...over });
const A = deck("a", 1, 2.8, 5000, 0.53, { forms: ["evolution", "hero"] }); const B = deck("b", 5, 3.4, 200, 0.6, { forms: ["evolution"] }); const C = deck("c", 20, 4.2, 60, 0.55, { archetype: "Golem" }); const D = deck("d", 30, 3.9, 0, 0);
const ALL = [A, B, C, D]; const champions = new Set([22]);
const names = (search: string) => sift(ALL, readFilters(search), champions).map((entry) => entry.name).join("");

describe("deck filters", () => {
  it("keep their place in the address", () => {
    for (const search of ["", "?mine=on", "?mine=close&with=1,2&without=9&type=Golem,Hog+Rider&elixir=2&forms=evolution,champion&games=100&sort=games&dir=asc", "?sort=elixir&dir=desc", "?dir=asc"]) expect(writeFilters(readFilters(search)), search).toBe(search);
    expect(writeFilters(readFilters("?elixir=9&forms=x&sort=nope&with=a&games=-4&dir=up"))).toBe("");
    expect(readFilters("?sort=cheap")).toMatchObject({ sort: "elixir", direction: "asc" });
  });
  it("narrow by cards, kind, elixir, special cards and games", () => {
    expect([names("?with=5"), names("?without=5"), names("?with=1,20"), names("?type=Golem"), names("?type=Golem,Hog+Rider"), names("?elixir=4"), names("?games=200")]).toEqual(["ab", "cd", "", "c", "abcd", "c", "ab"]);
    expect([names("?forms=evolution"), names("?forms=evolution,hero"), names("?forms=champion"), names("?forms=none")]).toEqual(["ab", "a", "c", "d"]);
  });
  it("sort either way round and never lead with a few lucky games", () => {
    expect([names(""), names("?dir=asc"), names("?sort=games"), names("?sort=games&dir=asc"), names("?sort=elixir"), names("?sort=elixir&dir=desc"), names("?sort=wins")]).toEqual(["abcd", "dcba", "abcd", "dcba", "abdc", "cdba", "bacd"]);
  });
  it("hand back the same decks, so tiles are not drawn again", () => { expect(sift(ALL, readFilters("?sort=games"), champions)[0]).toBe(A); expect(ALL.map((entry) => entry.name).join("")).toBe("abcd"); });
  it("count what each choice would leave beside the other filters", () => {
    const { types, elixir, forms, games } = tally(ALL, readFilters("?type=Golem"), champions);
    expect(types).toEqual([["Hog Rider", 3], ["Golem", 1]]); expect(elixir).toEqual([0, 0, 0, 1]); expect(Object.fromEntries(forms)).toEqual({ evolution: 0, hero: 0, champion: 1, none: 0 }); expect(games).toEqual([1, 0, 0, 0, 0]);
  });
  it("split decks into ready and nearly there for one account", () => {
    const fit = (entry: SiteDeck): FitDeck => ({ ...entry, fit: 90, status: entry === A ? "ready" : entry === B ? "close" : "far", averageLevel: 14, missing: [], lockedForms: [], upgrades: [] });
    const { ready, close } = forMe(ALL, fit); expect([ready.map((entry) => entry.name), close.map((entry) => entry.name)]).toEqual([["a"], ["b"]]);
    expect(forMe([C, D], fit)).toMatchObject({ ready: [], close: [{ name: "c" }, { name: "d" }] });
  });
});

describe("mode groups", () => {
  const shelf = (key: string, label: string, kind: DeckShelf["kind"], over: Partial<DeckShelf> = {}): DeckShelf => ({ key, label, kind, live: true, games: 10, updatedAt: null, count: 1, levelsMatter: true, preview: [], ...over });
  const groups = modeGroups([shelf("ranked", "Ranked", "meta", { steps: [{ key: "ranked-7", label: "Ultimate Champion", games: 5, count: 3 }] }), shelf("ladder", "Trophy Road", "meta"), shelf("event-1", "Classic 1v1", "event"), shelf("classics", "Famous decks", "classic", { live: false }), shelf("twenty-wins", "20-win decks", "challenge", { live: false }), shelf("2v2", "2v2", "meta"), shelf("challenge", "Classic & Grand Challenge", "challenge")]);
  it("never mix events, modes and famous decks", () => {
    expect(groups.map((group) => [group.label, group.choices.map((choice) => choice.label)])).toEqual([["All", []], ["Ranked", ["All leagues", "Ultimate Champion"]], ["Trophy Road", ["Trophy Road"]], ["Events", ["Classic 1v1"]], ["Other modes", ["2v2", "Classic & Grand Challenge"]], ["Famous", ["Famous decks", "20-win decks"]]]);
  });
  it("place an address before the shelves are known", () => {
    const none = modeGroups([]);
    expect(["all", "ranked", "ranked-7", "ladder-9000", "event-72000538", "classics", "twenty-wins", "war"].map((key) => groupFor(key, none))).toEqual(["all", "ranked", "ranked", "ladder", "events", "famous", "famous", "modes"]);
    expect(groupFor("event-1", groups)).toBe("events");
  });
});
