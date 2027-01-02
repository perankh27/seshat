// Seshat PWA Service Worker — Offline App-Shell Cache (iOS / Android / Desktop)
// Strategy:
// - Never cache /api/* or /ws (handled by IndexedDB offline cache + outbox in JS)
// - Network-first for HTML / navigation / manifest so updates always land immediately
// - Cache-first for immutable content-hashed /assets/* bundles and static icons

const CACHE_NAME = "seshat-shell-v1";
const PRECACHE_URLS = [
  "/",
  "/manifest.webmanifest",
  "/icon-192.png",
  "/icon-512.png",
  "/apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        Promise.allSettled(
          PRECACHE_URLS.map((url) =>
            cache.add(new Request(url, { cache: "reload" })).catch(() => {}),
          ),
        ),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith("seshat-shell-") && k !== CACHE_NAME)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Never intercept API calls, WebSockets, or dynamic home-screen shortcut routes
  if (
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/ws") ||
    url.pathname.startsWith("/health") ||
    url.pathname.startsWith("/shortcut")
  ) {
    return;
  }

  // Immutable hashed Vite assets: cache-first with network fallback
  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const fresh = await fetch(req);
        if (fresh.ok) {
          cache.put(req, fresh.clone()).catch(() => {});
        }
        return fresh;
      }),
    );
    return;
  }

  // Navigation / index.html / manifest / icons: network-first, fall back to cache when offline
  event.respondWith(
    fetch(req)
      .then((fresh) => {
        if (fresh.ok) {
          const copy = fresh.clone();
          caches
            .open(CACHE_NAME)
            .then((cache) => cache.put(req, copy))
            .catch(() => {});
        }
        return fresh;
      })
      .catch(async () => {
        const cache = await caches.open(CACHE_NAME);
        const exact = await cache.match(req);
        if (exact) return exact;
        if (req.mode === "navigate") {
          const index = await cache.match("/");
          if (index) return index;
        }
        throw new Error("Offline and resource not cached");
      }),
  );
});
