// The till's service worker: keeps /kassa and its files so the till opens without internet.
// Served from /kassa/sw.js with the scope /kassa; the CRM pages are not touched. /api is never cached.

const SCRIPT = String.raw`
const CACHE = "kassa-v1";
const IMAGES = "kassa-images-v1";
const PAGE = "/kassa";

// Every file the page needs: scripts and styles from its HTML, fonts from the styles.
async function precache() {
  const cache = await caches.open(CACHE);
  const response = await fetch(PAGE, { cache: "no-store", credentials: "same-origin" });
  if (!response.ok) return;
  const html = await response.clone().text();
  await cache.put(PAGE, response);
  const files = new Set(html.match(/\/_next\/static\/[^"'\s)\\]+/g) || []);
  for (const file of [...files]) {
    if (!file.endsWith(".css")) continue;
    try {
      const css = await (await fetch(file)).text();
      for (const font of css.match(/\/_next\/static\/media\/[^"'\s)]+/g) || []) files.add(font);
    } catch (error) {}
  }
  files.add("/kassa/manifest.webmanifest");
  files.add("/kassa/app-icon/192");
  await Promise.all([...files].map((file) => cache.add(file).catch(() => undefined)));
}

self.addEventListener("install", (event) => {
  event.waitUntil(precache().catch(() => undefined).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith("kassa-") && key !== CACHE && key !== IMAGES).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data === "precache") event.waitUntil(precache().catch(() => undefined));
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  // The page: fresh from the server, the saved copy without internet.
  if (request.mode === "navigate") {
    if (!url.pathname.startsWith(PAGE)) return;
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put(PAGE, copy));
          }
          return response;
        })
        .catch(() => caches.match(PAGE).then((hit) => hit || Response.error())),
    );
    return;
  }

  // Built files never change under the same name.
  if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/kassa/")) {
    event.respondWith(
      caches.match(request).then(
        (hit) =>
          hit ||
          fetch(request).then((response) => {
            if (response.ok) {
              const copy = response.clone();
              caches.open(CACHE).then((cache) => cache.put(request, copy));
            }
            return response;
          }),
      ),
    );
    return;
  }

  // Product photos: the saved one at once, refreshed in the background.
  if (request.destination === "image") {
    event.respondWith(
      caches.open(IMAGES).then(async (cache) => {
        const hit = await cache.match(request);
        const network = fetch(request)
          .then((response) => {
            if (response.ok) cache.put(request, response.clone());
            return response;
          })
          .catch(() => hit || Response.error());
        return hit || network;
      }),
    );
  }
});
`;

export const dynamic = "force-static";

export function GET() {
  return new Response(SCRIPT, {
    headers: {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "no-cache",
      "Service-Worker-Allowed": "/kassa",
    },
  });
}
