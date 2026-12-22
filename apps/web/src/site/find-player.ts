import type { SearchHit } from "@draft-royale/shared";

const TAG = /^[0289PYLQGRJCUV]{3,14}$/;
const asTag = (value: string) => { const tag = value.toUpperCase().replace(/O/g, "0"); return TAG.test(tag) ? `#${tag}` : null; };
/** What was typed or pasted, without the invisible marks chat apps and the game put around names and tags. */
export const plainText = (value: string) => value.normalize("NFKC").replace(/\p{Cf}/gu, "").trim();
/** Accepts "#2PP", "# 2pp", "O" typed for zero, and a link to a player's page. Null when it cannot be a tag. */
export function cleanTag(value: string) {
  const text = plainText(value);
  const linked = /^(?:https?:\/\/|[\w-]+(?:\.[\w-]+)+\/)/i.test(text) && text.match(/(?:\/(?:p|player|players|profile)\/|[?&]tag=)(?:#|%23)?([0-9a-z]+)/i)?.[1];
  if (linked) return asTag(linked);
  return asTag(text.startsWith("#") ? text.replace(/^#+|\s/g, "") : text);
}

/** Text that can only be a tag or a link, so there is no name to look for first. "Lucy" is left to the name search. */
export const isTagOnly = (value: string) => { const text = plainText(value); return /^#|^https?:|\w\.\w+\//i.test(text) || (/[0289]/.test(text) && text.length >= 6 && cleanTag(text) !== null); };

export type Choice = { pick: { tag: string; name?: string } } | { /** More than one player fits, so the visitor picks. */ choose: true } | { problem: string };
export function choosePlayer(value: string, hits: readonly SearchHit[]): Choice {
  const text = plainText(value).toLowerCase(); const tag = cleanTag(value);
  if (isTagOnly(value)) return tag ? { pick: { tag } } : { problem: "That is not a player tag" };
  // A word such as "Pup" can be both, so names win over reading it as a tag.
  const named = hits.filter((hit) => hit.name.toLowerCase() === text);
  if (named.length === 1 || (!named.length && hits.length === 1)) return { pick: named[0] ?? hits[0]! };
  if (hits.length) return { choose: true };
  return tag ? { pick: { tag } } : { problem: "Name not found. Try the #TAG" };
}
