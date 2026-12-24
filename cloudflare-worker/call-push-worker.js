const enc = new TextEncoder();
const b64url = (value) => btoa(String.fromCharCode(...new Uint8Array(value))).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
const decode = (value) => JSON.parse(atob(value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4)));
const pemBytes = (pem) => Uint8Array.from(atob(pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "")), c => c.charCodeAt(0));

async function signedJwt(claims, privateKeyPem) {
  const key = await crypto.subtle.importKey("pkcs8", pemBytes(privateKeyPem), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const header = b64url(enc.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const payload = b64url(enc.encode(JSON.stringify(claims)));
  const input = header + "." + payload;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc.encode(input));
  return input + "." + b64url(signature);
}

async function verifyFirebaseToken(token, projectId) {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Invalid authentication token.");
  const header = decode(parts[0]), payload = decode(parts[1]);
  const now = Math.floor(Date.now() / 1000);
  if (payload.aud !== projectId || payload.iss !== "https://securetoken.google.com/" + projectId ||
      typeof payload.sub !== "string" || !payload.sub || payload.sub.length > 128 ||
      !Number.isFinite(payload.exp) || payload.exp <= now ||
      !Number.isFinite(payload.iat) || payload.iat > now + 60 ||
      !Number.isFinite(payload.auth_time) || payload.auth_time > now + 60) throw new Error("Authentication token is expired or invalid.");
  const keyResponse = await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com");
  if (!keyResponse.ok) throw new Error("Could not verify Firebase identity.");
  const keySet = await keyResponse.json();
  const jwk = (keySet.keys || []).find(key => key.kid === header.kid);
  if (!jwk) throw new Error("Unknown Firebase signing key.");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const signature = Uint8Array.from(atob(parts[2].replace(/-/g, "+").replace(/_/g, "/") + "===".slice((parts[2].length + 3) % 4)), c => c.charCodeAt(0));
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature, enc.encode(parts[0] + "." + parts[1]));
  if (!valid) throw new Error("Invalid Firebase token signature.");
  return payload.sub;
}

// Extract SubjectPublicKeyInfo from an X.509 DER certificate.
async function extractSpki(der) {
  const bytes = der;
  let i = 0;
  const readLen = () => { let n = bytes[i++]; if (n < 128) return n; const count = n & 127; n = 0; for (let j = 0; j < count; j++) n = (n << 8) | bytes[i++]; return n; };
  if (bytes[i++] !== 0x30) throw new Error("Invalid certificate.");
  readLen();
  if (bytes[i++] !== 0x30) throw new Error("Invalid certificate.");
  const tbsLen = readLen(), tbsStart = i, tbsEnd = tbsStart + tbsLen;
  if (bytes[i] === 0xa0) { i++; i += readLen(); }
  for (let n = 0; n < 5; n++) { const tag = bytes[i++]; i += readLen(); if (tag === 0x30 && n === 4) return bytes.slice(i - (1 + (bytes[i - 1] < 128 ? 1 : 1)), tbsEnd); }
  // Walk TBSCertificate fields and return the SubjectPublicKeyInfo sequence.
  i = tbsStart; if (bytes[i] === 0xa0) { i++; i += readLen(); }
  for (let n = 0; n < 5; n++) { const start = i, tag = bytes[i++], len = readLen(); if (n === 5) break; if (n === 4) return bytes.slice(start, start + 1 + (len < 128 ? 1 : 1) + len); i += len; }
  throw new Error("Could not parse signing certificate.");
}

