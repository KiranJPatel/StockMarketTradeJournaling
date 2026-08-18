// Stock Journal service worker — offline app-shell caching only. The
// actual offline TRADE QUEUE lives in IndexedDB and is managed by
// lib/offline/offline-queue.ts from the main page context, not here;
// this worker's job is purely "let the app shell load with no network"
// so a trader who loses signal mid-session can still open the app and
// use the offline entry form, not to intercept/queue API requests
// itself (that's simpler to reason about from the page context, where
// the existing api-client.ts error handling already runs).

const CACHE_NAME = "stock-journal-shell-v1";
const APP_SHELL_PATHS = ["/", "/trades", "/dashboard", "/login"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL_PATHS)).catch(() => {
      // Best-effort — a route that fails to precache (e.g. requires
      // auth and redirects) just won't be available offline until it's
      // been visited online once, which the fetch handler below covers.
    }),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  // Never cache API calls — those need live, authoritative data (or a
  // clear network-error failure the UI can react to by queuing
  // offline), not a stale cached response silently served instead.
  if (url.pathname.startsWith("/api/")) return;

  if (event.request.method !== "GET") return;

  event.respondWith(
    caches.match(event.request).then((cached) => {
      const network = fetch(event.request)
        .then((response) => {
          if (response.ok) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return response;
        })
        .catch(() => cached); // offline and not cached: this rejects, falling through to `cached` below

      return cached ?? network;
    }),
  );
});
