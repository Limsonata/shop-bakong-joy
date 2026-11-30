/* BillieGrace Closet service worker.
 * - Pages: network first, falling back to the last cached copy, then /offline.html
 * - Hashed build assets and icons: cache first (they never change for a given URL)
 * - Till pages (/admin/pos, /admin/quick-sale): network first, cached copy when
 *   offline, so the till opens without internet. Their HTML holds no shop data
 *   (it loads in the browser after the admin check). Logging out deletes them.
 *   Opening either till page also asks this worker (message "cache-till") to
 *   save both pages and their files, so one online visit is enough.
 * - Everything else (API calls, server functions, Supabase, non-GET, other admin
 *   pages): untouched, never cached
 */
const VERSION = "v3";
const PAGES = `pages-${VERSION}`;
const STATIC = `static-${VERSION}`;
const ADMIN = `admin-${VERSION}`;
const PRECACHE = ["/offline.html", "/icons/icon-192.png", "/Billie.svg", "/admin.webmanifest"];
const PRIVATE_PAGES = ["/account", "/orders", "/track", "/pay", "/checkout", "/login"];
const TILL_PAGES = ["/admin/pos", "/admin/quick-sale"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(STATIC)
      .then((cache) => cache.addAll(PRECACHE))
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
            .filter((k) => k !== PAGES && k !== STATIC && k !== ADMIN)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

const isAssetPath = (path) => path.startsWith("/assets/") || path.startsWith("/icons/");

/** Cache a static file unless it's already cached. Failures are ignored. */
async function cacheAsset(cache, href) {
  try {
    const url = new URL(href, self.location.origin);
    if (url.origin !== self.location.origin || !isAssetPath(url.pathname)) return;
    if (await cache.match(url.href)) return;
    const response = await fetch(url.href);
    if (response.ok) await cache.put(url.href, response);
  } catch {
    // Offline or gone: the next visit tries again.
  }
}

/**
 * Save both till pages and the files they need, so the till opens offline.
 * The page asks for this whenever a till page is shown, because opening it
 * through an in-app link (or on the very first visit, before this worker
 * runs) never sends a page request through the fetch handler below.
 */
async function cacheTill(pageAssets) {
  const [admin, statics] = await Promise.all([caches.open(ADMIN), caches.open(STATIC)]);
  const assets = new Set(Array.isArray(pageAssets) ? pageAssets : []);
  await Promise.all(
    TILL_PAGES.map(async (path) => {
      try {
        const response = await fetch(path, { credentials: "same-origin", cache: "no-store" });
        if (!response.ok) return;
        const html = await response.clone().text();
        for (const match of html.matchAll(/\/assets\/[^"'\s<>)]+/g)) assets.add(match[0]);
        await admin.put(new Request(self.location.origin + path), response);
      } catch {
        // Offline: keep the copy already saved.
      }
    }),
  );
  await Promise.all([...assets].map((href) => cacheAsset(statics, href)));
}

self.addEventListener("message", (event) => {
  if (event.data?.type === "cache-till") event.waitUntil(cacheTill(event.data.assets));
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api") || url.pathname.startsWith("/_serverFn")) return;
  // The till pages open offline from the last copy (keyed by path, so ?source=pwa matches).
  if (request.mode === "navigate" && TILL_PAGES.includes(url.pathname)) {
    const key = new Request(url.origin + url.pathname);
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(ADMIN).then((cache) => cache.put(key, copy));
          }
          return response;
        })
        .catch(async () => (await caches.match(key)) || caches.match("/offline.html")),
    );
    return;
  }
  // Order data and the rest of the back office must always be live.
  if (url.pathname.startsWith("/admin")) return;
  // Pages with personal data are never cached, so the next person on a
  // shared phone can't open them offline.
  if (PRIVATE_PAGES.some((p) => url.pathname === p || url.pathname.startsWith(`${p}/`))) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(PAGES).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(async () => (await caches.match(request)) || caches.match("/offline.html")),
    );
    return;
  }

  const isStatic =
    url.pathname.startsWith("/assets/") ||
    url.pathname.startsWith("/icons/") ||
    /\.(?:png|jpe?g|webp|svg|woff2?)$/.test(url.pathname);

  if (isStatic) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ||
          fetch(request).then((response) => {
            if (response.ok) {
              const copy = response.clone();
              caches.open(STATIC).then((cache) => cache.put(request, copy));
            }
            return response;
          }),
      ),
    );
  }
});
