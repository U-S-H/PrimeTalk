import { auth, rtdb } from "./firebase.js";
import {
  ref, push, set, update, get, onValue, onChildAdded, serverTimestamp
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-database.js";

const PUSH_URL = "https://primetalk-call-push.nazimkhan01123.workers.dev";
const RTC_CONFIG = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" }
  ]
};

const $ = id => document.getElementById(id);

let db = rtdb, myUid = null, selectedChat = null;
let callId = null, callRef = null, peer = null, localMedia = null, remoteMedia = null;
let callType = "audio", incoming = false, answering = false, muted = false, cameraDisabled = false, callRole = "none";
let stopCallMeta = null, stopCandidates = null, stopIncoming = null;
let queuedCandidates = [], ringInterval = null, ringAudio = null, ringToken = 0, noAnswerTimer = null, startedAt = 0;
let callSessionId = 0;
const dismissedCallIds = new Set();

function isSafePhotoUrl(url) {
  if (typeof url !== "string") return false;
  const trimmed = url.trim();
  return trimmed.startsWith("https://") || trimmed.startsWith("data:image/");
}

function buildCallScreen() {
  if ($("call-overlay")) return;
  const root = document.createElement("section");
  root.id = "call-overlay";
  root.className = "call-overlay hidden";
  root.dataset.callKind = "audio";
  root.innerHTML = `
    <div class="call-card">
      <div class="call-glow">✦</div>
      <div class="call-avatar" id="call-avatar">P</div>
      <p class="call-kicker" id="call-state">PRIMETALK CALL</p>
      <h2 id="call-person">PrimeTalk member</h2>
      <p id="call-detail" class="call-detail">Calling…</p>
      <div class="call-videos">
        <video id="remote-video" autoplay playsinline></video>
        <audio id="remote-audio" autoplay></audio>
        <video id="local-video" autoplay muted playsinline></video>
      </div>
      <div class="call-actions">
        <button id="answer-call" class="call-answer hidden" type="button">Answer</button>
        <button id="mute-call" class="call-control hidden" type="button">Mute mic</button>
        <button id="camera-call" class="call-control hidden" type="button">Camera off</button>
        <button id="end-call" class="call-end" type="button">End call</button>
      </div>
    </div>`;
  document.body.appendChild(root);

  $("answer-call").addEventListener("click", answerCall);
  $("end-call").addEventListener("click", () => endCall(true, incoming ? "declined" : "ended"));
  $("mute-call").addEventListener("click", () => {
    if (!localMedia) return;
    muted = !muted;
    localMedia.getAudioTracks().forEach(t => { t.enabled = !muted; });
    $("mute-call").textContent = muted ? "Unmute mic" : "Mute mic";
  });
  $("camera-call").addEventListener("click", () => {
    if (!localMedia) return;
    cameraDisabled = !cameraDisabled;
    localMedia.getVideoTracks().forEach(t => { t.enabled = !cameraDisabled; });
    $("camera-call").textContent = cameraDisabled ? "Camera on" : "Camera off";
  });
}

function showCallScreen(name, state, isIncoming = false, photo = "") {
  buildCallScreen();
  const overlay = $("call-overlay");
  overlay.dataset.callKind = callType === "video" ? "video" : "audio";
  overlay.classList.remove("hidden");
  $("call-person").textContent = name || "PrimeTalk member";

  const avatar = $("call-avatar");
  const safePhoto = isSafePhotoUrl(photo) ? photo.trim() : "";
  avatar.textContent = safePhoto ? "" : (name || "P").trim().slice(0, 1).toUpperCase();
  avatar.style.backgroundImage = safePhoto ? `url(${JSON.stringify(safePhoto)})` : "";
  avatar.classList.toggle("has-photo", Boolean(safePhoto));

  $("call-state").textContent = state;
  $("call-detail").textContent = isIncoming ? "Incoming call" : "Connecting securely";

  const showAnswer = Boolean(isIncoming && callRole === "callee" && callRef);
  $("answer-call").classList.toggle("hidden", !showAnswer);
  if (!showAnswer) $("answer-call").disabled = false;
  $("end-call").textContent = isIncoming ? "Decline" : "Cancel call";

  if (isIncoming && navigator.vibrate) {
    try { navigator.vibrate([350, 180, 350, 180, 600]); } catch {}
  }
}

