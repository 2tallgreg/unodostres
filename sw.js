/* Offline cache for the Uno Tracker app shell.
   Network-first for same-origin requests so new deploys show up immediately,
   falling back to the cache only when offline. */
const CACHE = "uno-tracker-v4";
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
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Never cache the API — account data must always be live.
  if (url.pathname.startsWith("/api/")) return;

  // Network-first: fetch the freshest copy, but on a connection that's up and not moving, use the
  // cached copy after 4 seconds rather than leaving the app on its splash screen.
  const network = fetch(req).then((res) => {
    if (res && res.ok) {
      const copy = res.clone();
      e.waitUntil(caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {}));
    }
    return res;
  });
  const slow = new Promise((resolve) => setTimeout(resolve, 4000, null));
  e.respondWith(
    Promise.race([network.catch(() => null), slow]).then(
      (res) =>
        res ||
        caches
          .match(req)
          .then((hit) => hit || caches.match("./index.html"))
          .then((hit) => hit || network)
    )
  );
});
