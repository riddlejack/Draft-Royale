/** The secret part of a friend link, from the whole link or from just that part. */
export function parseFriendLink(value: string) {
  const text = value.trim(); if (!text) return "";
  return new URLSearchParams(text.replace(/^.*#/, "")).get("friend") ?? (/^[A-Za-z0-9_-]{43}$/.test(text) ? text : "");
}