function hideCallScreen() {
  const overlay = $("call-overlay");
  if (!overlay) return;
  overlay.classList.add("hidden");
  overlay.dataset.callKind = "audio";
}

function stopRing() {
  ringToken++;
  if (ringInterval) { clearInterval(ringInterval); ringInterval = null; }
  if (navigator.vibrate) { try { navigator.vibrate(0); } catch {} }
  const ctx = ringAudio;
  ringAudio = null;
  if (ctx && ctx.state !== "closed") ctx.close().catch(() => {});
}

function ring() {
  stopRing();
  const token = ringToken;
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    const ctx = new AudioContext();
    ringAudio = ctx;
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    const beep = () => {
      if (token !== ringToken || ringAudio !== ctx || ctx.state === "closed") return;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const now = ctx.currentTime;
      osc.frequency.value = 740;
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.1, now + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.32);
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start(now); osc.stop(now + 0.33);
    };
    beep();
    ringInterval = setInterval(beep, 1300);
  } catch (err) {
    console.warn("Call ringtone:", err);
  }
}

function stopSubscriptions() {
  stopCallMeta?.();
  stopCandidates?.();
  stopCallMeta = stopCandidates = null;
}

function createPeer() {
  peer = new RTCPeerConnection(RTC_CONFIG);
  remoteMedia = new MediaStream();
  $("remote-video").srcObject = remoteMedia;
  $("remote-audio").srcObject = remoteMedia;
  $("remote-video").muted = true;
  $("remote-video").classList.toggle("audio-only", callType !== "video");

  peer.ontrack = event => {
    const tracks = event.streams?.[0]?.getTracks?.() || [event.track];
    for (const track of tracks) {
      if (track && !remoteMedia.getTracks().some(t => t.id === track.id)) remoteMedia.addTrack(track);
    }
    $("remote-video").play?.().catch(() => {});
    $("remote-audio").play?.().catch(() => {});
  };

  peer.onconnectionstatechange = () => {
    if (!peer) return;
    if (peer.connectionState === "connected") {
      $("call-state").textContent = callType.toUpperCase() + " CALL · CONNECTED";
      $("call-detail").textContent = "Call connected";
    } else if (["failed", "disconnected"].includes(peer.connectionState)) {
      $("call-detail").textContent = "Network connection interrupted.";
    }
  };
}

async function getLocalMedia(sessionId) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("Mic/Camera requires HTTPS.");
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    video: callType === "video" ? { facingMode: "user" } : false
  });
  if (sessionId !== callSessionId || !peer) {
    stream.getTracks().forEach(t => t.stop());
    throw new Error("Call cancelled.");
  }
  localMedia = stream;
  $("local-video").srcObject = localMedia;
  $("local-video").classList.toggle("audio-only", callType !== "video");
  localMedia.getTracks().forEach(t => peer.addTrack(t, localMedia));
}

async function acceptRemoteCandidate(candidate) {
  if (!peer || !candidate) return;
  if (!peer.remoteDescription) { queuedCandidates.push(candidate); return; }
  try { await peer.addIceCandidate(new RTCIceCandidate(candidate)); } catch {}
}

async function applyQueuedCandidates() {
  const pending = queuedCandidates.splice(0);
  for (const c of pending) await acceptRemoteCandidate(c);
}

function listenForCandidates(targetCallId, nodeName) {
  stopCandidates?.();
  const candRef = ref(db, `calls/${targetCallId}/${nodeName}`);
  stopCandidates = onChildAdded(candRef, snap => acceptRemoteCandidate(snap.val()));
}

function enableControls() {
  muted = false; cameraDisabled = false;
  $("mute-call").textContent = "Mute mic";
  $("camera-call").textContent = "Camera off";
  $("mute-call").classList.remove("hidden");
  $("camera-call").classList.toggle("hidden", callType !== "video");
}

