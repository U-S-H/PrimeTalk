import { auth } from "./firebase.js";
import {
  collection, collectionGroup, doc, addDoc, setDoc, updateDoc, getDoc,
  onSnapshot, query, where, serverTimestamp
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";

// PrimeTalk 1-to-1 calling: one call document + two ICE candidate subcollections.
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
let queuedCandidates = [], ringInterval = null, ringAudio = null, noAnswerTimer = null, startedAt = 0;

function buildCallScreen() {
  if ($("call-overlay")) return;
  const root = document.createElement("section");
  root.id = "call-overlay";
  root.className = "call-overlay hidden";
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
  $("call-overlay").classList.remove("hidden");
  $("call-person").textContent = name || "PrimeTalk member";
  const avatar = $("call-avatar");
  avatar.textContent = photo ? "" : (name || "P").trim().slice(0, 1).toUpperCase();
  avatar.style.backgroundImage = photo ? "url(" + JSON.stringify(photo) + ")" : "";
  avatar.classList.toggle("has-photo", Boolean(photo));
  $("call-state").textContent = state;
  $("call-detail").textContent = isIncoming ? "Incoming call" : "Connecting securely";
  $("answer-call").classList.toggle("hidden", !(isIncoming && callRole === "callee" && callRef));
  $("end-call").textContent = isIncoming ? "Decline" : "Cancel call";
  if (isIncoming && navigator.vibrate) navigator.vibrate([350, 180, 350, 180, 600]);
}
function hideCallScreen() { $("call-overlay")?.classList.add("hidden"); }

function stopRing() {
  if (ringInterval) clearInterval(ringInterval);
  ringInterval = null;
  try { ringAudio?.close(); } catch {}
  ringAudio = null;
}
function ring() {
  stopRing();
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    ringAudio = new AudioContext();
    const beep = () => {
      if (!ringAudio || ringAudio.state !== "running") return;
      const oscillator = ringAudio.createOscillator();
      const gain = ringAudio.createGain();
      oscillator.frequency.value = 740;
      gain.gain.setValueAtTime(0.0001, ringAudio.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.1, ringAudio.currentTime + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.0001, ringAudio.currentTime + 0.32);
      oscillator.connect(gain);
      gain.connect(ringAudio.destination);
      oscillator.start();
      oscillator.stop(ringAudio.currentTime + 0.33);
    };
    beep();
    ringInterval = setInterval(beep, 1300);
  } catch (error) { console.warn("Call ringtone:", error); }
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
      if (track && !remoteMedia.getTracks().some(item => item.id === track.id)) remoteMedia.addTrack(track);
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
async function getLocalMedia() {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("Camera/microphone requires HTTPS and browser permission.");
  }
  localMedia = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    video: callType === "video" ? { facingMode: "user" } : false
  });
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
  try { await peer.addIceCandidate(new RTCIceCandidate(candidate)); }
  catch (error) { console.warn("Could not add ICE candidate:", error); }
}
async function applyQueuedCandidates() {
  const pending = queuedCandidates.splice(0);
  for (const candidate of pending) await acceptRemoteCandidate(candidate);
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
async function sendIncomingPush(otherUid, callId, kind, callerName, callerPhotoURL) {
  try {
    const token = await auth.currentUser?.getIdToken();
    if (!token) return;
    const response = await fetch(PUSH_URL, {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({
        chatId: selectedChat.chatId, callId, calleeUid: otherUid, kind,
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
  } catch (error) { console.warn("Incoming call notification:", error); }
}

async function startCall(kind) {
  if (!selectedChat?.chatId) return alert("Open a private conversation first.");
  if (selectedChat.isGroup || !selectedChat.otherUid) return alert("Calls are available in private chats only.");
  if (callRef) return alert("A call is already active.");
  callType = kind === "video" ? "video" : "audio";
  incoming = false;
  try {
    // Re-read the chat from Firestore; never trust a stale/incorrect chat partner UID.
    const chatSnapshot = await getDoc(doc(db, "chats", selectedChat.chatId));
    if (!chatSnapshot.exists()) throw new Error("This conversation no longer exists.");
    const members = chatSnapshot.data().members || [];
    if (!members.includes(myUid) || members.length !== 2) throw new Error("This is not a valid one-to-one conversation.");
    const otherUid = members.find(uid => uid !== myUid);
    if (!otherUid || otherUid === myUid) throw new Error("The recipient could not be verified.");
    selectedChat.otherUid = otherUid;
    callRole = "caller";
    showCallScreen(selectedChat.name, callType.toUpperCase() + " CALL · RINGING");
    $("call-detail").textContent = "Waiting for the other person to answer…";
    ring();
    armTimeout();
    callRef = doc(collection(db, "chats", selectedChat.chatId, "calls"));
    createPeer();
    await getLocalMedia();
    peer.onicecandidate = event => {
      if (event.candidate && callRef) {
        addDoc(collection(callRef, "callerCandidates"), event.candidate.toJSON())
          .catch(error => console.warn("Caller ICE write:", error));
      }
    };
    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    await setDoc(callRef, {
      chatId: selectedChat.chatId,
      callerUid: myUid,
      calleeUid: otherUid,
      callerName: selectedChat.myName || "PrimeTalk member",
      callerPhotoURL: selectedChat.myPhotoURL || "",
      kind: callType,
      offer: { type: offer.type, sdp: offer.sdp },
      status: "ringing",
      createdAt: serverTimestamp()
    });
    listenForCandidates(callRef, "calleeCandidates");
    callUnsubscribe = onSnapshot(callRef, async snapshot => {
      if (!snapshot.exists()) return endCall(false);
      const data = snapshot.data();
      if (data.status === "ended" || data.status === "missed") {
        if (data.endReason === "declined") {
          window.dispatchEvent(new CustomEvent("primetalk-toast", { detail: "The call was declined." }));
        }
        return endCall(false);
      }
      if (data.answer && !peer?.remoteDescription) {
        stopRing();
        clearTimeout(noAnswerTimer);
        startedAt = Date.now();
        await peer.setRemoteDescription(new RTCSessionDescription(data.answer));
        await applyQueuedCandidates();
        enableControls();
        $("end-call").textContent = "End call";
        $("call-state").textContent = callType.toUpperCase() + " CALL · CONNECTING";
        $("call-detail").textContent = "Connecting audio and video…";
      }
    }, error => {
      console.error("Outgoing call listener:", error);
      endCall(false);
    });
    await sendIncomingPush(otherUid, callRef.id, callType,
      selectedChat.myName || "PrimeTalk member", selectedChat.myPhotoURL || "");
  } catch (error) {
    alert(error.message || "Could not start the call.");
    await endCall(true);
  }
}

async function answerCall() {
  if (!callRef || !peer || answering || callRole !== "callee" || !incoming) return;
  answering = true;
  try {
    $("answer-call").disabled = true;
    $("call-state").textContent = "ANSWERING…";
    stopRing();
    clearTimeout(noAnswerTimer);
    const snapshot = await getDoc(callRef);
    if (!snapshot.exists() || snapshot.data().status !== "ringing") {
      throw new Error("This call is no longer available.");
    }
    const data = snapshot.data();
    await getLocalMedia();
    await peer.setRemoteDescription(new RTCSessionDescription(data.offer));
    await applyQueuedCandidates();
    // Attach the ICE handler BEFORE setLocalDescription; otherwise early
    // candidates can be emitted and lost before trickle signaling is ready.
    peer.onicecandidate = event => {
      if (event.candidate && callRef) {
        addDoc(collection(callRef, "calleeCandidates"), event.candidate.toJSON())
          .catch(error => console.warn("Callee ICE write:", error));
      }
    };
    const answer = await peer.createAnswer();
    await peer.setLocalDescription(answer);
    await updateDoc(callRef, {
      answer: { type: answer.type, sdp: answer.sdp },
      status: "answered",
      answeredAt: serverTimestamp()
    });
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
      if (!snapshotNow.exists() || ["ended", "missed"].includes(snapshotNow.data().status)) endCall(false);
    }, error => { console.error("Answered call listener:", error); endCall(false); });
  } catch (error) {
    alert(error.message || "Could not answer the call.");
    await endCall(true);
  } finally {
    answering = false;
  }
}

async function endCall(notify = false, reason = "ended") {
  const ref = callRef;
  const duration = startedAt ? Math.max(0, Math.round((Date.now() - startedAt) / 1000)) : 0;
  callRef = null;
  stopSubscriptions();
  stopRing();
  clearTimeout(noAnswerTimer);
  if (notify && ref) {
    try {
      await updateDoc(ref, {
        status: reason === "missed" ? "missed" : "ended",
        endReason: reason,
        endedAt: serverTimestamp(),
        durationSeconds: duration
      });
    } catch (error) { console.warn("Could not update call status:", error); }
  }
  localMedia?.getTracks().forEach(track => track.stop());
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
  incoming = false;
  callRole = "none";
  startedAt = 0;
}

function handleIncomingSnapshot(snapshot) {
  if (callRef) return;
  const now = Date.now();
  const candidates = snapshot.docs
    .filter(item => {
      const data = item.data();
      if (data.calleeUid !== myUid || data.callerUid === myUid || data.status !== "ringing") return false;
      const created = data.createdAt?.toMillis?.();
      return !created || now - created < 60000;
    })
    .sort((a, b) => (b.data().createdAt?.toMillis?.() || 0) - (a.data().createdAt?.toMillis?.() || 0));
  if (!candidates.length) return;
  const item = candidates[0];
  const data = item.data();
  callRef = item.ref;
  if (data.calleeUid !== myUid || data.callerUid === myUid) return;
  callType = data.kind === "video" ? "video" : "audio";
  incoming = true;
  callRole = "callee";
  createPeer();
  showCallScreen(data.callerName || "PrimeTalk member",
    "INCOMING " + callType.toUpperCase() + " CALL", true, data.callerPhotoURL || "");
  ring();
  armTimeout();
  listenForCandidates(callRef, "callerCandidates");
  callUnsubscribe = onSnapshot(callRef, snapshotNow => {
    if (!snapshotNow.exists() || ["ended", "missed"].includes(snapshotNow.data().status)) endCall(false);
  }, error => { console.error("Incoming call listener:", error); endCall(false); });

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
      detail: "Incoming calls could not load. Check Firestore access and try again."
    }));
  });
}
export function setActiveCallChat(chat) {
  selectedChat = chat;
}
