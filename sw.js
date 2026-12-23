importScripts("https://www.gstatic.com/firebasejs/11.10.0/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/11.10.0/firebase-messaging-compat.js");

firebase.initializeApp({
  apiKey: "AIzaSyBdthYAmw8h_buzaeijMzzoUkZI-fKnvBY",
  authDomain: "primetalk-a7094.firebaseapp.com",
  projectId: "primetalk-a7094",
  storageBucket: "primetalk-a7094.firebasestorage.app",
  messagingSenderId: "948772771243",
  appId: "1:948772771243:web:1a2b49236bcf6958daaeee"
});
const messaging = firebase.messaging();
messaging.onBackgroundMessage(payload => {
  const title = payload.notification?.title || payload.data?.title || "New message on PrimeTalk";
  self.registration.showNotification(title, {
    body: payload.notification?.body || payload.data?.body || "You have a new message.",
    data: { url: payload.data?.url || "./dashboard.html" }
  });
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  const target = event.notification.data?.url || "./dashboard.html";
  event.waitUntil((async () => {
    const windows = await clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if ("focus" in client) { await client.focus(); if ("navigate" in client) await client.navigate(target); return; }
    }
    if (clients.openWindow) await clients.openWindow(target);
  })());
});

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
