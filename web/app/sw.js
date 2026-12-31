/* Service worker for the new app (/app/): network-first, falling back to the last cached copy when offline,
   so the app still opens on the river with no signal (showing the last data it loaded).

   2026-12-31 fix (Chris's phone kept showing the old version after an update): every request now asks the server
   "has this changed?" (cache: "no-cache") instead of trusting the phone's normal 10-minute web cache, and old
   caches are deleted. When a new version of this file arrives it takes over at once and the page reloads
   itself (see main.js). Unchanged files cost almost nothing to re-check (the server just answers "same"). */
const CACHE = "cm2-v6";                      // bump on every app release so the version change is noticed
self.addEventListener("install", e => self.skipWaiting());          // don't wait for old tabs to close
self.addEventListener("activate", e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);   // drop old copies
  await self.clients.claim();                                       // control the open app right away
})()));
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET" || !e.request.url.startsWith(self.location.origin)) return;   // Google Sheet calls go straight out
  e.respondWith(fetch(e.request.url, { cache: "no-cache", credentials: "same-origin" }).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));   // offline: last copy we have
});
