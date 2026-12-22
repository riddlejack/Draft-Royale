import type { SearchHit } from "@draft-royale/shared";
import { describe, expect, it } from "vitest";
import { choosePlayer, cleanTag, isTagOnly } from "./find-player";

const hit = (tag: string, name: string): SearchHit => ({ tag, name, clan: null, trophies: null });

describe("player box", () => {
  it("reads a tag however it was typed or pasted", () => {
    for (const text of ["#2PP0PP", "2pp0pp", " #2PPOPP ", "# 2PP0PP", "#2PP 0PP", "2PP0PP\u200e", "\u2066#2PP0PP\u2069", "\uff032PP0PP", "https://royaleapi.com/player/2PP0PP", "royaleapi.com/player/2PP0PP/battles", "https://draft-royale.com/p/2PP0PP", "https://link.clashroyale.com/invite/friend/en?tag=2PP0PP&token=abc"]) expect(cleanTag(text), text).toBe("#2PP0PP");
    for (const text of ["", "#", "#ZZZ12", "Mohamed Light", "lucy p", "https://royaleapi.com/decks/popular"]) expect(cleanTag(text), text).toBeNull();
  });
  it("looks for a name first unless the text can only be a tag", () => {
    for (const text of ["#PUP", "2PP0PP", "https://royaleapi.com/player/2PP0PP"]) expect(isTagOnly(text), text).toBe(true);
    for (const text of ["Pup", "lucy", "Player 1", "Mr. Fox"]) expect(isTagOnly(text), text).toBe(false);
  });
  it("opens the one player a name can mean and asks when it is shared", () => {
    expect(choosePlayer("pup", [hit("#2PP", "Pup"), hit("#8PP", "Puppy")])).toEqual({ pick: hit("#2PP", "Pup") });
    expect(choosePlayer("moham", [hit("#2PP", "Mohamed")])).toEqual({ pick: hit("#2PP", "Mohamed") });
    expect(choosePlayer("Pup", [hit("#2PP", "Pup"), hit("#8PP", "pup")])).toEqual({ choose: true });
    expect(choosePlayer("pu", [hit("#2PP", "Pup"), hit("#8PP", "Puppy")])).toEqual({ choose: true });
  });
  it("falls back to reading a word as a tag, and says which kind of text was wrong", () => {
    expect(choosePlayer("lucy", [])).toEqual({ pick: { tag: "#LUCY" } });
    expect(choosePlayer("#ZZZ12", [])).toEqual({ problem: "That is not a player tag" });
    expect(choosePlayer("Nobody", [])).toHaveProperty("problem", "Name not found. Try the #TAG");
  });
});
