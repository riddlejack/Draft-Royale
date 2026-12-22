import { useCallback, useEffect, useState } from "react";
import type { SiteDeck } from "@draft-royale/shared";

export class SiteApiError extends Error { constructor(message: string, readonly status: number) { super(message); } }
/** `data` is the last answer. It stays while a newer one is on its way, so a page seen before is there at once. */
interface Entry { at: number; value: Promise<unknown>; data?: unknown }
const cache = new Map<string, Entry>();
/** Counted either way: a page can come from a server whose clock is ahead of this device. */
const FRESH_MS = 60_000; const MAX_ENTRIES = 150;
function put(url: string, entry: Entry) { cache.delete(url); cache.set(url, entry); if (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value!); }
const settle = (url: string, data: unknown, at = Date.now()) => put(url, { at, data, value: Promise.resolve(data) });

/** Answers that came with the page itself. */
export function seedAnswers(data: Record<string, unknown>, at: number) { for (const [url, value] of Object.entries(data)) settle(url, value, at); }
export const forgetAnswers = () => cache.clear();
/** The last answer for an address, however old. */
export const peek = <T>(url: string) => cache.get(url)?.data as T | undefined;
/** A deck that was in a list already, for showing its cards while the rest of its page loads. */
export function knownDeck(key: string): SiteDeck | null {
  const page = peek<{ deck: SiteDeck }>(`/api/site/deck/${encodeURIComponent(key)}`);
  if (page) return page.deck;
  const find = (value: unknown, depth: number): SiteDeck | null => {
    if (!value || typeof value !== "object" || depth > 4) return null;
    if ((value as SiteDeck).key === key && Array.isArray((value as SiteDeck).cards)) return value as SiteDeck;
    for (const entry of Object.values(value)) { const found = find(entry, depth + 1); if (found) return found; }
    return null;
  };
  for (const { data } of cache.values()) { const found = find(data, 0); if (found) return found; }
  return null;
}
/** Set on the server, where a render notes what it still needs. */
let wanted: Set<string> | null = null;
export function noteWanted(into: Set<string> | null) { wanted = into; }

async function load<T>(url: string): Promise<T> {
  const response = await fetch(url, { headers: { Accept: "application/json" } }).catch(() => { throw new SiteApiError("You seem to be offline.", 0); });
  const body = await response.json().catch(() => null) as { error?: string } | null;
  if (!response.ok) throw new SiteApiError(body?.error ?? "Something went wrong. Try again.", response.status);
  return body as T;
}
/** An unchanged answer keeps its identity, so nothing on the page is drawn again for it. */
const same = <T>(before: unknown, after: T): T => before !== undefined && JSON.stringify(before) === JSON.stringify(after) ? before as T : after;
export function getJson<T>(url: string, force = false): Promise<T> {
  const known = cache.get(url);
  if (!force && known && Math.abs(Date.now() - known.at) < FRESH_MS) return known.value as Promise<T>;
  const value = load<T>(url).then((data) => same(known?.data, data));
  put(url, { at: Date.now(), value, data: known?.data });
  value.then((data) => { if (cache.get(url)?.value === value) settle(url, data); }, () => { if (cache.get(url)?.value !== value) return; if (known?.data === undefined) cache.delete(url); else settle(url, known.data, known.at); });
  return value;
}

const isStale = (data: unknown) => Boolean((data as { stale?: true } | null | undefined)?.stale);
const coming = new Map<string, Promise<unknown>>();
/** The newer version of an answer that was marked stale. The server answers once it has it, and everyone on the page shares the request. */
export function newer<T>(url: string): Promise<T> {
  const known = coming.get(url);
  if (known) return known as Promise<T>;
  const value = load<T>(`${url}${url.includes("?") ? "&" : "?"}wait=1`).then((data) => { settle(url, data); return data; }).finally(() => coming.delete(url));
  coming.set(url, value);
  return value;
}
/** While the game's API is down the newer version does not come; these are the pauses before asking again. */
const AGAIN_MS = [10_000, 30_000, 60_000];

interface Loaded<T> { url: string | null; data: T | null; error: SiteApiError | null; refreshing: boolean }
function atOnce<T>(url: string | null): Loaded<T> {
  const data = url ? peek<T>(url) : undefined;
  if (url && data === undefined) wanted?.add(url);
  return { url, data: data ?? null, error: null, refreshing: isStale(data) };
}
/** Loads a URL and keeps the previous result on screen while it refreshes. What is known shows with the first render, and is replaced when the newer answer is there. Pass null to wait. */
export function useApi<T>(url: string | null) {
  const [state, setState] = useState<Loaded<T>>(() => atOnce(url));
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!url) return;
    let live = true; let timer: ReturnType<typeof setTimeout>;
    const show = (data: T, refreshing: boolean) => { if (live) setState((before) => before.url === url && before.data === data && !before.error && before.refreshing === refreshing ? before : { url, data, error: null, refreshing }); };
    // What is on screen is better than an error, unless the thing itself is gone.
    const fail = (error: SiteApiError) => { if (live) setState((before) => { const data = before.url === url ? before.data : peek<T>(url) ?? null; return data && error.status !== 404 ? { url, data, error: null, refreshing: false } : { url, data: null, error, refreshing: false }; }); };
    const follow = (round: number) => newer<T>(url).then((data) => {
      show(data, false);
      if (live && isStale(data) && round < AGAIN_MS.length) timer = setTimeout(() => void follow(round + 1), AGAIN_MS[round]);
    }, fail);
    getJson<T>(url, attempt > 0).then((data) => { show(data, isStale(data)); if (live && isStale(data)) void follow(0); }, fail);
    return () => { live = false; clearTimeout(timer); };
  }, [url, attempt]);
  const shown = state.url === url ? state : atOnce<T>(url);
  return { data: shown.data, error: shown.error, refreshing: shown.refreshing, loading: Boolean(url) && !shown.data && !shown.error, retry: useCallback(() => setAttempt((value) => value + 1), []) };
}