async function accessToken(env) {
  const now = Math.floor(Date.now() / 1000);
  const assertion = await signedJwt({ iss: env.GOOGLE_CLIENT_EMAIL, scope: "https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3500 }, env.GOOGLE_PRIVATE_KEY);
  const response = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error_description || "Google service authentication failed.");
  return data.access_token;
}

async function firestoreGet(env, token, path) {
  const response = await fetch("https://firestore.googleapis.com/v1/projects/" + env.FIREBASE_PROJECT_ID + "/databases/(default)/documents/" + path, { headers: { authorization: "Bearer " + token } });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error("Could not read call or notification token from Firestore.");
  return response.json();
}
const field = (doc, name) => doc?.fields?.[name]?.stringValue;
const safeJson = (obj) => JSON.stringify(obj);

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const allowed = env.APP_ORIGIN || "";
    const cors = { "Access-Control-Allow-Origin": origin === allowed ? origin : allowed, "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Authorization, Content-Type", "Vary": "Origin" };
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    const respond = (body, status = 200) => new Response(safeJson(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
    if (request.method !== "POST") return respond({ error: "Method not allowed." }, 405);
    try {
      if (!env.GOOGLE_CLIENT_EMAIL || !env.GOOGLE_PRIVATE_KEY || !env.FIREBASE_PROJECT_ID || !env.APP_ORIGIN) return respond({ error: "Worker secrets are not configured." }, 500);
      if (origin && origin !== env.APP_ORIGIN) return respond({ error: "Origin not allowed." }, 403);
      const auth = request.headers.get("Authorization") || "";
      if (!auth.startsWith("Bearer ")) return respond({ error: "Sign in required." }, 401);
      const callerUid = await verifyFirebaseToken(auth.slice(7), env.FIREBASE_PROJECT_ID);
      const body = await request.json();
      const { chatId, callId, calleeUid, kind, callerName, callerPhotoURL } = body || {};
      if (![chatId, callId, calleeUid].every(v => typeof v === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(v)) || !["audio", "video"].includes(kind)) return respond({ error: "Invalid call request." }, 400);
      if (callerUid === calleeUid) return respond({ error: "Cannot call yourself." }, 400);
      const token = await accessToken(env);
      const callDoc = await firestoreGet(env, token, "chats/" + chatId + "/calls/" + callId);
      if (!callDoc || field(callDoc, "callerUid") !== callerUid || field(callDoc, "calleeUid") !== calleeUid || field(callDoc, "status") !== "ringing") return respond({ error: "Call is not an active outgoing call." }, 403);
      const chatDoc = await firestoreGet(env, token, "chats/" + chatId);
      const members = chatDoc?.fields?.members?.arrayValue?.values || [];
      if (!members.some(v => v.stringValue === callerUid) || !members.some(v => v.stringValue === calleeUid)) return respond({ error: "Call participants are not members of this chat." }, 403);
      const list = await fetch("https://firestore.googleapis.com/v1/projects/" + env.FIREBASE_PROJECT_ID + "/databases/(default)/documents/users/" + calleeUid + "/fcmTokens", { headers: { authorization: "Bearer " + token } });
      if (!list.ok) throw new Error("Could not load the recipient's push tokens.");
      const tokenDocs = (await list.json()).documents || [];
      const deviceTokens = tokenDocs.map(d => field(d, "token")).filter(Boolean);
      if (!deviceTokens.length) return respond({ sent: 0, reason: "recipient_has_no_registered_push_token" });
      const endpoint = "https://fcm.googleapis.com/v1/projects/" + env.FIREBASE_PROJECT_ID + "/messages:send";
      const results = await Promise.all(deviceTokens.map(async deviceToken => {
        const message = { message: { token: deviceToken, notification: { title: (callerName || "PrimeTalk member") + " is calling", body: kind === "video" ? "Incoming video call" : "Incoming voice call" }, data: { type: "incoming_call", title: (callerName || "PrimeTalk member") + " is calling", body: kind === "video" ? "Incoming video call" : "Incoming voice call", callId, chatId, callerUid, kind, callerPhotoURL: callerPhotoURL || "", url: (env.APP_BASE_PATH || "") + "/dashboard.html?incomingCall=" + encodeURIComponent(callId) }, android: { priority: "high", notification: { channel_id: "primetalk_calls", sound: "default", tag: "call-" + callId, priority: "max", visibility: "public" } }, webpush: { headers: { Urgency: "high", TTL: "60" }, notification: { title: (callerName || "PrimeTalk member") + " is calling", body: kind === "video" ? "Incoming video call" : "Incoming voice call", icon: "/192.png", badge: "/192.png", tag: "call-" + callId, requireInteraction: true, actions: [{ action: "answer", title: "Answer" }, { action: "decline", title: "Decline" }] }, fcmOptions: { link: env.APP_ORIGIN + (env.APP_BASE_PATH || "") + "/dashboard.html?incomingCall=" + encodeURIComponent(callId) } } } };
        const sent = await fetch(endpoint, { method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: JSON.stringify(message) });
        if (sent.status === 404 || sent.status === 400) { /* stale token; keep other devices working */ return false; }
        if (!sent.ok) throw new Error("FCM could not deliver a call notification.");
        return true;
      }));
      return respond({ sent: results.filter(Boolean).length });
    } catch (error) {
      return respond({ error: error.message || "Unexpected notification error." }, 500);
    }
  }
};