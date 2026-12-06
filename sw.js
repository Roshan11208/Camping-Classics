const CACHE_NAME = "camping-classics-app-4";
const CORE_ASSETS = [
  "./",
  "./index.html",
  "./dashboard.css?v=2",
  "./theme.css?v=toggle-1",
  "./theme.js?v=toggle-3",
  "./vendor/leaflet.min.js",
  "./vendor/leaflet.css",
  "./privacy.html",
  "./terms.html",
  "./assets/camp-sunrise.jpg",
  "./assets/camp-forest.jpg",
  "./assets/camp-night.jpg",
  "./styles.css?v=security-1",
  "./hero-photos.js?v=consent-20261126",
  "./card-browser.css?v=58",
  "./card-browser.js?v=58",
  "./accounts.js?v=3",
  "./account.css?v=2",
  "./app.css?v=2",
  "./app-shell.js?v=2",
  "./tools.js?v=3",
  "./tools.css?v=2",
  "./script.js?v=tools-1",
  "./manifest.webmanifest",
  "./assets/icon-192.png",
  "./assets/icon-512.png",
  "./assets/icon-maskable-512.png",
  "./assets/icon-180.png",
  "./privacy.js?v=consent-20261206",
  "./excel.js?v=57",
  "./excel-worker.js",
  "./vendor/xlsx-0.20.3.min.js"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS))
  );
});

self.addEventListener("message", event => {
  if (event.data?.type === "GET_RELEASE") event.ports[0]?.postMessage(CACHE_NAME);
  if (event.data?.type === "SKIP_WAITING") event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key.startsWith("camping-classics-") && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;

  if (request.method !== "GET") return;

  const url = new URL(request.url);

  // Only cache this site's own assets. External campground/data calls remain network-first.
  if (url.origin !== self.location.origin) return;
  if (url.searchParams.has("code") || url.searchParams.has("error")) return;

  event.respondWith(
    caches.match(request).then((cached) => {
      const networkFetch = fetch(request)
        .then((response) => {
          if (response && response.status === 200 && response.type === "basic") {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached);

      return networkFetch.then(response => response || cached || Response.error());
    })
  );
});
