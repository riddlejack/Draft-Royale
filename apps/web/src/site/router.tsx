import { useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent, type PointerEvent } from "react";
import { isOutdated } from "./offline";

/** Old links used hashes for whole screens; they keep working by moving to the matching path. */
const LEGACY: Record<string, string> = { "#decks": "/decks", "#mirror": "/mirror", "#stats": "/me", "#stats/rivalries": "/me", "#stats/insights": "/me" };
export function upgradeLegacyLocation() {
  const { pathname, search, hash } = window.location;
  const query = new URLSearchParams(search);
  if (pathname !== "/") return;
  if (/^#(room|join|friend)=/.test(hash)) window.history.replaceState(null, "", `/draft${search}${hash}`);
  else if (query.has("mirror")) window.history.replaceState(null, "", `/mirror${search}`);
  else if (query.has("deck") || query.has("pair")) window.history.replaceState(null, "", `/saved${search}`);
  else if (LEGACY[hash]) window.history.replaceState(null, "", LEGACY[hash]);
}

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());
window.addEventListener("popstate", notify);
let prepare: (to: string, sure: boolean) => void = () => undefined;
/** Called when a mouse passes over a link, and again, `sure`, once it is pressed: a tenth of a second before the page is asked for. */
export function onPrepare(work: (to: string, sure: boolean) => void) { prepare = work; }
export function navigate(to: string, options: { replace?: boolean; keepScroll?: boolean } = {}) {
  if (to === window.location.pathname + window.location.search + window.location.hash) return;
  if (isOutdated() && !options.replace && !options.keepScroll) { window.location.assign(to); return; }
  window.history[options.replace ? "replaceState" : "pushState"](null, "", to);
  notify();
  if (!options.keepScroll) window.scrollTo(0, 0);
}
const path = () => window.location.pathname; const query = () => window.location.search;
export const usePath = () => useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener); }, path, path);
export const useSearch = () => useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener); }, query, query);

export function Link({ to, onClick, onPointerEnter, onPointerDown, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }) {
  return <a {...rest} href={to} onPointerEnter={(event: PointerEvent<HTMLAnchorElement>) => { onPointerEnter?.(event); if (event.pointerType === "mouse") prepare(to, false); }} onPointerDown={(event: PointerEvent<HTMLAnchorElement>) => { onPointerDown?.(event); prepare(to, true); }} onClick={(event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault(); navigate(to);
  }} />;
}

/** match("/p/:tag/decks", "/p/ABC/decks") → { tag: "ABC" } */
export function match(pattern: string, path: string): Record<string, string> | null {
  const want = pattern.split("/").filter(Boolean); const have = path.split("/").filter(Boolean);
  if (want.length !== have.length) return null;
  const params: Record<string, string> = {};
  for (const [index, part] of want.entries()) {
    if (part.startsWith(":")) { try { params[part.slice(1)] = decodeURIComponent(have[index]!); } catch { return null; } }
    else if (part !== have[index]) return null;
  }
  return params;
}
export const tagPath = (tag: string) => encodeURIComponent(tag.replace(/^#/, ""));
