import { readBoot } from "./boot";

/** The worker keeps the app's files and the last copy of public pages, so a second visit starts without the network. See public/sw.js. */
const PAGES = "pages-"; let outdated = false;
/** True once a newer release is known: the next page is then loaded whole, which moves the visitor onto it. */
export const isOutdated = () => outdated;
export function forgetPages() {
  if (!("caches" in window)) return;
  void caches.keys().then((names) => Promise.all(names.filter((name) => name.startsWith(PAGES)).map((name) => caches.delete(name)))).then(() => keepPages(), () => undefined);
}
const MAIN = ["/", "/decks", "/draft", "/build", "/roulette"];
let extra: () => string[] = () => [];
function keepPages() {
  const saver = (navigator as { connection?: { saveData?: boolean } }).connection?.saveData;
  navigator.serviceWorker?.controller?.postMessage({ keep: [window.location.pathname, ...saver ? [] : [...MAIN, ...extra()]] });
}
/** Starts after the page is up; nothing on screen waits for it. */
export async function startWorker(pages: () => string[]) {
  if (!("serviceWorker" in navigator) || !readBoot()) return;
  extra = pages; const { worker, release } = readBoot()!;
  try {
    if (!worker) { for (const registration of await navigator.serviceWorker.getRegistrations()) await registration.unregister(); for (const name of await caches.keys()) await caches.delete(name); return; }
    navigator.serviceWorker.addEventListener("message", (event: MessageEvent<{ release?: string }>) => { if (event.data?.release && event.data.release !== release) outdated = true; });
    navigator.serviceWorker.addEventListener("controllerchange", keepPages);
    await navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" });
    keepPages();
  } catch { /* Private windows and old browsers go without. */ }
}
