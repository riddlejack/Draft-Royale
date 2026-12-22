/* Keeps the app's files and the last copy of public pages, so a second visit is on screen before the network answers.
   The server fills in the two lines below. Accounts, draft rooms and every /api address go straight to the network. */
const RELEASE = "__RELEASE__";
const FILES = ["__FILES__"];
const APP = `app-${RELEASE}`; const PAGES = `pages-${RELEASE}`;
const KEPT = /^\/(?:(?:decks(?:\/[\w-]{1,60})?|draft|build(?:\/duel)?|roulette|mirror|saved|me|(?:p|vs|deck)\/[\w%/-]{3,200}))?$/;
const MAX_PAGES = 40; const MAX_AGE = 7 * 86_400_000; const RECENT = 60_000; const KEEP_FOR = 600_000;

self.addEventListener("install", (event) => event.waitUntil((async () => {
  const cache = await caches.open(APP);
  await Promise.all(FILES.map(async (file) => {
    if (await cache.match(file)) return;
    const found = await caches.match(file) ?? await fetch(file);
    if (!found.ok) throw new Error(`${file} answered ${found.status}`);
    await cache.put(file, found);
  }));
  await self.skipWaiting();
})()));
self.addEventListener("activate", (event) => event.waitUntil((async () => {
  const names = await caches.keys();
  // One release back stays: a tab that is still open may yet ask for its files.
  const before = names.filter((name) => name.startsWith("app-") && name !== APP).at(-1);
  await Promise.all(names.filter((name) => name !== APP && name !== PAGES && name !== before).map((name) => caches.delete(name)));
  await self.clients.claim();
})()));

/** How old a copy is. A device clock that runs behind would make it look brand new, so the difference counts either way. */
const ageOf = (response) => Math.abs(Date.now() - Number(response?.headers.get("X-Drawn") ?? 0));
async function keep(path, response) {
  const release = response.headers.get("X-Release");
  // The site has moved on, or back to a release that knows nothing of this worker. These copies would only hold a visitor back, so the next visit starts from the network.
  if (response.status === 200 && release !== RELEASE) {
    await caches.delete(PAGES);
    for (const client of await self.clients.matchAll()) client.postMessage({ release: release ?? "other" });
    await self.registration.update().catch(() => undefined);
    return;
  }
  const cache = await caches.open(PAGES);
  if (response.status === 404) { await cache.delete(path); return; }
  if (response.status !== 200 || response.redirected) return;
  await cache.delete(path); await cache.put(path, response);
  for (const old of (await cache.keys()).slice(0, -MAX_PAGES)) await cache.delete(old);
}
const refresh = async (path) => keep(path, await fetch(path, { credentials: "same-origin", headers: { Accept: "text/html" } }));

async function openPage(event, path) {
  const kept = await caches.open(PAGES).then((cache) => cache.match(path)).catch(() => undefined);
  const age = ageOf(kept);
  // Reloading by hand always asks the server.
  if (kept && age < MAX_AGE && event.request.cache !== "reload" && event.request.cache !== "no-cache") {
    if (age > RECENT) event.waitUntil(refresh(path).catch(() => undefined));
    return kept;
  }
  try {
    const response = await fetch(event.request);
    event.waitUntil(keep(path, response.clone()).catch(() => undefined));
    return response;
  } catch (error) {
    const spare = kept ?? await caches.match("/", { cacheName: PAGES });
    if (spare) return spare;
    throw error;
  }
}
self.addEventListener("fetch", (event) => {
  const { request } = event; const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (request.mode === "navigate") { if (!url.search && !url.hash && KEPT.test(url.pathname)) event.respondWith(openPage(event, url.pathname)); return; }
  if (/^\/assets\/[^/]+\.(?:js|css|woff2)$/.test(url.pathname) || FILES.includes(url.pathname)) event.respondWith(caches.match(url.pathname).catch(() => undefined).then((found) => found ?? fetch(request)));
});
self.addEventListener("message", (event) => {
  const paths = event.data?.keep;
  if (!Array.isArray(paths)) return;
  event.waitUntil((async () => {
    const cache = await caches.open(PAGES);
    for (const path of new Set(paths)) if (typeof path === "string" && KEPT.test(path) && ageOf(await cache.match(path)) > KEEP_FOR) await refresh(path).catch(() => undefined);
  })());
});
