/* Firebase Cloud Messaging background handler for PrimeTalk. */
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
