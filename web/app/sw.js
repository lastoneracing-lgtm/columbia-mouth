/* Service worker for the new app (/app/): network-first, falling back to the last cached copy when offline,
   so the app still opens on the river with no signal (showing the last data it loaded). */
const CACHE = "cm2-v3";                      // v2 (2026-12-29): bigger map + bridge
self.addEventListener("install", e => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET" || !e.request.url.startsWith(self.location.origin)) return;   // Google Sheet calls go straight out
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request)));
});
