/** `next`, but with every part that has not changed taken from `previous`, so a new snapshot of a room only redraws what is different in it. */
export function share<T>(previous: unknown, next: T): T {
  if (Object.is(previous, next)) return next;
  if (Array.isArray(previous) && Array.isArray(next)) {
    const merged = next.map((item, index) => share(previous[index], item) as unknown);
    return (merged.length === previous.length && merged.every((item, index) => item === previous[index]) ? previous : merged) as T;
  }
  if (previous && next && typeof previous === "object" && typeof next === "object" && !Array.isArray(previous) && !Array.isArray(next)) {
    const before = previous as Record<string, unknown>; const keys = Object.keys(next);
    const merged = Object.fromEntries(keys.map((key) => [key, share(before[key], (next as Record<string, unknown>)[key])]));
    return (keys.length === Object.keys(before).length && keys.every((key) => key in before && merged[key] === before[key]) ? previous : merged) as T;
  }
  return next;
}
