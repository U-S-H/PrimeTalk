import { auth } from "./firebase.js";
import {
  collection, collectionGroup, doc, addDoc, setDoc, updateDoc, getDoc,
  onSnapshot, query, where, serverTimestamp
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";

const PUSH_URL = "https://primetalk-call-push.nazimkhan01123.workers.dev";
const RTC_CONFIG = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" }
  ]
};

const $ = id => document.getElementById(id);

let db, myUid, selectedChat = null;
let callRef = null, peer = null, localMedia = null, remoteMedia = null;
let callType = "audio", incoming = false, answering = false, muted = false, cameraDisabled = false, callRole = "none";
let callUnsubscribe = null, candidateUnsubscribe = null, incomingUnsubscribe = null;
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
    localMedia.getAudioTracks().forEach(track => { track.enabled = !muted; });
    $("mute-call").textContent = muted ? "Unmute mic" : "Mute mic";
  });
  $("camera-call").addEventListener("click", () => {
    if (!localMedia) return;
    cameraDisabled = !cameraDisabled;
    localMedia.getVideoTracks().forEach(track => { track.enabled = !cameraDisabled; });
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
  if (ringInterval) {
    clearInterval(ringInterval);
    ringInterval = null;
  }
  if (navigator.vibrate) {
    try { navigator.vibrate(0); } catch {}
  }
  const ctx = ringAudio;
  ringAudio = null;
  if (ctx) {
    try {
      if (ctx.state !== "closed") ctx.close().catch(() => {});
    } catch {}
  }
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
      if (ctx.state === "suspended") ctx.resume().catch(() => {});
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      const now = ctx.currentTime;
      oscillator.frequency.value = 740;
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.1, now + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.32);
      oscillator.connect(gain);
      gain.connect(ctx.destination);
      oscillator.start(now);
      oscillator.stop(now + 0.33);
      oscillator.onended = () => {
        try { oscillator.disconnect(); gain.disconnect(); } catch {}
      };
    };

    beep();
    ringInterval = setInterval(beep, 1300);
  } catch (error) {
    console.warn("Call ringtone:", error);
  }
}

function stopSubscriptions() {
  callUnsubscribe?.();
  candidateUnsubscribe?.();
  callUnsubscribe = candidateUnsubscribe = null;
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
      if (track && !remoteMedia.getTracks().some(item => item.id === track.id)) {
        remoteMedia.addTrack(track);
      }
    }
    $("remote-video").srcObject = remoteMedia;
    $("remote-audio").srcObject = remoteMedia;
    $("remote-video").play?.().catch(() => {});
    $("remote-audio").play?.().catch(() => {});
  };

  peer.onconnectionstatechange = () => {
    if (!peer) return;
    if (peer.connectionState === "connected") {
      $("call-state").textContent = callType.toUpperCase() + " CALL · CONNECTED";
      $("call-detail").textContent = "Call connected";
    } else if (["failed", "disconnected"].includes(peer.connectionState)) {
      $("call-detail").textContent = "Network connection interrupted. Try again.";
    }
  };

  peer.oniceconnectionstatechange = () => {
    if (peer?.iceConnectionState === "failed") {
      $("call-detail").textContent = "Could not establish a network path. This network may require a TURN relay.";
    }
  };
}

async function getLocalMedia(sessionId) {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("Camera/microphone requires HTTPS and browser permission.");
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    video: callType === "video" ? { facingMode: "user" } : false
  });
  if (sessionId !== callSessionId || !peer) {
    stream.getTracks().forEach(track => track.stop());
    throw new Error("Call cancelled.");
  }
  localMedia = stream;
  $("local-video").srcObject = localMedia;
  $("local-video").classList.toggle("audio-only", callType !== "video");
  localMedia.getTracks().forEach(track => peer.addTrack(track, localMedia));
}

async function acceptRemoteCandidate(candidate) {
  if (!peer) return;
  if (!peer.remoteDescription) {
    queuedCandidates.push(candidate);
    return;
  }
  try {
    await peer.addIceCandidate(new RTCIceCandidate(candidate));
  } catch (error) {
    console.warn("Could not add ICE candidate:", error);
  }
}

