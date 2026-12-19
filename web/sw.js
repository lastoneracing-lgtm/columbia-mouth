/* Service worker: required for Android "Install app", and gives an offline fallback.
 *
 * Strategy is NETWORK-FIRST for everything: always try the internet; only if
 * that fails (no signal) serve the last cached copy. This avoids the classic
 * trap where an app gets stuck showing an old version.
 *
 * If you ever change caching behavior here, bump CACHE so phones drop the old cache.
 */
const CACHE = "columbia-mouth-v1";

self.addEventListener("install", () => self.skipWaiting());          // activate new versions immediately
self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    // delete caches from older versions of this file
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    await self.clients.claim();                                       // take control of open pages now
  })());
});

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;                         // only cache simple page/data loads
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // Cache key ignores the ?t= cache-buster, so offline fallback finds the last copy.
    const key = event.request.url.split("?")[0];
    try {
      const fresh = await fetch(event.request);
      if (fresh.ok) cache.put(key, fresh.clone());                    // remember latest good copy
      return fresh;
    } catch (err) {
      const cached = await cache.match(key);                          // offline: use last copy
      return cached || Response.error();
    }
  })());
});
