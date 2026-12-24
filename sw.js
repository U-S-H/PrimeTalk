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
let messaging = null;
try { messaging = firebase.messaging(); }
catch (error) { console.warn("PrimeTalk push messaging is unavailable in this browser:", error); }

async function isChatMuted(chatId){
  if(!chatId)return false;
  try{return await new Promise(resolve=>{const req=indexedDB.open("PrimeTalkNotificationPrefs",1);req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains("chatPrefs"))req.result.createObjectStore("chatPrefs",{keyPath:"chatId"});};req.onsuccess=()=>{const db=req.result;if(!db.objectStoreNames.contains("chatPrefs")){db.close();resolve(false);return;}const get=db.transaction("chatPrefs","readonly").objectStore("chatPrefs").get(chatId);get.onsuccess=()=>{const muted=get.result?.muted===true;db.close();resolve(muted);};get.onerror=()=>{db.close();resolve(false);};};req.onerror=()=>resolve(false);});}catch{return false;}
}

if (messaging) messaging.onBackgroundMessage(async payload => {
  const data = payload.data || {};
  if (data.type !== "incoming_call" && await isChatMuted(data.chatId)) return;
  const isCall = data.type === "incoming_call";
  const title = payload.notification?.title || data.title || "New message on PrimeTalk";
  const options = {
    body: payload.notification?.body || data.body || "You have a new message.",
    icon: "./192.png",
    badge: "./192.png",
    tag: isCall ? "call-" + (data.callId || "incoming") : undefined,
    renotify: isCall,
    requireInteraction: isCall,
    vibrate: isCall ? [500, 250, 500, 250, 800] : [150, 100, 150],
    data: { url: data.url || "./dashboard.html", isCall, callId: data.callId || "", chatId: data.chatId || "" }
  };
  if (isCall) options.actions = [
    { action: "answer", title: "Answer" },
    { action: "decline", title: "Decline" }
  ];
  self.registration.showNotification(title, options);
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  const info = event.notification.data || {};
  const targetUrl = new URL(info.url || "./dashboard.html", self.location.origin);
  if (info.isCall && (event.action === "answer" || event.action === "decline")) {
    targetUrl.searchParams.set("callAction", event.action);
    if (info.callId) targetUrl.searchParams.set("incomingCall", info.callId);
  }
  const target = targetUrl.href;
  event.waitUntil((async () => {
    const windows = await clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if ("focus" in client) { await client.focus(); if ("navigate" in client) await client.navigate(target); return; }
    }
    if (clients.openWindow) await clients.openWindow(target);
  })());
});

const CACHE_PREFIX = "primetalk-shell-";
const CACHE_NAME = "primetalk-shell-v35";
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
