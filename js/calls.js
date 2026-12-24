import { auth } from "./firebase.js";
import {
  collection, collectionGroup, doc, addDoc, setDoc, updateDoc, onSnapshot,
  query, where, serverTimestamp, getDoc
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";

let dbRef, uid, activeChat = null, pc = null, localStream = null, remoteStream = null;
let stopCall = null, stopRemoteCandidates = null, stopLocalCandidates = null, stopIncoming = null;
let currentCallRef = null, currentCallId = null, callKind = "audio";
let pendingIce = [], ringTimer = null, ringContext = null, callStartedAt = null, callTimeout = null, micMuted = false, cameraOff = false, isIncomingCall = false;

const CALL_PUSH_WORKER_URL = "https://primetalk-call-push.nazimkhan01123.workers.dev";
const rtcConfig = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun1.l.google.com:19302" }] };
const byId = id => document.getElementById(id);

function ensureCallUi() {
  if (byId("call-overlay")) return;
  const overlay = document.createElement("section");
  overlay.id = "call-overlay";
  overlay.className = "call-overlay hidden";
  overlay.innerHTML = `
    <div class="call-card">
      <div class="call-glow">✦</div><div class="call-avatar" id="call-avatar">P</div>
      <p class="call-kicker" id="call-state">PRIMETALK CALL</p>
      <h2 id="call-person">Connecting…</h2>
      <p id="call-detail" class="call-detail">Secure peer-to-peer connection</p>
      <div class="call-videos"><video id="remote-video" autoplay playsinline></video><audio id="remote-audio" autoplay></audio><video id="local-video" autoplay muted playsinline></video></div>
      <div class="call-actions"><button id="answer-call" class="call-answer hidden">Answer</button><button id="mute-call" class="call-control hidden" type="button">Mute mic</button><button id="camera-call" class="call-control hidden" type="button">Camera off</button><button id="end-call" class="call-end">End call</button></div>
    </div>`;
  document.body.appendChild(overlay);
  byId("end-call").addEventListener("click", () => finishCall(true, isIncomingCall ? "declined" : "ended"));
  byId("answer-call").addEventListener("click", answerIncoming);
  byId("mute-call").addEventListener("click",()=>{if(!localStream)return;micMuted=!micMuted;localStream.getAudioTracks().forEach(track=>track.enabled=!micMuted);byId("mute-call").textContent=micMuted?"Unmute mic":"Mute mic";});
  byId("camera-call").addEventListener("click",()=>{if(!localStream)return;cameraOff=!cameraOff;localStream.getVideoTracks().forEach(track=>track.enabled=!cameraOff);byId("camera-call").textContent=cameraOff?"Camera on":"Camera off";});
}

function showOverlay(name, state, incoming = false, photoURL = "") {
  ensureCallUi();
  byId("call-overlay").classList.remove("hidden");
  byId("call-person").textContent = name || "PrimeTalk member";
  const avatar=byId("call-avatar");avatar.textContent=photoURL?"":(name||"P").trim().slice(0,1).toUpperCase();avatar.style.backgroundImage=photoURL?"url("+JSON.stringify(photoURL)+")":"";avatar.classList.toggle("has-photo",!!photoURL);
  if(incoming&&navigator.vibrate)navigator.vibrate([350,180,350,180,600]);
  byId("call-state").textContent = state;
  byId("call-detail").textContent = incoming ? "Incoming call — answer when you're ready." : "Peer-to-peer connection · Internet access required";
  byId("answer-call").classList.toggle("hidden", !incoming);
  byId("end-call").textContent = incoming ? "Decline" : "End call";
}
function hideOverlay() { byId("call-overlay")?.classList.add("hidden"); }
function stopRingtone(){if(ringTimer)clearInterval(ringTimer);ringTimer=null;try{ringContext?.close();}catch{}ringContext=null;}
function startRingtone(){stopRingtone();try{const AudioCtx=window.AudioContext||window.webkitAudioContext;if(!AudioCtx)return;ringContext=new AudioCtx();const beep=()=>{if(!ringContext||ringContext.state!=="running")return;const osc=ringContext.createOscillator(),gain=ringContext.createGain();osc.frequency.value=740;gain.gain.setValueAtTime(.0001,ringContext.currentTime);gain.gain.exponentialRampToValueAtTime(.12,ringContext.currentTime+.04);gain.gain.exponentialRampToValueAtTime(.0001,ringContext.currentTime+.35);osc.connect(gain);gain.connect(ringContext.destination);osc.start();osc.stop(ringContext.currentTime+.36);};beep();ringTimer=setInterval(beep,1300);}catch{}}
function showCallControls(kind){byId("mute-call").classList.remove("hidden");byId("camera-call").classList.toggle("hidden",kind!=="video");micMuted=false;cameraOff=false;byId("mute-call").textContent="Mute mic";byId("camera-call").textContent="Camera off";}
function stopListeners() {
  stopCall?.(); stopRemoteCandidates?.(); stopLocalCandidates?.();
  stopCall = stopRemoteCandidates = stopLocalCandidates = null;
}
async function getMedia(kind) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("Camera/microphone needs HTTPS and browser permission.");
  return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: kind === "video" ? { facingMode: "user" } : false });
}
async function addRemoteCandidate(candidate) {
  if (!pc) return;
  if (!pc.remoteDescription) { pendingIce.push(candidate); return; }
  try { await pc.addIceCandidate(new RTCIceCandidate(candidate)); } catch (err) { console.warn("ICE candidate:", err); }
}
async function flushRemoteCandidates() {
  const queued = pendingIce.splice(0);
  for (const candidate of queued) await addRemoteCandidate(candidate);
}
function setupPeer() {
  pc = new RTCPeerConnection(rtcConfig);
  remoteStream = new MediaStream();
  const remoteVideo = byId("remote-video");
  const remoteAudio = byId("remote-audio");
  remoteVideo.srcObject = remoteStream;
  remoteVideo.muted = true;
  remoteAudio.srcObject = remoteStream;
  remoteVideo.classList.toggle("audio-only", callKind !== "video");
  pc.ontrack = event => {
    const tracks = event.streams?.[0]?.getTracks?.() || [event.track];
    tracks.forEach(track => {
      if (track && !remoteStream.getTracks().some(existing => existing.id === track.id)) remoteStream.addTrack(track);
    });
    remoteVideo.srcObject = remoteStream;
    remoteAudio.srcObject = remoteStream;
    remoteVideo.play?.().catch(() => {});
    remoteAudio.play?.().catch(() => {});
  };
  pc.oniceconnectionstatechange = () => {
    if (!pc) return;
    if (["connected", "completed"].includes(pc.iceConnectionState)) byId("call-state").textContent = callKind.toUpperCase() + " CALL · CONNECTED";
    if (pc.iceConnectionState === "failed") byId("call-detail").textContent = "Network connection failed. This network may need a TURN relay.";
  };
  pc.onconnectionstatechange = () => {
    if (pc && ["failed", "disconnected"].includes(pc.connectionState)) byId("call-detail").textContent = "Connection interrupted. You can end this call and try again.";
    if (pc && pc.connectionState === "connected") byId("call-detail").textContent = "Connected";
  };
}
async function addLocalTracks(kind) {
  localStream = await getMedia(kind);
  byId("local-video").srcObject = localStream;
  byId("local-video").classList.toggle("audio-only", kind !== "video");
  localStream.getTracks().forEach(track => pc.addTrack(track, localStream));
}
async function startCall(kind) {
  if (!activeChat?.chatId) return alert("Open a conversation first.");
  if (activeChat.isGroup) return alert("Group calls are coming in a later update. Please use a private chat.");
  if (currentCallRef) return alert("You already have an active call.");
  try {
    callKind = kind; isIncomingCall = false;
    const otherUid = activeChat.otherUid;
    if (!otherUid) throw new Error("Could not identify the other participant.");
    // Do not gate calls on presence: a closed PWA may still be reachable by push.
    showOverlay(activeChat.name, kind === "video" ? "VIDEO CALL · RINGING" : "VOICE CALL · RINGING");
    startRingtone();callStartedAt=null;clearTimeout(callTimeout);callTimeout=setTimeout(()=>{if(currentCallRef){byId("call-state").textContent="NO ANSWER";byId("call-detail").textContent="No answer · saved as a missed call.";window.dispatchEvent(new CustomEvent("primetalk-toast",{detail:"No answer. The call was saved in call history."}));finishCall(true,"missed");}},45000);
    // Reserve the call immediately so rapid taps cannot start overlapping calls.
    const callRef = doc(collection(dbRef, "chats", activeChat.chatId, "calls"));
    currentCallRef = callRef; currentCallId = callRef.id;
    setupPeer(); await addLocalTracks(kind);
    const callerCandidates = collection(callRef, "callerCandidates");
    const calleeCandidates = collection(callRef, "calleeCandidates");
    pc.onicecandidate = e => {
      if (e.candidate) addDoc(callerCandidates, e.candidate.toJSON()).catch(err => console.warn("Caller ICE candidate:", err));
    };
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await setDoc(callRef, {
      chatId: activeChat.chatId, callerUid: uid, calleeUid: otherUid,
      callerName: activeChat.myName || "PrimeTalk member", callerPhotoURL: activeChat.myPhotoURL || "", kind,
      offer: { type: offer.type, sdp: offer.sdp }, status: "ringing",
      createdAt: serverTimestamp()
    });
    if (!CALL_PUSH_WORKER_URL.includes("YOUR-CLOUDFLARE-WORKER")) {
      auth.currentUser?.getIdToken().then(idToken => fetch(CALL_PUSH_WORKER_URL, {
        method: "POST",
        headers: { "Authorization": "Bearer " + idToken, "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: activeChat.chatId, callId: callRef.id, calleeUid: otherUid, kind, callerName: activeChat.myName || "PrimeTalk member", callerPhotoURL: activeChat.myPhotoURL || "" })
      })).then(async response => {
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || "Push notification could not be sent.");
        if (!result.sent) window.dispatchEvent(new CustomEvent("primetalk-toast", { detail: "Call started, but the other device has not enabled push alerts yet." }));
      }).catch(error => console.warn("Incoming call push:", error));
    }
    stopCall = onSnapshot(callRef, async snap => {
      const data = snap.data();
      if (!data) return;
      if (data.answer && !pc.currentRemoteDescription) {
        stopRingtone();clearTimeout(callTimeout);callStartedAt=Date.now();showCallControls(kind);
        await pc.setRemoteDescription(new RTCSessionDescription(data.answer));
        await flushRemoteCandidates();
        byId("call-state").textContent = kind.toUpperCase() + " CALL · CONNECTING";
      }
      if (["ended", "missed"].includes(data.status)) {
        if (data.endReason === "declined") window.dispatchEvent(new CustomEvent("primetalk-toast", { detail: "The call was declined." }));
        else if (data.status === "missed") window.dispatchEvent(new CustomEvent("primetalk-toast", { detail: data.endReason === "offline" ? "The user is offline." : "No answer. The call was missed." }));
        finishCall(false);
      }
    });
    stopRemoteCandidates = onSnapshot(calleeCandidates, snap => snap.docChanges().forEach(change => {
      if (change.type === "added") addRemoteCandidate(change.doc.data());
    }));
  } catch (err) { alert(err.message); await finishCall(true); }
}
async function answerIncoming() {
  if (!currentCallRef || !pc) return;
  isIncomingCall = false;
  try {
    await addLocalTracks(callKind);
    const callSnap = await import("https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js").then(m => m.getDoc(currentCallRef));
    const data = callSnap.data();
    stopRingtone();clearTimeout(callTimeout);callStartedAt=Date.now();
    await pc.setRemoteDescription(new RTCSessionDescription(data.offer));
    await flushRemoteCandidates();
    const answer = await pc.createAnswer();
    const candidates = collection(currentCallRef, "calleeCandidates");
    pc.onicecandidate = e => {
      if (e.candidate) addDoc(candidates, e.candidate.toJSON()).catch(err => console.warn("Callee ICE candidate:", err));
    };
    await pc.setLocalDescription(answer);
    await updateDoc(currentCallRef, { answer: { type: answer.type, sdp: answer.sdp }, status: "answered" });
    byId("call-state").textContent = callKind.toUpperCase() + " CALL · CONNECTING";showCallControls(callKind);
    byId("answer-call").classList.add("hidden"); byId("end-call").textContent = "End call";
    stopRemoteCandidates = onSnapshot(collection(currentCallRef, "callerCandidates"), snap => snap.docChanges().forEach(change => {
      if (change.type === "added") addRemoteCandidate(change.doc.data());
    }));
  } catch (err) { alert(err.message); await finishCall(true); }
}
async function finishCall(notify, endReason = "ended") {
  const ref = currentCallRef;
  stopListeners();stopRingtone();clearTimeout(callTimeout);
  try { if (notify && ref) await updateDoc(ref, { status: endReason === "missed" ? "missed" : "ended", endReason, endedAt: serverTimestamp(), durationSeconds:callStartedAt?Math.max(0,Math.round((Date.now()-callStartedAt)/1000)):0 }); } catch {}
  pendingIce = [];
  localStream?.getTracks().forEach(t => t.stop()); localStream = null;
  pc?.close(); pc = null; remoteStream = null;
  if (byId("remote-video")) { byId("remote-video").srcObject = null; byId("remote-video").classList.remove("audio-only"); }
  if (byId("remote-audio")) byId("remote-audio").srcObject = null;
  if (byId("local-video")) byId("local-video").srcObject = null;
  currentCallRef = null; currentCallId = null;callStartedAt=null;isIncomingCall=false;byId("mute-call")?.classList.add("hidden");byId("camera-call")?.classList.add("hidden");hideOverlay();
}
export function initCallFeatures(db, user) {
  dbRef = db; uid = user.uid; ensureCallUi();
  document.addEventListener("click", event => {
    const button = event.target.closest("[data-call-kind]");
    if (button) startCall(button.dataset.callKind);
  });
  // Keep the collection-group query to one equality filter so incoming calls do not depend on a composite index.
  const incoming = query(collectionGroup(db, "calls"), where("calleeUid", "==", uid));
  stopIncoming = onSnapshot(incoming, snap => {
    if (currentCallRef) return;
    const pendingCalls = snap.docs.filter(item => item.data()?.status === "ringing");
    if (!pendingCalls.length) return;
    pendingCalls.sort((a, b) => (b.data()?.createdAt?.toMillis?.() || 0) - (a.data()?.createdAt?.toMillis?.() || 0));
    const callDoc = pendingCalls[0], data = callDoc.data();
    const path = callDoc.ref.path.split("/");
    if (path.length < 4) return;
    currentCallRef = callDoc.ref; currentCallId = callDoc.id; callKind = data.kind || "audio"; isIncomingCall = true;
    setupPeer();
    showOverlay(data.callerName || "PrimeTalk member", "INCOMING " + callKind.toUpperCase() + " CALL", true, data.callerPhotoURL || "");
    startRingtone();clearTimeout(callTimeout);callTimeout=setTimeout(()=>{if(currentCallRef?.id===callDoc.id){byId("call-state").textContent="MISSED CALL";finishCall(true,"missed");}},45000);
    stopCall = onSnapshot(callDoc.ref, s => { if (!s.exists() || ["ended", "missed"].includes(s.data().status)) finishCall(false); });
    stopLocalCandidates = onSnapshot(collection(callDoc.ref, "callerCandidates"), s => s.docChanges().forEach(change => {
      if (change.type === "added") addRemoteCandidate(change.doc.data());
    }));
    const callUrl = new URL(window.location.href);
    const requestedAction = callUrl.searchParams.get("callAction");
    const requestedCallId = callUrl.searchParams.get("incomingCall");
    if (requestedCallId === callDoc.id && requestedAction) {
      callUrl.searchParams.delete("callAction");
      callUrl.searchParams.delete("incomingCall");
      window.history.replaceState(window.history.state, "", callUrl.pathname + callUrl.search + callUrl.hash);
      if (requestedAction === "answer") answerIncoming();
      else if (requestedAction === "decline") finishCall(true, "declined");
    }
    getDoc(doc(dbRef,"publicProfiles",data.callerUid)).then(async p=>{if(p.exists()&&currentCallRef?.id===callDoc.id){const profile=p.data();showOverlay(profile.displayName||data.callerName,"INCOMING "+callKind.toUpperCase()+" CALL",true,profile.photoURL||"");}}).catch(()=>{});
  }, err => {
    console.error("Incoming call listener:", err);
    window.dispatchEvent(new CustomEvent("primetalk-toast", { detail: "Incoming calls could not load: " + (err?.message || "Check Firestore permissions.") }));
  });
  // Use the same single-field collection-group query as incoming calls; filter missed calls locally.
  // This avoids requiring a composite Firestore index for calleeUid + status.
  const missed = query(collectionGroup(db, "calls"), where("calleeUid", "==", uid));
  onSnapshot(missed, snap => {
    snap.docChanges().forEach(change => {
      if (change.type !== "added") return;
      const data = change.doc.data();
      if (data.status !== "missed") return;
      if (data.missedNotifiedAt) return;
      getDoc(doc(dbRef, "publicProfiles", data.callerUid)).then(p => {
        const name = p.exists() ? p.data().displayName : (data.callerName || "PrimeTalk member");
        if (typeof window !== "undefined") {
          const message = "Missed " + (data.kind === "video" ? "video" : "voice") + " call from " + name;
          if (document.visibilityState === "visible") window.dispatchEvent(new CustomEvent("primetalk-toast", { detail: message }));
          else if ("Notification" in window && Notification.permission === "granted") new Notification("PrimeTalk · Missed call", { body: message });
        }
        updateDoc(change.doc.ref, { missedNotifiedAt: serverTimestamp() }).catch(err => console.warn("Could not mark missed call:", err));
      }).catch(err => console.warn("Missed call profile:", err));
    });
  }, err => console.warn("Missed call listener:", err));
}
export function setActiveCallChat(chat) { activeChat = chat; }
