/* Offline cache for the Uno Tracker app shell.
   Network-first for same-origin requests so new deploys show up immediately,
   falling back to the cache only when offline. */
const CACHE = "uno-tracker-v6";
const ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./icon.svg",
  "./apple-touch-icon.png",
  "./icon-192.png",
  "./icon-512.png",
  "./manifest.webmanifest",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (/^uno-tracker-v\d+$/.test(key) && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

const assets = new Set(ASSETS.map(path => new URL(path, self.registration.scope).href));

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // Only public, known shell files belong in this cache. API and all other
  // requests pass through, and query variants never create extra entries.
  const key = url.origin + url.pathname;
  if (!assets.has(key)) return;
  const shellPage = key === new URL("./", self.registration.scope).href ||
    key === new URL("./index.html", self.registration.scope).href;
  const network = fetch(req).then((res) => {
    if (res.ok && !url.search) {
      const copy = res.clone();
      e.waitUntil(caches.open(CACHE).then((c) => c.put(key, copy)).catch(() => {}));
    }
    return res;
  });
  const slow = new Promise((resolve) => setTimeout(resolve, 4000, null));
  e.respondWith(Promise.race([network.catch(() => null), slow]).then(async res => {
    if (res) return res;
    const cache = await caches.open(CACHE);
    const hit = await cache.match(key);
    if (hit) return hit;
    if (shellPage && req.mode === "navigate") {
      const page = await cache.match(new URL("./index.html", self.registration.scope).href);
      if (page) return page;
    }
    return network;
  }));
});
