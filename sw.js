const CACHE_PREFIX = "primetalk-shell-";
const CACHE_NAME = "primetalk-shell-v21";
const APP_SHELL = [
  "./",
  "./index.html",
  "./dashboard.html",
  "./manifest.json",
  "./192.png",
  "./512.png",
  "./css/style.css",
  "./css/dashboard.css",
  "./js/auth.js",
  "./js/firebase.js",
  "./js/dashboard.js",
  "./js/calls.js",
  "./js/notifications.js",
  "./js/pwa.js",
  "./firebase-messaging-sw.js"
];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

async function refreshCache(request, cache) {
  try {
    const response = await fetch(request);
    if (response.ok && response.type === "basic") await cache.put(request, response.clone());
    return response;
  } catch {
    return null;
  }
}

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request, { ignoreSearch: request.mode === "navigate" });
    if (cached) {
      event.waitUntil(refreshCache(request, cache));
      return cached;
    }

    const fresh = await refreshCache(request, cache);
    if (fresh) return fresh;
    if (request.mode === "navigate") {
      const dashboard = await cache.match("./dashboard.html");
      const shell = await cache.match("./index.html");
      return dashboard || shell || new Response("You are offline. Reconnect to use PrimeTalk.", {
        status: 503, statusText: "Offline", headers: { "Content-Type": "text/plain; charset=utf-8" }
      });
    }
    return new Response("Offline", { status: 503, statusText: "Offline" });
  })());
});
