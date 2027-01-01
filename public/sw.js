/* Sizzling Spices Portal service worker. Hand-written, no build step.
 *
 * What it does
 *   - Keeps the app shell (index.html, the hashed files under /assets, the
 *     manifest and icons) so the portal opens with no connection.
 *   - Page loads are network-first: a fresh index.html whenever there is a
 *     connection, the saved copy when there is not.
 *   - /assets/* is cache-first. Those file names carry a content hash, so a
 *     saved copy can never be out of date.
 *
 * What it never does
 *   - It never touches a request to another origin. Every Supabase call
 *     (REST, auth, storage, realtime) goes to the Supabase host, so none of
 *     them pass through here and no business data is ever stored by it.
 *   - It never handles a request that carries an Authorization header, or
 *     anything that is not a GET.
 *
 * Offline means "the app opens and shows what it can". Saving sales made
 * offline and sending them later is not built: that belongs with the
 * point-of-sale screen.
 *
 * To force every device onto a fresh cache, change VERSION.
 */

const VERSION = "v2";
const SHELL_CACHE = `sizzling-shell-${VERSION}`;
const ASSET_CACHE = `sizzling-assets-${VERSION}`;
const SHELL_URL = "/index.html";
const PRECACHE = [
  "/manifest.webmanifest",
  "/icons/logo-64.png",
  "/icons/logo-128.png",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
];
// Old builds leave their hashed files behind; keep the cache from growing for ever.
const MAX_ASSETS = 400;

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    // cache: "reload" skips the HTTP cache, so the saved shell is the live one.
    const shell = await fetch(new Request(SHELL_URL, { cache: "reload" }));
    if (shell.ok) await cache.put(SHELL_URL, shell);
    await Promise.all(PRECACHE.map(async (url) => {
      try {
        const res = await fetch(url);
        if (res.ok) await cache.put(url, res);
      } catch { /* an icon that fails to save must not block install */ }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keep = new Set([SHELL_CACHE, ASSET_CACHE]);
    const names = await caches.keys();
    await Promise.all(names.filter((n) => n.startsWith("sizzling-") && !keep.has(n)).map((n) => caches.delete(n)));
    await self.clients.claim();
  })());
});

function isHtml(response) {
  return (response.headers.get("content-type") || "").includes("text/html");
}

async function trim(cache) {
  const keys = await cache.keys();
  // keys() is in insertion order, so the first ones are the oldest.
  for (let i = 0; i < keys.length - MAX_ASSETS; i++) await cache.delete(keys[i]);
}

// Page loads: the network first, the saved shell when it cannot be reached.
async function navigate(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const response = await fetch(request);
    // Every route is the same index.html (it is a single-page app), so one
    // saved copy serves them all.
    if (response.ok && isHtml(response)) cache.put(SHELL_URL, response.clone());
    return response;
  } catch (err) {
    const saved = await cache.match(SHELL_URL);
    if (saved) return saved;
    throw err;
  }
}

// Hashed build files: the saved copy if there is one, else fetch and save.
async function asset(request) {
  const cache = await caches.open(ASSET_CACHE);
  const saved = await cache.match(request);
  if (saved) return saved;
  const response = await fetch(request);
  // A missing chunk on Vercel comes back as index.html (the SPA rewrite).
  // Saving that under a .js name would break the app until the cache is cleared.
  if (response.ok && response.type === "basic" && !isHtml(response)) {
    cache.put(request, response.clone()).then(() => trim(cache));
  }
  return response;
}

// Icons and the manifest: answer from the cache, refresh it in the background.
async function staticFile(request) {
  const cache = await caches.open(SHELL_CACHE);
  const saved = await cache.match(request);
  const refresh = fetch(request).then((response) => {
    if (response.ok && !isHtml(response)) cache.put(request, response.clone());
    return response;
  });
  if (saved) {
    refresh.catch(() => {});
    return saved;
  }
  return refresh;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  if (request.headers.has("authorization")) return;

  const url = new URL(request.url);
  // Supabase, Cloudflare, Sentry and fonts are other origins: left to the browser.
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(navigate(request));
  } else if (url.pathname.startsWith("/assets/")) {
    event.respondWith(asset(request));
  } else if (url.pathname.startsWith("/icons/") || url.pathname === "/favicon.png" || url.pathname === "/manifest.webmanifest") {
    event.respondWith(staticFile(request));
  }
  // Anything else on this origin goes to the network as usual.
});
