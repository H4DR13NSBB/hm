// Service worker: lets the app open instantly / offline from the Home Screen.
// Network-first for the app's own files, so updates show up on the next open.
// Libraries from CDNs (supabase-js, Leaflet, the font) are cached for good the first
// time they load: their URLs carry a version, so they never change. Without them
// the app can't start offline. (Supabase data requests are never cached here.)
// It also shows push notifications (sent by the duo-photos Worker).

const CACHE = "duo-v40";
const CDN_CACHE = "duo-cdn-v1";
const CDN_HOSTS = ["cdn.jsdelivr.net", "cdnjs.cloudflare.com", "fonts.googleapis.com", "fonts.gstatic.com"];
const SHELL = ["./", "index.html", "style.css", "app.js", "config.js", "mock-supabase.js", "i18n.js", "i18n-fr.js", "lists.js", "trips.js", "routes.js", "mail.js", "questions.js", "questions-data.js", "questions-fr.js", "games.js", "changelog.js", "sketch.js", "cats.js", "drawing.js", "media.js", "gifts.js", "ar.js", "words.js", "words-data.js", "push.js", "pixel.js", "ideas.js", "tictac.js", "drinks.js", "export.js", "cardmaker.js", "crop.js", "stickers.js", "together.js", "offline.js", "manifest.webmanifest", "icons/icon-180.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== CDN_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function fromCdn(request) {
  const cache = await caches.open(CDN_CACHE);
  const hit = await cache.match(request, { ignoreVary: true });
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok || res.type === "opaque") cache.put(request, res.clone());
  return res;
}

// The page lists the CDN files it loaded before this worker was in charge, so they get cached too
self.addEventListener("message", (e) => {
  if (e.data?.type !== "cache-urls") return;
  e.waitUntil((async () => {
    const cache = await caches.open(CDN_CACHE);
    for (const u of e.data.urls ?? []) {
      try {
        if (!CDN_HOSTS.includes(new URL(u).hostname) || await cache.match(u, { ignoreVary: true })) continue;
        const res = await fetch(u);
        if (res.ok) await cache.put(u, res);
      } catch {}
    }
  })());
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  if (CDN_HOSTS.includes(url.hostname)) return e.respondWith(fromCdn(e.request));
  if (url.origin !== self.location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});

// ---------- push notifications ----------
self.addEventListener("push", (e) => {
  let msg = {};
  try { msg = e.data?.json() ?? {}; } catch {}
  e.waitUntil(self.registration.showNotification(msg.title || "Duo", {
    body: msg.body || "",
    tag: msg.tag,
    data: { tab: msg.tab || "board" },
    icon: "icons/icon-192.png",
    badge: "icons/icon-192.png",
  }));
});

// Tapping one opens Duo on the right tab (or brings it to the front if it's open)
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const tab = e.notification.data?.tab || "board";
  e.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of open) {
      c.postMessage({ type: "open-tab", tab });
      if ("focus" in c) return c.focus();
    }
    return self.clients.openWindow(new URL(`./?tab=${tab}`, self.registration.scope).href);
  })());
});