function armTimeout() {
  clearTimeout(noAnswerTimer);
  noAnswerTimer = setTimeout(() => { if (callRef) endCall(true, "missed"); }, 45000);
}

async function sendIncomingPush(chatId, otherUid, id, kind, callerName, callerPhotoURL) {
  try {
    const token = await auth.currentUser?.getIdToken();
    if (!token || !chatId) return;
    await fetch(PUSH_URL, {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ chatId, callId: id, calleeUid: otherUid, kind, callerName, callerPhotoURL })
    });
  } catch {}
}

async function startCall(kind) {
  if (!selectedChat?.chatId) return alert("Open a private conversation first.");
  if (selectedChat.isGroup || !selectedChat.otherUid) return alert("Calls are available in private chats only.");
  if (callRef) return alert("A call is already active.");

  const sessionId = ++callSessionId;
  const activeChatId = selectedChat.chatId;
  const otherUid = selectedChat.otherUid;
  const activeName = selectedChat.name || "PrimeTalk member";
  const myName = selectedChat.myName || "PrimeTalk member";
  const myPhotoURL = selectedChat.myPhotoURL || "";

  callType = kind === "video" ? "video" : "audio";
  incoming = false;
  callRole = "caller";

  try {
    showCallScreen(activeName, callType.toUpperCase() + " CALL · RINGING", false);
    $("call-detail").textContent = "Waiting for the other person to answer…";
    ring();
    armTimeout();

    const newRef = push(ref(db, "calls"));
    callId = newRef.key;
    callRef = newRef;

    createPeer();
    await getLocalMedia(sessionId);

    peer.onicecandidate = event => {
      if (event.candidate && callId) {
        push(ref(db, `calls/${callId}/callerCandidates`), event.candidate.toJSON()).catch(() => {});
      }
    };

    const offer = await peer.createOffer();
    if (sessionId !== callSessionId || !peer) return;
    await peer.setLocalDescription(offer);

    await set(callRef, {
      chatId: activeChatId,
      callerUid: myUid,
      calleeUid: otherUid,
      callerName: myName,
      callerPhotoURL: myPhotoURL,
      kind: callType,
      offer: { type: offer.type, sdp: offer.sdp },
      status: "ringing",
      createdAt: serverTimestamp()
    });

    listenForCandidates(callId, "calleeCandidates");
    stopCallMeta = onValue(callRef, async snap => {
      if (sessionId !== callSessionId) return;
      const data = snap.val();
      if (!data) return endCall(false);
      if (["ended", "missed", "rejected"].includes(data.status)) {
        if (data.status === "rejected" || data.endReason === "declined") {
          window.dispatchEvent(new CustomEvent("primetalk-toast", { detail: "The call was declined." }));
        }
        return endCall(false);
      }
      if (data.answer?.sdp && peer && !peer.remoteDescription) {
        stopRing();
        clearTimeout(noAnswerTimer);
        startedAt = Date.now();
        await peer.setRemoteDescription(new RTCSessionDescription(data.answer));
        await applyQueuedCandidates();
        enableControls();
        $("end-call").textContent = "End call";
        $("call-state").textContent = callType.toUpperCase() + " CALL · CONNECTING";
      }
    });

    await sendIncomingPush(activeChatId, otherUid, callId, callType, myName, myPhotoURL);
  } catch (err) {
    if (sessionId !== callSessionId) return;
    alert(err.message || "Could not start the call.");
    await endCall(true);
  }
}

