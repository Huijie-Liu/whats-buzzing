// What's Buzzing — Service Worker
// Keep a complete set of static assets for offline use.

// 每次发布前端资源时递增，旧缓存会在 activate 阶段被删除。
const CACHE_NAME = "buzzing-v68-20261226";
const STATIC_ASSETS = [
  "/",
  "/index.html",
  "/styles.css",
  "/favicon.svg",
  "/favicon.ico",
  "/favicon-32x32.png",
  "/apple-touch-icon.png",
  "/icon-192.png",
  "/icon-512.png",
  "/manifest.json",
  "/js/app.js",
  "/js/core.js",
  "/js/api.js",
  "/js/ui.js",
  "/js/glass.js",
  "/js/vendor/liquid-glass.js",
  "/js/utils.js",
];

// Install: precache static assets
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(STATIC_ASSETS.map((path) => new Request(path, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  );
});

// Activate: clean old caches
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys
        .filter((key) => key.startsWith("buzzing-") && key !== CACHE_NAME)
        .map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

// Fetch: cache-first for static assets, network-only for API
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin
      || !STATIC_ASSETS.includes(url.pathname)) return;

  event.respondWith(
    caches.open(CACHE_NAME)
      .then((cache) => cache.match(url.pathname))
      .catch(() => undefined)
      .then((cached) => cached || fetch(event.request))
  );
});