async function applyQueuedCandidates() {
  const pending = queuedCandidates.splice(0);
  for (const candidate of pending) {
    await acceptRemoteCandidate(candidate);
  }
}

function listenForCandidates(ref, collectionName) {
  candidateUnsubscribe?.();
  candidateUnsubscribe = onSnapshot(collection(ref, collectionName), snapshot => {
    snapshot.docChanges().forEach(change => {
      if (change.type === "added") acceptRemoteCandidate(change.doc.data());
    });
  }, error => console.error("Call candidate listener:", error));
}

function enableControls() {
  muted = false;
  cameraDisabled = false;
  $("mute-call").textContent = "Mute mic";
  $("camera-call").textContent = "Camera off";
  $("mute-call").classList.remove("hidden");
  $("camera-call").classList.toggle("hidden", callType !== "video");
}

function armTimeout() {
  clearTimeout(noAnswerTimer);
  noAnswerTimer = setTimeout(() => {
    if (callRef) endCall(true, "missed");
  }, 45000);
}

async function sendIncomingPush(chatId, otherUid, callId, kind, callerName, callerPhotoURL) {
  try {
    const token = await auth.currentUser?.getIdToken();
    if (!token || !chatId) return;
    const response = await fetch(PUSH_URL, {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({
        chatId, callId, calleeUid: otherUid, kind,
        callerName, callerPhotoURL
      })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "Push notification failed");
    if (!result.sent) {
      window.dispatchEvent(new CustomEvent("primetalk-toast", {
        detail: "Call started, but the other device has not enabled push notifications."
      }));
    }
  } catch (error) {
    console.warn("Incoming call notification:", error);
  }
}

async function startCall(kind) {
  if (!selectedChat?.chatId) return alert("Open a private conversation first.");
  if (selectedChat.isGroup || !selectedChat.otherUid) return alert("Calls are available in private chats only.");
  if (callRef) return alert("A call is already active.");

  const sessionId = ++callSessionId;
  const activeChatId = selectedChat.chatId;
  const activeName = selectedChat.name;
  const myName = selectedChat.myName || "PrimeTalk member";
  const myPhotoURL = selectedChat.myPhotoURL || "";

  callType = kind === "video" ? "video" : "audio";
  incoming = false;
  callRole = "caller";

  try {
    const chatSnapshot = await getDoc(doc(db, "chats", activeChatId));
    if (sessionId !== callSessionId) return;
    if (!chatSnapshot.exists()) throw new Error("This conversation no longer exists.");
    const members = chatSnapshot.data().members || [];
    if (!members.includes(myUid) || members.length !== 2) throw new Error("This is not a valid one-to-one conversation.");
    const otherUid = members.find(uid => uid !== myUid);
    if (!otherUid || otherUid === myUid) throw new Error("The recipient could not be verified.");
    if (selectedChat?.chatId === activeChatId) selectedChat.otherUid = otherUid;

    showCallScreen(activeName, callType.toUpperCase() + " CALL · RINGING", false);
    $("call-detail").textContent = "Waiting for the other person to answer…";
    ring();
    armTimeout();

    callRef = doc(collection(db, "chats", activeChatId, "calls"));
    createPeer();
    await getLocalMedia(sessionId);

    peer.onicecandidate = event => {
      if (event.candidate && callRef) {
        addDoc(collection(callRef, "callerCandidates"), event.candidate.toJSON())
          .catch(error => console.warn("Caller ICE write:", error));
      }
    };

    const offer = await peer.createOffer();
    if (sessionId !== callSessionId || !peer) return;
    await peer.setLocalDescription(offer);
    if (sessionId !== callSessionId || !callRef) return;

    await setDoc(callRef, {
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
    if (sessionId !== callSessionId || !callRef) return;

    listenForCandidates(callRef, "calleeCandidates");
    callUnsubscribe = onSnapshot(callRef, async snapshot => {
      if (sessionId !== callSessionId) return;
      if (!snapshot.exists()) return endCall(false);
      const data = snapshot.data();
      if (data.status === "ended" || data.status === "missed") {
        if (data.endReason === "declined") {
          window.dispatchEvent(new CustomEvent("primetalk-toast", { detail: "The call was declined." }));
        }
        return endCall(false);
      }
      if (data.answer?.sdp && peer && !peer.remoteDescription) {
        try {
          stopRing();
          clearTimeout(noAnswerTimer);
          startedAt = Date.now();
          await peer.setRemoteDescription(new RTCSessionDescription(data.answer));
          await applyQueuedCandidates();
          if (sessionId !== callSessionId) return;
          enableControls();
          $("end-call").textContent = "End call";
          $("call-state").textContent = callType.toUpperCase() + " CALL · CONNECTING";
          $("call-detail").textContent = "Connecting audio and video…";
        } catch (sdpError) {
          console.error("Failed to apply remote answer:", sdpError);
          window.dispatchEvent(new CustomEvent("primetalk-toast", {
            detail: "Call connection failed due to a signaling error."
          }));
          endCall(true, "ended");
        }
      }
    }, error => {
      console.error("Outgoing call listener:", error);
      endCall(false);
    });

    const callId = callRef.id;
    await sendIncomingPush(activeChatId, otherUid, callId, callType, myName, myPhotoURL);
  } catch (error) {
    if (sessionId !== callSessionId) return;
    alert(error.message || "Could not start the call.");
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

    const snapshot = await getDoc(callRef);
    if (sessionId !== callSessionId) return;
    if (!snapshot.exists() || snapshot.data().status !== "ringing") {
      throw new Error("This call is no longer available.");
    }
    const data = snapshot.data();
    if (!data?.offer?.type || !data?.offer?.sdp) {
      throw new Error("Call offer is missing or invalid.");
    }

    await getLocalMedia(sessionId);
    await peer.setRemoteDescription(new RTCSessionDescription(data.offer));
    await applyQueuedCandidates();
    if (sessionId !== callSessionId || !peer) return;

    peer.onicecandidate = event => {
      if (event.candidate && callRef) {
        addDoc(collection(callRef, "calleeCandidates"), event.candidate.toJSON())
          .catch(error => console.warn("Callee ICE write:", error));
      }
    };

    const answer = await peer.createAnswer();
    if (sessionId !== callSessionId || !peer) return;
    await peer.setLocalDescription(answer);
    if (sessionId !== callSessionId || !callRef) return;

    await updateDoc(callRef, {
      answer: { type: answer.type, sdp: answer.sdp },
      status: "answered",
      answeredAt: serverTimestamp()
    });
    if (sessionId !== callSessionId) return;

    startedAt = Date.now();
    incoming = false;
    callUnsubscribe?.();
    callUnsubscribe = null;
    enableControls();
    $("answer-call").classList.add("hidden");
    $("end-call").textContent = "End call";
    $("call-state").textContent = callType.toUpperCase() + " CALL · CONNECTING";
    $("call-detail").textContent = "Connecting audio and video…";

    listenForCandidates(callRef, "callerCandidates");
    callUnsubscribe = onSnapshot(callRef, snapshotNow => {
      if (sessionId !== callSessionId) return;
      if (!snapshotNow.exists() || ["ended", "missed"].includes(snapshotNow.data().status)) {
        endCall(false);
      }
    }, error => {
      console.error("Answered call listener:", error);
      endCall(false);
    });
  } catch (error) {
    if (sessionId !== callSessionId) return;
    alert(error.message || "Could not answer the call.");
    await endCall(true);
  } finally {
    answering = false;
  }
}

async function endCall(notify = false, reason = "ended") {
  callSessionId++;
  stopRing();
  clearTimeout(noAnswerTimer);
  const ref = callRef;
  if (ref?.id) dismissedCallIds.add(ref.id);
  const duration = startedAt ? Math.max(0, Math.round((Date.now() - startedAt) / 1000)) : 0;
  callRef = null;
  stopSubscriptions();

  if (notify && ref) {
    try {
      await updateDoc(ref, {
        status: reason === "missed" ? "missed" : "ended",
        endReason: reason,
        endedAt: serverTimestamp(),
        durationSeconds: duration
      });
    } catch (error) {
      console.warn("Could not update call status:", error);
    }
  }

  localMedia?.getTracks().forEach(track => track.stop());
  localMedia = null;
  peer?.close();
  peer = null;
  remoteMedia = null;
  queuedCandidates = [];

  if ($("remote-video")) {
    $("remote-video").srcObject = null;
    $("remote-video").classList.remove("audio-only");
  }
  if ($("remote-audio")) $("remote-audio").srcObject = null;
  if ($("local-video")) $("local-video").srcObject = null;

  $("answer-call")?.classList.add("hidden");
  $("mute-call")?.classList.add("hidden");
  $("camera-call")?.classList.add("hidden");
  $("answer-call")?.removeAttribute("disabled");
  hideCallScreen();

  incoming = false;
  answering = false;
  callRole = "none";
  startedAt = 0;
}

function handleIncomingSnapshot(snapshot) {
  if (callRef || callRole === "caller" || answering) return;
  const now = Date.now();
  const candidates = snapshot.docs
    .filter(item => {
      if (dismissedCallIds.has(item.id)) return false;
      const data = item.data();
      if (data.calleeUid !== myUid || data.callerUid === myUid || data.status !== "ringing") return false;
      const created = data.createdAt?.toMillis?.();
      return !created || now - created < 60000;
    })
    .sort((a, b) => (b.data().createdAt?.toMillis?.() || 0) - (a.data().createdAt?.toMillis?.() || 0));

  if (!candidates.length) return;
  const item = candidates[0];
  const data = item.data();
  if (data.calleeUid !== myUid || data.callerUid === myUid) return;

  callSessionId++;
  callRef = item.ref;
  callType = data.kind === "video" ? "video" : "audio";
  incoming = true;
  callRole = "callee";
  createPeer();
  showCallScreen(
    data.callerName || "PrimeTalk member",
    "INCOMING " + callType.toUpperCase() + " CALL",
    true,
    data.callerPhotoURL || ""
  );
  ring();
  armTimeout();
  listenForCandidates(callRef, "callerCandidates");
  callUnsubscribe = onSnapshot(callRef, snapshotNow => {
    if (!snapshotNow.exists() || ["ended", "missed"].includes(snapshotNow.data().status)) {
      endCall(false);
    }
  }, error => {
    console.error("Incoming call listener:", error);
    endCall(false);
  });

  const url = new URL(window.location.href);
  const action = url.searchParams.get("callAction");
  const requestedId = url.searchParams.get("incomingCall");
  if (requestedId === item.id && action) {
    url.searchParams.delete("callAction");
    url.searchParams.delete("incomingCall");
    history.replaceState(history.state, "", url.pathname + url.search + url.hash);
    if (action === "answer") answerCall();
    if (action === "decline") endCall(true, "declined");
  }
}

export function initCallFeatures(firestore, user) {
  db = firestore;
  myUid = user.uid;
  buildCallScreen();
  document.addEventListener("click", event => {
    const button = event.target.closest("[data-call-kind]");
    if (button) startCall(button.dataset.callKind);
  });
  if (incomingUnsubscribe) incomingUnsubscribe();
  const incomingCalls = query(collectionGroup(db, "calls"), where("calleeUid", "==", myUid));
  incomingUnsubscribe = onSnapshot(incomingCalls, handleIncomingSnapshot, error => {
    console.error("Incoming call query:", error);
    window.dispatchEvent(new CustomEvent("primetalk-toast", {
      detail: `Incoming calls error (${error.code || "query"}): ${error.message}`
    }));
  });
}

export function setActiveCallChat(chat) {
  selectedChat = chat;
}