async function answerCall() {
  if (!callRef || !peer || answering || callRole !== "callee" || !incoming) return;
  const sessionId = callSessionId;
  answering = true;
  try {
    $("answer-call").disabled = true;
    $("call-state").textContent = "ANSWERING…";
    stopRing();
    clearTimeout(noAnswerTimer);

    const snap = await get(callRef);
    const data = snap.val();
    if (!data || data.status !== "ringing" || !data.offer?.sdp) throw new Error("Call no longer available.");

    await getLocalMedia(sessionId);
    await peer.setRemoteDescription(new RTCSessionDescription(data.offer));
    await applyQueuedCandidates();

    peer.onicecandidate = event => {
      if (event.candidate && callId) {
        push(ref(db, `calls/${callId}/calleeCandidates`), event.candidate.toJSON()).catch(() => {});
      }
    };

    const answer = await peer.createAnswer();
    await peer.setLocalDescription(answer);
    await update(callRef, {
      answer: { type: answer.type, sdp: answer.sdp },
      status: "connected",
      answeredAt: serverTimestamp()
    });

    startedAt = Date.now();
    incoming = false;
    enableControls();
    $("answer-call").classList.add("hidden");
    $("end-call").textContent = "End call";
    $("call-state").textContent = callType.toUpperCase() + " CALL · CONNECTED";
    listenForCandidates(callId, "callerCandidates");
  } catch (err) {
    alert(err.message || "Could not answer.");
    await endCall(true);
  } finally {
    answering = false;
  }
}

async function endCall(notify = false, reason = "ended") {
  callSessionId++;
  stopRing();
  clearTimeout(noAnswerTimer);

  const refToEnd = callRef;
  const idToEnd = callId;
  if (idToEnd) dismissedCallIds.add(idToEnd);
  const duration = startedAt ? Math.max(0, Math.round((Date.now() - startedAt) / 1000)) : 0;

  callRef = null;
  callId = null;
  stopSubscriptions();

  if (notify && refToEnd) {
    const status = reason === "declined" ? "rejected" : (reason === "missed" ? "missed" : "ended");
    update(refToEnd, { status, endReason: reason, endedAt: serverTimestamp(), durationSeconds: duration }).catch(() => {});
    if (idToEnd) {
      set(push(ref(db, "call_logs")), {
        callId: idToEnd, by: myUid, status, endReason: reason, durationSeconds: duration, at: serverTimestamp()
      }).catch(() => {});
    }
  }

  localMedia?.getTracks().forEach(t => t.stop());
  localMedia = null;
  peer?.close();
  peer = null;
  remoteMedia = null;
  queuedCandidates = [];

  if ($("remote-video")) { $("remote-video").srcObject = null; $("remote-video").classList.remove("audio-only"); }
  if ($("remote-audio")) $("remote-audio").srcObject = null;
  if ($("local-video")) $("local-video").srcObject = null;

  $("answer-call")?.classList.add("hidden");
  $("mute-call")?.classList.add("hidden");
  $("camera-call")?.classList.add("hidden");
  $("answer-call")?.removeAttribute("disabled");
  hideCallScreen();

  incoming = false; answering = false; callRole = "none"; startedAt = 0;
}

export function initCallFeatures(databaseInstance, user) {
  db = databaseInstance || rtdb;
  myUid = user.uid;
  buildCallScreen();

  document.addEventListener("click", event => {
    const button = event.target.closest("[data-call-kind]");
    if (button) startCall(button.dataset.callKind);
  });

  stopIncoming?.();
  const callsRoot = ref(db, "calls");
  stopIncoming = onValue(callsRoot, snap => {
    if (callRef || callRole === "caller" || answering) return;
    const val = snap.val() || {};
    const entry = Object.entries(val).find(([id, data]) =>
      data && !dismissedCallIds.has(id) && data.calleeUid === myUid && data.callerUid !== myUid && data.status === "ringing"
    );
    if (!entry) return;
    const [id, data] = entry;

    callSessionId++;
    callId = id;
    callRef = ref(db, `calls/${id}`);
    callType = data.kind === "video" ? "video" : "audio";
    incoming = true;
    callRole = "callee";

    createPeer();
    showCallScreen(data.callerName || "PrimeTalk member", "INCOMING " + callType.toUpperCase() + " CALL", true, data.callerPhotoURL || "");
    ring();
    armTimeout();
    listenForCandidates(id, "callerCandidates");

    stopCallMeta?.();
    stopCallMeta = onValue(callRef, s => {
      const d = s.val();
      if (!d || ["ended", "missed", "rejected"].includes(d.status)) endCall(false);
    });
  });
}

export function setActiveCallChat(chat) {
  selectedChat = chat;
}
