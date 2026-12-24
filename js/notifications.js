import { app, db } from "./firebase.js";
import { getMessaging, isSupported, getToken, onMessage } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-messaging.js";
import { doc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";

// Firebase Console → Project settings → Cloud Messaging → Web Push certificates.
const VAPID_PUBLIC_KEY = "BDVHH8jd7E1j-_2v4ECUu6rqekbyS58p8mQnDVGmR9IlmQ2zKmYlFX9N1IlxHoSFgrGMuY-Jzlx8JSVXAeBsE-0";


export async function cacheChatNotificationPreference(chatId,muted){
  if(!("indexedDB" in globalThis))return;
  const db=await new Promise((resolve,reject)=>{const req=indexedDB.open("PrimeTalkNotificationPrefs",1);req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains("chatPrefs"))req.result.createObjectStore("chatPrefs",{keyPath:"chatId"});};req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});
  await new Promise((resolve,reject)=>{const tx=db.transaction("chatPrefs","readwrite");tx.objectStore("chatPrefs").put({chatId,muted:!!muted});tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});db.close();
}

export async function isChatNotificationMuted(chatId){
  if(!chatId||!("indexedDB" in globalThis))return false;
  try{const db=await new Promise((resolve,reject)=>{const req=indexedDB.open("PrimeTalkNotificationPrefs",1);req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});const muted=await new Promise(resolve=>{if(!db.objectStoreNames.contains("chatPrefs")){resolve(false);return;}const req=db.transaction("chatPrefs","readonly").objectStore("chatPrefs").get(chatId);req.onsuccess=()=>resolve(req.result?.muted===true);req.onerror=()=>resolve(false);});db.close();return muted;}catch{return false;}
}

export async function enablePushNotifications(user, notify) {
  if (!("serviceWorker" in navigator) || !("Notification" in window)) throw new Error("This browser does not support web push notifications.");
  if (VAPID_PUBLIC_KEY.startsWith("PASTE_")) throw new Error("Add your Firebase Web Push VAPID public key in js/notifications.js first.");
  if (!(await isSupported())) throw new Error("Firebase messaging is not supported in this browser.");
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("Notification permission was not granted.");
  const registration = await navigator.serviceWorker.register("./sw.js", { scope: "./" });
  const messaging = getMessaging(app);
  const token = await getToken(messaging, { vapidKey: VAPID_PUBLIC_KEY, serviceWorkerRegistration: registration });
  if (!token) throw new Error("Could not get a push token. Please try again.");
  const tokenId = token.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 140);
  await setDoc(doc(db, "users", user.uid, "fcmTokens", tokenId), { token, platform: "web", updatedAt: serverTimestamp() }, { merge: true });
  onMessage(messaging, async payload => {
    const data=payload.data||{};
    if(data.type!=="incoming_call"&&await isChatNotificationMuted(data.chatId))return;
    const title = payload.notification?.title || data.title || "New message on PrimeTalk";
    const body = payload.notification?.body || data.body || "You have a new message.";
    if (typeof notify === "function") notify(title + ": " + body);
  });
  return true;
}
