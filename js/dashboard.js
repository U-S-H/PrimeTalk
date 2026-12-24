import { auth, db, rtdb } from "./firebase.js";
import { onAuthStateChanged, signOut, updateProfile } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import {
  collection, doc, getDoc, getDocs, setDoc, updateDoc, addDoc, deleteField,
  query, where, onSnapshot, serverTimestamp, limit, orderBy, startAt, endAt, deleteDoc, Timestamp,
  writeBatch
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";

import { initCallFeatures, setActiveCallChat } from "./calls.js";
import { enablePushNotifications, cacheChatNotificationPreference } from "./notifications.js";

const $ = (s) => document.querySelector(s);
const profileCache = new Map();
const REACTIONS = ["❤️","😂","👍","😮","😢","🔥"];
function withStartupTimeout(task,ms,label){return Promise.race([Promise.resolve(task),new Promise((_,reject)=>setTimeout(()=>reject(new Error(label+" timed out. Check your internet connection and Firestore setup.")),ms))]);}
let startupAuthResolved=false;
const startupFailsafe=setTimeout(()=>{if(startupAuthResolved)return;const loader=$("#app-loader");if(!loader)return;const note=loader.querySelector(".loader-status");if(note)note.textContent="Could not verify your session. Please sign in again.";let retry=loader.querySelector(".loader-retry");if(!retry){retry=document.createElement("button");retry.className="loader-retry";retry.type="button";retry.textContent="Back to sign in";retry.addEventListener("click",()=>location.replace("./"));loader.appendChild(retry);}},12000);
const list = $("#items-list"), chatPanel = $("#chat-panel"), toastEl = $("#toast");
let currentUser = null, myProfile = null, activeView = "chats", activeChatId = null;
let stopList = null, stopMessages = null, stopChatMeta = null, stopPresence = null, toastTimer = null, chatCache = [], typingTimer = null, recorder = null, audioChunks = [], presenceHeartbeatTimer = null, listPresenceUnsubs = [];

// Register auth immediately so later UI setup errors cannot strand the startup loader.
onAuthStateChanged(auth,async user=>{
  startupAuthResolved=true;clearTimeout(startupFailsafe);
  if(!user){window.location.href="./";return;}
  currentUser=user;
  initAppBackNavigation();
  showView("chats");
  requestAnimationFrame(()=>document.body.classList.add("app-ready"));
  try{
    const profileRef=doc(db,"publicProfiles",user.uid);
    let profileSnap=await withStartupTimeout(getDoc(profileRef),12000,"Profile loading");
    if(!profileSnap.exists()){
      const base=(user.displayName||"member").toLowerCase().replace(/[^a-z0-9]/g,"").slice(0,14)||"member";
      const handle=base+user.uid.slice(-5).toLowerCase();
      await withStartupTimeout(setDoc(profileRef,{uid:user.uid,displayName:user.displayName||"PrimeTalk member",handle,photoURL:"",bio:"",createdAt:serverTimestamp()}),10000,"Profile setup");
      profileSnap=await withStartupTimeout(getDoc(profileRef),10000,"Profile refresh");
    }
    myProfile=profileSnap.data();profileCache.set(user.uid,myProfile);
    $("#my-name").textContent=myProfile.displayName||"PrimeTalk member";
    $("#my-handle").textContent="@"+myProfile.handle;
    $("#my-avatar").textContent=initials(myProfile.displayName);
    if(myProfile.photoURL){$("#my-avatar").style.backgroundImage="url("+JSON.stringify(myProfile.photoURL)+")";$("#my-avatar").style.backgroundSize="cover";$("#my-avatar").textContent="";}
    const presenceRef=doc(db,"presence",user.uid);
    const refreshPresence=()=>setDoc(presenceRef,{uid:user.uid,state:"online",lastSeen:serverTimestamp()},{merge:true}).catch(err=>console.warn("PrimeTalk presence sync:",err));
    await refreshPresence();
    if(presenceHeartbeatTimer)clearInterval(presenceHeartbeatTimer);
    presenceHeartbeatTimer=setInterval(refreshPresence,45000);
    window.addEventListener("online",refreshPresence);
    document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible")refreshPresence();});
    window.addEventListener("beforeunload",()=>{setDoc(presenceRef,{uid:user.uid,state:"offline",lastSeen:serverTimestamp()},{merge:true}).catch(()=>{});});
    initCallFeatures(rtdb,user);
    await withStartupTimeout(handleGroupInviteLink(),7000,"Group invite check");
  }catch(err){console.error("PrimeTalk profile setup issue:",err);toast("Some profile data could not load. Check your connection and refresh.");}
},error=>{startupAuthResolved=true;clearTimeout(startupFailsafe);console.error("PrimeTalk auth observer failed:",error);const note=$("#app-loader .loader-status");if(note)note.textContent="Sign-in service unavailable. Check your connection.";document.body.classList.add("app-ready");showEmpty("PrimeTalk could not verify your sign-in session. Please return to sign in and try again.");});

function toast(message) {
  toastEl.textContent = message; toastEl.classList.add("show");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => toastEl.classList.remove("show"), 2800);
}
document.addEventListener("primetalk-toast", event => toast(event.detail || "You have a missed call."));
function safeText(value="") { return String(value).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
function initials(name="P") { return name.trim().slice(0,1).toUpperCase() || "P"; }
function compressImage(file,maxBytes=280000){return new Promise((resolve,reject)=>{if(!file.type.startsWith("image/"))return reject(new Error("Please choose an image file."));const reader=new FileReader();reader.onerror=()=>reject(new Error("Could not read image."));reader.onload=()=>{const img=new Image();img.onerror=()=>reject(new Error("Invalid image."));img.onload=()=>{const canvas=document.createElement("canvas");const scale=Math.min(1,900/Math.max(img.width,img.height));canvas.width=Math.round(img.width*scale);canvas.height=Math.round(img.height*scale);canvas.getContext("2d").drawImage(img,0,0,canvas.width,canvas.height);let quality=.82;const encode=()=>{const data=canvas.toDataURL("image/jpeg",quality);if(data.length>maxBytes*1.37&&quality>.35){quality-=.1;return encode();}if(data.length>maxBytes*1.37)return reject(new Error("Image too large. Choose a smaller photo."));resolve(data);};encode();};img.src=reader.result;};reader.readAsDataURL(file);});}
function showEmpty(text) { list.innerHTML = '<div class="empty-state">'+safeText(text)+'</div>'; }
function setReplyDraft(id,senderName,text) {
  window.replyDraft={id,senderName,text};
  const form=$("#message-form");
  if(form){
    form.querySelector(".reply-preview")?.remove();
    const preview=document.createElement("div");preview.className="reply-preview";
    const accent=document.createElement("span");accent.className="reply-preview-accent";
    const copy=document.createElement("div");copy.className="reply-preview-copy";
    const label=document.createElement("strong");label.textContent="Replying to "+senderName;
    const excerpt=document.createElement("small");excerpt.textContent=text||"Attachment";
    copy.append(label,excerpt);
    const close=document.createElement("button");close.type="button";close.className="reply-preview-close";close.setAttribute("aria-label","Cancel reply");close.textContent="×";
    close.addEventListener("click",()=>{window.replyDraft=null;preview.remove();});
    preview.append(accent,copy,close);form.parentNode.insertBefore(preview,form);
  }
  const field=$("#message-input");if(field){field.placeholder="Write a reply…";field.focus();}
}

let appHistoryReady = false;
function closeActiveChat() {
  if (!activeChatId) return;
  activeChatId = null;
  document.querySelector(".app-shell")?.classList.remove("chat-open");
}
function initAppBackNavigation() {
  if (appHistoryReady) return;
  appHistoryReady = true;
  history.replaceState({ primetalkApp: true, view: "chats" }, "", location.href);
  history.pushState({ primetalkApp: true, view: "chats", guard: true }, "", location.href);
  window.addEventListener("popstate", event => {
    const state = event.state || {};
    if (state.guard || !state.view) {
      closeActiveChat();
      showView("chats", true);
      history.pushState({ primetalkApp: true, view: "chats", guard: true }, "", location.href);
      return;
    }
    if (state.chatId) {
      const chat = chatCache.find(item => item.id === state.chatId);
      if (chat) openChat(chat.id, chat, true);
      else { closeActiveChat(); showView(state.view || "chats", true); }
      return;
    }
    closeActiveChat();
    showView(state.view, true);
  });
}
function stopActiveListeners() { if (stopList) stopList(); stopList = null; }
function showView(view, fromPop = false) {
  if (!fromPop && appHistoryReady && view !== activeView) {
    history.pushState({ primetalkApp: true, view }, "", location.href);
  }
  activeView = view;
  document.querySelector(".app-shell")?.classList.remove("chat-open");
  document.querySelector(".app-shell")?.classList.toggle("status-open",view==="statuses");
  document.querySelectorAll(".nav-item,.mobile-nav-item").forEach(b => b.classList.toggle("active", b.dataset.view === view));
  const titles = {chats:"Messages",friends:"Friends",requests:"Friend requests",groups:"Your groups",statuses:"Updates"};
  const headings = {chats:"RECENT CONVERSATIONS",friends:"YOUR FRIENDS",requests:"PENDING REQUESTS",groups:"GROUP CONVERSATIONS",statuses:"STATUS UPDATES"};
  $("#view-title").textContent = titles[view]; $("#list-heading").textContent = headings[view];
  $("#new-group-btn").classList.toggle("hidden", view !== "groups" && view !== "chats");
  if (view === "chats" || view === "groups") watchChats(view);
  if (view === "friends") watchFriends();
  if (view === "requests") watchRequests();
  if (view === "statuses") watchStatuses();
}


async function statusFileToDataURL(file){
  if(file.type.startsWith("image/")){
    const source=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(reader.error);reader.readAsDataURL(file);});
    const image=await new Promise((resolve,reject)=>{const img=new Image();img.onload=()=>resolve(img);img.onerror=reject;img.src=source;});
    const scale=Math.min(1,1280/Math.max(image.width,image.height));
    const canvas=document.createElement("canvas");canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));
    canvas.getContext("2d").drawImage(image,0,0,canvas.width,canvas.height);
    let quality=.78,data=canvas.toDataURL("image/jpeg",quality);
    while(data.length>650000&&quality>.42){quality-=.08;data=canvas.toDataURL("image/jpeg",quality);}
    if(data.length>700000)throw new Error("Image is still too large after compression. Choose a smaller photo.");
    return {dataURL:data,type:"image"};
  }
  if(file.type.startsWith("video/")){
    if(file.size>480000)throw new Error("Without Firebase Storage, videos must be under 480 KB. Please choose a very short, compressed clip.");
    const data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(reader.error);reader.readAsDataURL(file);});
    if(data.length>700000)throw new Error("Video is too large for a Firestore status.");
    return {dataURL:data,type:"video"};
  }
  throw new Error("Choose an image or video file.");
}

let activeStatus = null;
let statusReplyUnsub = null;
function statusTime(value){
  const date=value?.toDate?value.toDate():value instanceof Date?value:new Date();
  const age=Date.now()-date.getTime();
  if(age<60000)return "Just now";
  if(age<3600000)return Math.floor(age/60000)+"m ago";
  if(age<86400000)return Math.floor(age/3600000)+"h ago";
  return "Yesterday";
}
async function watchStatuses(){
  stopActiveListeners();
  list.innerHTML='<div class="status-page"><div class="status-own-row"><div class="status-own-avatar">'+(myProfile?.photoURL?'<img src="'+safeText(myProfile.photoURL)+'" alt="">':safeText(initials(myProfile?.displayName)))+'</div><div class="status-own-copy"><strong>My status</strong><small>Share a photo, video or thought</small></div><button class="status-add-btn" id="add-status-btn" type="button">＋</button></div><button class="new-btn wide status-create-cta" id="status-create-cta" type="button">＋ Add a status</button><div class="status-section-title">RECENT UPDATES</div><div id="status-list" class="status-list"><div class="empty-state">Loading updates…</div></div></div>';
  $("#add-status-btn").addEventListener("click",openStatusComposer);
  $("#status-create-cta").addEventListener("click",openStatusComposer);
  try{
    const friendsSnap=await getDocs(collection(db,"users",currentUser.uid,"friends"));
    const friendIds=friendsSnap.docs.map(d=>d.id).filter(Boolean);
    const owners=[currentUser.uid,...friendIds];
    const batches=await Promise.all(owners.map(async uid=>{
      try{
        const ref=collection(db,"users",uid,"statuses");
        const q=uid===currentUser.uid?query(ref,orderBy("createdAt","desc"),limit(30)):query(ref,where("audience","==","contacts"),limit(30));
        const snap=await getDocs(q);
        return snap.docs.map(d=>({id:d.id,ownerUid:uid,...d.data()}));
      }catch(err){console.warn("Could not load statuses for",uid,err);return [];}
    }));
    const ownExpired=batches[0].filter(s=>s.expiresAt?.toMillis?.()<=Date.now());
    await Promise.all(ownExpired.map(s=>deleteDoc(doc(db,"users",currentUser.uid,"statuses",s.id)).catch(()=>{})));
    const statuses=batches.flat().filter(s=>(s.expiresAt?.toMillis?.()||0)>Date.now() || !s.expiresAt)
      .sort((a,b)=>(b.createdAt?.toMillis?.()||0)-(a.createdAt?.toMillis?.()||0));
    const root=$("#status-list");if(!root)return;root.innerHTML="";
    if(!statuses.length){root.innerHTML='<div class="empty-state">No recent updates yet. Share the first moment with your friends.</div>';return;}
    statuses.forEach(status=>{
      const row=document.createElement("button");row.type="button";row.className="status-row"+(status.ownerUid===currentUser.uid?" own":"");
      const avatar=document.createElement("span");avatar.className="status-ring"+(status.ownerUid===currentUser.uid?" own-ring":"");
      if(status.ownerPhotoURL){const img=document.createElement("img");img.src=status.ownerPhotoURL;img.alt="";avatar.appendChild(img);}else avatar.textContent=initials(status.ownerName||"P");
      const meta=document.createElement("span");meta.className="status-row-meta";
      const name=document.createElement("strong");name.textContent=status.ownerUid===currentUser.uid?"My status":(status.ownerName||"PrimeTalk member");
      const sub=document.createElement("small");sub.textContent=status.text|| (status.mediaType==="video"?"Video status":"Photo status");meta.append(name,sub);
      const time=document.createElement("time");time.textContent=statusTime(status.createdAt);row.append(avatar,meta,time);
      row.addEventListener("click",()=>openStatusViewer(status,statuses));root.appendChild(row);
    });
  }catch(err){const root=$("#status-list");if(root)root.textContent="Could not load updates: "+err.message;}
}
function openStatusComposer(){
  $("#status-text").value="";$("#status-media").value="";$("#status-audience").value="contacts";$("#status-compose-feedback").textContent="";
  $("#status-compose-dialog").showModal();
}
$("#publish-status-btn").addEventListener("click",async()=>{
  const feedback=$("#status-compose-feedback"),text=$("#status-text").value.trim(),file=$("#status-media").files[0],audience=$("#status-audience").value,button=$("#publish-status-btn");
  if(!text&&!file){feedback.textContent="Write something or choose a photo/video.";return;}
  if(file&&!/^(image|video)\//.test(file.type)){feedback.textContent="Choose an image or video file.";return;}
  button.disabled=true;feedback.textContent="Sharing your status…";
  try{
    const statusRef=doc(collection(db,"users",currentUser.uid,"statuses"));
    let mediaURL="",mediaType="";
    if(file){const media=await statusFileToDataURL(file);mediaURL=media.dataURL;mediaType=media.type;}
    await setDoc(statusRef,{ownerUid:currentUser.uid,ownerName:myProfile?.displayName||currentUser.displayName||"PrimeTalk member",ownerPhotoURL:myProfile?.photoURL||"",text,mediaURL,mediaType,audience,createdAt:serverTimestamp(),expiresAt:Timestamp.fromMillis(Date.now()+86400000),reactions:{}});
    $("#status-compose-dialog").close();toast("Status shared for 24 hours.");watchStatuses();
  }catch(err){feedback.textContent=err.message||"Could not share status.";}
  finally{button.disabled=false;}
});
async function openStatusViewer(status,allStatuses){
  activeStatus=status;
  const root=$("#status-viewer-content");root.innerHTML="";
  const head=document.createElement("div");head.className="status-viewer-head";
  const name=document.createElement("strong");name.textContent=status.ownerUid===currentUser.uid?"My status":status.ownerName||"PrimeTalk member";
  const time=document.createElement("small");time.textContent=statusTime(status.createdAt);head.append(name,time);root.appendChild(head);
  if(status.mediaURL){
    const media=status.mediaType==="video"?document.createElement("video"):document.createElement("img");
    media.src=status.mediaURL;media.className="status-viewer-media";if(status.mediaType==="video"){media.controls=true;media.autoplay=true;media.playsInline=true;}else media.alt="Status photo";root.appendChild(media);
  }
  if(status.text){const text=document.createElement("p");text.className="status-viewer-text";text.textContent=status.text;root.appendChild(text);}
  const views=$("#status-viewer-views");views.innerHTML="";
  if(status.ownerUid===currentUser.uid){
    try{
      const viewSnap=await getDocs(collection(db,"users",status.ownerUid,"statuses",status.id,"views"));
      const label=document.createElement("small");label.className="status-view-count";label.textContent="◉ "+viewSnap.size+" views";views.appendChild(label);
      viewSnap.forEach(v=>{const item=document.createElement("small");item.className="status-viewer-name";item.textContent=v.data().viewerName||"Friend";views.appendChild(item);});
    }catch(err){console.warn("Could not load status viewers",err);}
  }else{
    try{await setDoc(doc(db,"users",status.ownerUid,"statuses",status.id,"views",currentUser.uid),{viewerUid:currentUser.uid,viewerName:myProfile?.displayName||"Friend",viewedAt:serverTimestamp()},{merge:true});}catch(err){console.warn("Could not record status view",err);}
  }
  const deleteButton=$("#status-delete-btn");deleteButton.classList.toggle("hidden",status.ownerUid!==currentUser.uid);
  const reactions=$("#status-viewer-reactions");reactions.innerHTML="";
  ["❤️","😂","😮","😢","🔥","👍"].forEach(emoji=>{const b=document.createElement("button");b.type="button";b.textContent=emoji;b.setAttribute("aria-label","React "+emoji);b.addEventListener("click",async()=>{try{await updateDoc(doc(db,"users",status.ownerUid,"statuses",status.id),{["reactions."+currentUser.uid]:emoji});status.reactions={...(status.reactions||{}),[currentUser.uid]:emoji};b.classList.add("selected");toast("Reaction sent.");}catch(err){toast(err.message);}});reactions.appendChild(b);});
  const replyForm=$("#status-reply-form");replyForm.classList.toggle("hidden",status.ownerUid===currentUser.uid);
  const replies=$("#status-viewer-replies");replies.innerHTML="";
  if(statusReplyUnsub){statusReplyUnsub();statusReplyUnsub=null;}
  if(status.ownerUid!==currentUser.uid){
    const replyQuery=query(collection(db,"users",status.ownerUid,"statuses",status.id,"replies"),where("senderUid","==",currentUser.uid),limit(30));
    statusReplyUnsub=onSnapshot(replyQuery,snap=>{replies.innerHTML="";snap.forEach(d=>{const p=document.createElement("p");p.className="status-reply-item";p.textContent=d.data().text;replies.appendChild(p);});});
  }else{
    const replyQuery=query(collection(db,"users",status.ownerUid,"statuses",status.id,"replies"),where("recipientUid","==",currentUser.uid),limit(50));
    statusReplyUnsub=onSnapshot(replyQuery,snap=>{replies.innerHTML="";snap.forEach(d=>{const p=document.createElement("p");p.className="status-reply-item";p.textContent=(d.data().senderName||"Friend")+": "+d.data().text;replies.appendChild(p);});});
  }
  $("#status-reply-input").value="";
  $("#status-viewer-dialog").showModal();
  const isMine=status.ownerUid===currentUser.uid;
  $("#status-viewer-dialog .status-viewer-card").classList.toggle("is-own-status",isMine);
}
$("#status-reply-form").addEventListener("submit",async event=>{
  event.preventDefault();if(!activeStatus||activeStatus.ownerUid===currentUser.uid)return;
  const field=$("#status-reply-input"),text=field.value.trim();if(!text)return;
  try{
    await addDoc(collection(db,"users",activeStatus.ownerUid,"statuses",activeStatus.id,"replies"),{senderUid:currentUser.uid,senderName:myProfile?.displayName||"Friend",recipientUid:activeStatus.ownerUid,text,createdAt:serverTimestamp()});
    field.value="";toast("Private reply sent.");
  }catch(err){toast(err.message);}
});

$("#status-delete-btn").addEventListener("click",async()=>{
  if(!activeStatus||activeStatus.ownerUid!==currentUser.uid)return;
  if(!confirm("Delete this status?"))return;
  const status=activeStatus;
  try{
    await deleteDoc(doc(db,"users",currentUser.uid,"statuses",status.id));
    $("#status-viewer-dialog").close();toast("Status deleted.");watchStatuses();
  }catch(err){toast(err.message||"Could not delete status.");}
});
$("#close-status-viewer").addEventListener("click",()=>{$("#status-viewer-dialog").close();if(statusReplyUnsub){statusReplyUnsub();statusReplyUnsub=null;}activeStatus=null;});
$("#status-viewer-dialog").addEventListener("close",()=>{if(statusReplyUnsub){statusReplyUnsub();statusReplyUnsub=null;}activeStatus=null;});

function renderRows(rows, kind) {
  listPresenceUnsubs.forEach(unsub=>unsub());listPresenceUnsubs=[];
  if (!rows.length) {
    const messages = {chats:"No conversations yet. Add a friend to start chatting.",groups:"No groups yet. Create one and invite your friends.",friends:"Your friend list is empty. Find someone by their handle.",requests:"No pending friend requests."};
    showEmpty(messages[kind]); return;
  }
  list.innerHTML = "";
  rows.forEach(row => {
    const button = document.createElement("button");
    button.className = "person-row" + (row.id === activeChatId ? " selected" : "");
    const title = row.title || row.displayName || "PrimeTalk member";
    const subtitle = row.subtitle || (kind === "requests" ? "Wants to connect with you" : row.lastMessage || row.handle || "");
    const avatar=document.createElement("span");avatar.className="person-avatar";
    if(row.photoURL){avatar.style.backgroundImage="url("+JSON.stringify(row.photoURL)+")";avatar.classList.add("has-photo");}else avatar.textContent=initials(title);
    const presenceUid=kind==="friends"?row.uid:(kind==="chats"?row.members?.find(uid=>uid!==currentUser.uid):null);
    if(presenceUid){const dot=document.createElement("span");dot.className="presence-dot";dot.setAttribute("aria-label","Offline");avatar.appendChild(dot);const unsub=onSnapshot(doc(db,"presence",presenceUid),snap=>{const p=snap.data(),lastSeen=p?.lastSeen?.toDate?p.lastSeen.toDate():null,online=p?.state==="online"&&!!lastSeen&&Date.now()-lastSeen.getTime()<120000;dot.classList.toggle("is-online",online);dot.setAttribute("aria-label",online?"Online":"Offline");dot.title=online?"Online":"Offline";});listPresenceUnsubs.push(unsub);}
    const meta=document.createElement("span");meta.className="person-meta";const strong=document.createElement("strong");strong.textContent=title;const small=document.createElement("small");small.textContent=subtitle;meta.append(strong,small);button.append(avatar,meta);
    if ((kind === "chats" || kind === "groups") && row.unread) {
      const badge = document.createElement("span"); badge.className="unread-badge"; badge.textContent="New"; button.appendChild(badge);
    }
    if (kind === "requests") {
      const accept = document.createElement("span"); accept.className="row-action"; accept.textContent="Accept"; button.appendChild(accept);
    }
    button.addEventListener("click", () => {
      if (kind === "requests") acceptRequest(row.id, row.uid);
      else if (kind === "friends") openDirectChat(row.uid, row.displayName, row.photoURL || "");
      else openChat(row.id, row);
    });
    list.appendChild(button);
  });
}
function watchChats(view) {
  stopActiveListeners(); showEmpty("Loading…");
  const q = query(collection(db,"chats"), where("members","array-contains",currentUser.uid), limit(60));
  stopList = onSnapshot(q, async snap => {
    chatCache = snap.docs.map(d => ({id:d.id,...d.data()})).sort((a,b)=>(b.updatedAt?.toMillis?.()||0)-(a.updatedAt?.toMillis?.()||0));
    const rows = await Promise.all(chatCache.filter(c => view === "groups" ? c.isGroup : !c.isGroup).map(async c => {
      const otherUid = c.isGroup ? null : c.members?.find(uid => uid !== currentUser.uid);
      let otherProfile = otherUid ? profileCache.get(otherUid) : null;
      if (otherUid && !otherProfile) {
        const profileSnap = await getDoc(doc(db,"publicProfiles",otherUid));
        otherProfile = profileSnap.exists() ? profileSnap.data() : {};
        profileCache.set(otherUid,otherProfile);
      }
      return {
        ...c, title: c.isGroup ? c.name : (otherProfile?.displayName || c.memberNames?.[otherUid] || "Private conversation"),
        photoURL: c.isGroup ? "" : (otherProfile?.photoURL || ""),
        subtitle: c.lastMessage || (c.isGroup ? "Group conversation" : "Start a conversation"),
        unread: !!(c.lastSenderUid && c.lastSenderUid !== currentUser.uid &&
          (c.updatedAt?.toMillis?.() || 0) > (c.lastRead?.[currentUser.uid]?.toMillis?.() || 0))
      };
    }));
    renderRows(rows, view);
    const unreadTotal = chatCache.filter(c => c.lastSenderUid && c.lastSenderUid !== currentUser.uid &&
      (c.updatedAt?.toMillis?.() || 0) > (c.lastRead?.[currentUser.uid]?.toMillis?.() || 0)).length;
    $("#chat-count").textContent = unreadTotal;
  }, err => { showEmpty("Could not load chats: "+err.message); });
}
function watchFriends() {
  stopActiveListeners(); showEmpty("Loading friends…");
  stopList = onSnapshot(collection(db,"users",currentUser.uid,"friends"), async snap => {
    const rows = await Promise.all(snap.docs.map(async d => {
      const p = await getDoc(doc(db,"publicProfiles",d.id));
      if(p.exists()){profileCache.set(d.id,p.data());return {id:d.id,uid:d.id,...p.data()};} return null;
    }));
    renderRows(rows.filter(Boolean), "friends");
  }, err => showEmpty("Could not load friends: "+err.message));
}
function watchRequests() {
  stopActiveListeners(); showEmpty("Checking requests…");
  const q = query(collection(db,"friendRequests"), where("toUid","==",currentUser.uid), where("status","==","pending"));
  stopList = onSnapshot(q, async snap => {
    $("#request-count").textContent = snap.size;
    const rows = await Promise.all(snap.docs.map(async d => {
      const data=d.data(), p=await getDoc(doc(db,"publicProfiles",data.fromUid));
      return {id:d.id,uid:data.fromUid,createdAt:data.createdAt,displayName:p.exists()?p.data().displayName:"PrimeTalk member",subtitle:p.exists()?"@"+p.data().handle:"Wants to connect"};
    }));
    rows.sort((a,b)=>(b.createdAt?.toMillis?.()||0)-(a.createdAt?.toMillis?.()||0));
    renderRows(rows,"requests");
  }, err => showEmpty("Could not load requests: "+err.message));
}
async function openDirectChat(otherUid, otherName, otherPhoto) {
  if (otherUid === currentUser.uid) return;
  if((await getDoc(doc(db,"users",currentUser.uid,"blocked",otherUid))).exists()) { toast("You blocked this user. Unblock them first."); return; }
  if((await getDoc(doc(db,"users",otherUid,"blocked",currentUser.uid))).exists()) { toast("This user is unavailable."); return; }
  const members = [currentUser.uid,otherUid].sort();
  const chatId = members.join("_");
  const ref = doc(db,"chats",chatId);
  const snap = await getDoc(ref);
  if (!snap.exists()) {
    const other = await getDoc(doc(db,"publicProfiles",otherUid));
    const memberNames = {[currentUser.uid]:myProfile.displayName,[otherUid]:other.exists()?other.data().displayName:otherName};
    await setDoc(ref,{members,isGroup:false,memberNames,createdBy:currentUser.uid,createdAt:serverTimestamp(),updatedAt:serverTimestamp(),lastMessage:""});
  }
  await openChat(chatId,{id:chatId,isGroup:false,members,memberNames:{[otherUid]:otherName}});
}
async function openChat(chatId, data, fromPop = false) {
  if (!fromPop && activeChatId !== chatId) history.pushState({ primetalkApp: true, view: activeView, chatId }, "", location.href);
  activeChatId=chatId;
  document.querySelector(".app-shell")?.classList.add("chat-open");
  updateDoc(doc(db,"chats",chatId),{["lastRead."+currentUser.uid]:serverTimestamp()}).catch(err=>console.warn("Read receipt update failed:",err));
  const isGroup=!!data.isGroup;
  let chatPartnerProfile=null;
  let title=data.name || (data.memberNames?.[data.members?.find(uid=>uid!==currentUser.uid)]) || "Private chat";
  let subtitle=isGroup?"Group conversation":"Private conversation";
  if (!isGroup) {
    const otherUid=data.members?.find(uid=>uid!==currentUser.uid);
    if(otherUid){const p=await getDoc(doc(db,"publicProfiles",otherUid));if(p.exists()){chatPartnerProfile=p.data();profileCache.set(otherUid,chatPartnerProfile);title=p.data().displayName;subtitle="@"+p.data().handle;}}
  }
  if(stopMessages) stopMessages();
  const otherUid = !isGroup ? data.members?.find(uid => uid !== currentUser.uid) : null;
  if(stopChatMeta) stopChatMeta(); if(stopPresence) stopPresence();
  setActiveCallChat({chatId, otherUid, isGroup, name:title, myName:myProfile?.displayName, myPhotoURL:myProfile?.photoURL || ""});
  chatPanel.innerHTML='<div class="chat-head"><button type="button" class="chat-back" id="chat-back-btn" aria-label="Back to conversations">‹</button><button type="button" class="chat-profile-open" id="chat-profile-open"><span class="person-avatar">'+safeText(initials(title))+'</span><span class="chat-head-meta"><strong>'+safeText(title)+'</strong><small id="chat-presence">'+safeText(subtitle)+'</small></span></button><input id="chat-search-input" class="chat-search-input hidden" type="search" placeholder="Find in chat…" aria-label="Search messages"><button type="button" id="chat-search-toggle" class="call-btn" title="Search in conversation" aria-label="Search in conversation">⌕</button><button type="button" id="call-history-toggle" class="call-btn" title="Call history" aria-label="Call history">◷</button><button type="button" id="shared-media-toggle" class="call-btn" title="Shared media" aria-label="Shared media">▧</button><div class="call-buttons">'+(!isGroup?'<button class="call-btn" data-call-kind="audio" title="Voice call" aria-label="Voice call">☎</button><button class="call-btn" data-call-kind="video" title="Video call" aria-label="Video call">▣</button>':'')+'</div></div><div class="messages" id="messages"></div><div id="typing-indicator" class="typing-indicator"></div><form class="message-form" id="message-form"><button type="button" id="create-poll-btn" class="record-btn" title="Create a poll">▤</button><input id="message-input" maxlength="4000" placeholder="Write a message…" autocomplete="off" required><button type="button" id="attach-btn" class="record-btn" title="Attach image">＋</button><input id="image-file" type="file" accept="image/*" hidden><button type="button" id="record-btn" class="record-btn" title="Record voice message">🎙</button><button type="submit">Send ➤</button></form>';
  $("#chat-back-btn")?.addEventListener("click",()=>{ if (activeChatId) history.back(); else closeActiveChat(); });
  if(isGroup) $("#chat-profile-open")?.addEventListener("click",()=>openGroupInfo(chatId,data)); else if(otherUid) $("#chat-profile-open")?.addEventListener("click",()=>showProfile(otherUid));
  const headerAvatar=$("#chat-profile-open .person-avatar");
  const headerPhoto=isGroup?data.groupPhoto:chatPartnerProfile?.photoURL;
  if(headerPhoto){headerAvatar.style.backgroundImage="url("+JSON.stringify(headerPhoto)+")";headerAvatar.classList.add("has-photo");headerAvatar.textContent="";}
  $("#call-history-toggle").addEventListener("click",async()=>{
    let panel=$("#call-history-panel");
    if(panel){panel.remove();return;}
    panel=document.createElement("div");panel.id="call-history-panel";panel.className="call-history-panel";panel.textContent="Loading call history…";chatPanel.appendChild(panel);
    try{
      const history=await getDocs(query(collection(db,"chats",chatId,"calls"),orderBy("createdAt","desc"),limit(20)));
      panel.innerHTML='<strong>Recent calls</strong>';
      if(history.empty){const empty=document.createElement("p");empty.textContent="No calls in this conversation yet.";panel.appendChild(empty);}
      history.docs.forEach(item=>{
        const call=item.data(),row=document.createElement("div");row.className="call-history-row";
        const label=call.kind==="video"?"Video call":"Voice call";
        const state=call.endReason==="offline"?"User offline":call.endReason==="declined"?"Declined":call.status==="ringing"?"Unanswered":call.durationSeconds>0?"Completed":call.status==="missed"?"Missed":(call.calleeUid===currentUser.uid?"Missed":"No answer");
        const when=call.createdAt?.toDate?call.createdAt.toDate().toLocaleString():"Recent";
        row.textContent=(call.callerUid===currentUser.uid?"Outgoing · ":"Incoming · ")+label+" · "+state+" · "+when+(call.durationSeconds?" · "+Math.floor(call.durationSeconds/60)+"m "+(call.durationSeconds%60)+"s":"");
        panel.appendChild(row);
      });
      const close=document.createElement("button");close.type="button";close.textContent="Close";close.addEventListener("click",()=>panel.remove());panel.appendChild(close);
    }catch(err){panel.textContent="Could not load call history: "+err.message;}
  });
  const messagesEl=$("#messages");
  $("#shared-media-toggle").addEventListener("click",async()=>{
    let panel=$("#shared-media-panel");if(panel){panel.remove();return;}
    panel=document.createElement("section");panel.id="shared-media-panel";panel.className="shared-media-panel";panel.textContent="Loading shared images…";chatPanel.insertBefore(panel,messagesEl);
    try{const [images,audios]=await Promise.all([getDocs(query(collection(db,"chats",chatId,"messages"),where("type","==","image"),orderBy("createdAt","desc"),limit(36))),getDocs(query(collection(db,"chats",chatId,"messages"),where("type","==","audio"),orderBy("createdAt","desc"),limit(24)))]);panel.innerHTML="<strong>Shared media</strong><div class='shared-media-grid'></div><div class='shared-audio-list'></div>";const grid=panel.querySelector(".shared-media-grid"),audioList=panel.querySelector(".shared-audio-list");images.forEach(item=>{const data=item.data();if(!data.imageDataUrl)return;const img=document.createElement("img");img.src=data.imageDataUrl;img.alt="Shared image";img.loading="lazy";img.onclick=()=>window.open(data.imageDataUrl,"_blank","noopener");grid.appendChild(img);});audios.forEach(item=>{const data=item.data();if(!data.audioDataUrl)return;const player=document.createElement("audio");player.controls=true;player.preload="none";player.src=data.audioDataUrl;audioList.appendChild(player);});if(!grid.children.length&&!audioList.children.length)panel.insertAdjacentText("beforeend","No shared media yet.");}catch(e){panel.textContent="Could not load shared media: "+e.message;}
  });

  const chatSearch=$("#chat-search-input");
  $("#chat-search-toggle").addEventListener("click",()=>{
    chatSearch.classList.toggle("hidden");
    if(!chatSearch.classList.contains("hidden")){chatSearch.focus();chatSearch.select();}
    else {chatSearch.value="";messagesEl.querySelectorAll(".message").forEach(node=>node.classList.remove("search-hidden"));}
  });
  chatSearch.addEventListener("input",()=>{
    const term=chatSearch.value.trim().toLocaleLowerCase();
    messagesEl.querySelectorAll(".message").forEach(node=>node.classList.toggle("search-hidden",!!term&&!node.dataset.searchText.includes(term)));
  });
  chatSearch.addEventListener("keydown",event=>{
    if(event.key==="Escape"){chatSearch.value="";chatSearch.dispatchEvent(new Event("input"));chatSearch.classList.add("hidden");}
  });
  if(otherUid) stopPresence=onSnapshot(doc(db,"presence",otherUid),async snap=>{const p=snap.data(),el=$("#chat-presence");if(!el)return;const profile=await getDoc(doc(db,"publicProfiles",otherUid));const visible=profile.exists()?profile.data().showLastSeen!==false:true;const lastSeen=p?.lastSeen?.toDate?p.lastSeen.toDate():null;const fresh=!!lastSeen&&(Date.now()-lastSeen.getTime()<120000);const online=p?.state==="online"&&fresh;el.innerHTML=online?'<span class="presence-status-dot is-online" aria-hidden="true"></span><span>Online</span>':visible&&lastSeen?"Last seen "+lastSeen.toLocaleString():"Offline";});
  const q=query(collection(db,"chats",chatId,"messages"),orderBy("createdAt","asc"),limit(100));
  const messageProfiles=new Map();
  stopMessages=onSnapshot(q,async snap=>{
    messagesEl.innerHTML="";
    const senderIds=[...new Set(snap.docs.map(d=>d.data().senderId).filter(Boolean))];
    await Promise.all(senderIds.map(async uid=>{if(!messageProfiles.has(uid)){let p=uid===currentUser.uid?myProfile:profileCache.get(uid);if(!p){const ps=await getDoc(doc(db,"publicProfiles",uid));p=ps.exists()?ps.data():{};}messageProfiles.set(uid,p||{});}}));
    snap.docs.forEach(d=>{
      const m=d.data(),el=document.createElement("div");el.className="message"+(m.senderId===currentUser.uid?" mine":"");el.dataset.messageId=d.id;
      const sender=messageProfiles.get(m.senderId)||{},avatar=document.createElement("span");avatar.className="message-avatar";
      if(sender.photoURL){avatar.style.backgroundImage="url("+JSON.stringify(sender.photoURL)+")";avatar.classList.add("has-photo");}else avatar.textContent=initials(sender.displayName||"P");
      avatar.title="View profile";avatar.setAttribute("role","button");avatar.tabIndex=0;avatar.addEventListener("click",()=>showProfile(m.senderId));
      const body=document.createElement("div");body.className="message-body";el.dataset.searchText=[m.text||"",m.replyTo?.text||"",m.type||""].join(" ").toLocaleLowerCase();
      if(m.forwarded){const tag=document.createElement("div");tag.className="forwarded-label";tag.textContent="↪ Forwarded";body.appendChild(tag);}
      if(m.replyTo){const quote=document.createElement("div");quote.className="reply-quote";quote.textContent="↪ "+(m.replyTo.senderName||"Message")+": "+(m.replyTo.text||"Attachment");body.appendChild(quote);}
      if(m.type==="audio"&&m.audioDataUrl){const player=document.createElement("audio");player.controls=true;player.preload="none";player.src=m.audioDataUrl;body.appendChild(player);}
      else if(m.type==="image"&&m.imageDataUrl){const image=document.createElement("img");image.src=m.imageDataUrl;image.alt="Shared image";image.loading="lazy";image.className="shared-image";body.appendChild(image);}
       else if(m.type==="poll"&&m.poll){const poll=document.createElement("section");poll.className="chat-poll";const question=document.createElement("strong");question.textContent=m.poll.question;poll.appendChild(question);const votes=m.poll.votes||{};m.poll.options.forEach((option,index)=>{const count=Object.values(votes).filter(v=>v===String(index)).length;const b=document.createElement("button");b.type="button";b.className="chat-poll-option"+(votes[currentUser.uid]===String(index)?" selected":"");b.textContent=option+" · "+count;b.addEventListener("click",async()=>{try{await updateDoc(doc(db,"chats",chatId,"messages",d.id),{[`poll.votes.${currentUser.uid}`]:String(index)});}catch(err){toast("Vote failed: "+err.message);}});poll.appendChild(b);});const total=document.createElement("small");total.textContent=Object.keys(votes).length+" vote(s)";poll.appendChild(total);body.appendChild(poll);}
      else {const text=document.createElement("div");text.textContent=m.text||"";body.appendChild(text);if(m.edited){const edited=document.createElement("small");edited.className="edited-label";edited.textContent=" · edited";body.appendChild(edited);}}
      const time=document.createElement("small");time.textContent=m.createdAt?.toDate?m.createdAt.toDate().toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"}):"sending";body.appendChild(time);
      const actions=document.createElement("div");actions.className="message-actions";
      const reply=document.createElement("button");reply.type="button";reply.textContent="↩ Reply";reply.setAttribute("aria-label","Reply to message");reply.addEventListener("click",()=>{setReplyDraft(d.id,sender.displayName||"Member",m.text||"Attachment");});
      const react=document.createElement("button");react.type="button";react.textContent="☺";react.setAttribute("aria-label","Add a reaction");react.title="Add a reaction";react.addEventListener("click",()=>{actions.querySelector(".reaction-picker")?.remove();const picker=document.createElement("span");picker.className="reaction-picker";REACTIONS.forEach(emoji=>{const rb=document.createElement("button");rb.type="button";rb.textContent=emoji;rb.addEventListener("click",async()=>{try{await updateDoc(doc(db,"chats",chatId,"messages",d.id),{["reactions."+currentUser.uid]:emoji});picker.remove();}catch(err){toast("Reaction failed: "+err.message);}});picker.appendChild(rb);});actions.appendChild(picker);});
      const copy=document.createElement("button");copy.type="button";copy.textContent="⧉";copy.setAttribute("aria-label","Copy message");copy.title="Copy message";
      copy.addEventListener("click",async()=>{
        const value=m.text||m.replyTo?.text||"";
        if(!value){toast("This message has no text to copy.");return;}
        try{await navigator.clipboard.writeText(value);toast("Message copied.");}
        catch{toast("Clipboard access is unavailable in this browser.");}
      });
      const more=document.createElement("button");more.type="button";more.textContent="···";more.setAttribute("aria-label","More message options");more.title="More options";more.addEventListener("click",()=>showMessageMenu(d.id,m,sender,chatId));
      actions.append(reply,react,copy,more);body.appendChild(actions);
      let pressTimer=null,startX=0,startY=0,held=false,swiping=false,lastTapAt=0,lastTapX=0,lastTapY=0;
      const resetSwipe=()=>{el.style.transform="";el.classList.remove("swiping","swipe-reply-ready");};
      const beginReply=()=>setReplyDraft(d.id,sender.displayName||"Member",m.text||"Attachment");
      const reactWithHeart=async()=>{
        try{
          await updateDoc(doc(db,"chats",chatId,"messages",d.id),{["reactions."+currentUser.uid]:"❤️"});
          el.classList.remove("heart-pop");void el.offsetWidth;el.classList.add("heart-pop");
          setTimeout(()=>el.classList.remove("heart-pop"),520);
        }catch(err){toast("Reaction failed: "+err.message);}
      };
      el.addEventListener("dblclick",reactWithHeart);
      el.addEventListener("touchstart",e=>{
        if(e.touches.length!==1)return;
        startX=e.touches[0].clientX;startY=e.touches[0].clientY;held=false;swiping=false;
        pressTimer=setTimeout(()=>{held=true;lastTapAt=0;resetSwipe();showMessageMenu(d.id,m,sender,chatId);},520);
      },{passive:true});
      el.addEventListener("touchmove",e=>{
        if(e.touches.length!==1)return;
        const dx=e.touches[0].clientX-startX,dy=e.touches[0].clientY-startY;
        if(Math.abs(dx)>Math.abs(dy)*1.15&&Math.abs(dx)>10){
          clearTimeout(pressTimer);swiping=true;
          const offset=Math.max(-76,Math.min(76,dx*.48));
          el.style.transform="translateX("+offset+"px)";
          el.classList.add("swiping");
          el.classList.toggle("swipe-reply-ready",Math.abs(dx)>54);
        }else if(Math.abs(dy)>12){clearTimeout(pressTimer);}
      },{passive:true});
      el.addEventListener("touchend",e=>{
        clearTimeout(pressTimer);
        if(held){resetSwipe();return;}
        const dx=e.changedTouches[0].clientX-startX;
        const endX=e.changedTouches[0].clientX,endY=e.changedTouches[0].clientY;
        if(swiping&&Math.abs(dx)>54){beginReply();lastTapAt=0;}
        else if(!swiping){
          const now=Date.now(),tapDistance=Math.hypot(endX-lastTapX,endY-lastTapY);
          if(lastTapAt&&now-lastTapAt<300&&tapDistance<34){lastTapAt=0;reactWithHeart();}
          else{lastTapAt=now;lastTapX=endX;lastTapY=endY;}
        }
        resetSwipe();swiping=false;
      },{passive:true});
      el.addEventListener("touchcancel",()=>{clearTimeout(pressTimer);resetSwipe();swiping=false;});
      el.addEventListener("contextmenu",e=>{e.preventDefault();showMessageMenu(d.id,m,sender,chatId);});
      if(m.reactions){const grouped={};Object.entries(m.reactions).forEach(([uid,emoji])=>{if(emoji)grouped[emoji]=(grouped[emoji]||0)+1;});const line=document.createElement("div");line.className="message-reactions";Object.entries(grouped).forEach(([emoji,count])=>{const chip=document.createElement("span");chip.className="reaction-chip"+(m.reactions[currentUser.uid]===emoji?" mine-reaction":"");chip.textContent=emoji+(count>1?" "+count:"");line.appendChild(chip);});body.appendChild(line);}
      el.append(avatar,body);messagesEl.appendChild(el);
    });
    messagesEl.scrollTop=messagesEl.scrollHeight;
  },err=>toast("Message listener: "+err.message));
  $("#create-poll-btn").addEventListener("click",async()=>{if(!isGroup){toast("Polls are available in group chats.");return;}const question=prompt("Poll question (max 180 characters):");if(!question?.trim())return;const raw=prompt("Enter 2–6 options separated by commas:");if(!raw)return;const options=raw.split(",").map(x=>x.trim()).filter(Boolean);if(options.length<2||options.length>6||options.some(x=>x.length>80)){toast("Add 2–6 options, each up to 80 characters.");return;}try{await addDoc(collection(db,"chats",chatId,"messages"),{senderId:currentUser.uid,type:"poll",poll:{question:question.trim().slice(0,180),options,votes:{}},createdAt:serverTimestamp()});await updateDoc(doc(db,"chats",chatId),{lastMessage:"▤ Poll: "+question.trim().slice(0,90),lastSenderUid:currentUser.uid,updatedAt:serverTimestamp()});toast("Poll created.");}catch(err){toast("Could not create poll: "+err.message);}});
  const input=$("#message-input");
  input.addEventListener("input",()=>{updateDoc(doc(db,"chats",chatId),{["typing."+currentUser.uid]:true}).catch(()=>{});clearTimeout(typingTimer);typingTimer=setTimeout(()=>updateDoc(doc(db,"chats",chatId),{["typing."+currentUser.uid]:false}).catch(()=>{}),1400);});
  $("#attach-btn").addEventListener("click",()=>$("#image-file").click());
  $("#image-file").addEventListener("change",async e=>{const file=e.target.files[0];if(!file)return;try{const imageDataUrl=await compressImage(file);await addDoc(collection(db,"chats",chatId,"messages"),{senderId:currentUser.uid,type:"image",imageDataUrl,createdAt:serverTimestamp()});await updateDoc(doc(db,"chats",chatId),{lastMessage:"📷 Image",lastSenderUid:currentUser.uid,updatedAt:serverTimestamp()});toast("Image sent!");}catch(err){toast(err.message);}finally{e.target.value="";}});
  const recordBtn=$("#record-btn");
  recordBtn.addEventListener("click",async()=>{
    if(recorder?.state==="recording"){recorder.stop();recordBtn.textContent="🎙";return;}
    try{
      if(!navigator.mediaDevices?.getUserMedia||!window.MediaRecorder)throw new Error("Voice recording is not supported in this browser.");
      const stream=await navigator.mediaDevices.getUserMedia({audio:true});audioChunks=[];recorder=new MediaRecorder(stream);
      recorder.ondataavailable=e=>{if(e.data.size)audioChunks.push(e.data);};
      recorder.onstop=async()=>{stream.getTracks().forEach(t=>t.stop());try{
        const blob=new Blob(audioChunks,{type:recorder.mimeType||"audio/webm"});if(blob.size>450000)throw new Error("Voice clip is too large. Please record a shorter message.");
        const dataUrl=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=reject;r.readAsDataURL(blob);});
        await addDoc(collection(db,"chats",chatId,"messages"),{senderId:currentUser.uid,type:"audio",audioDataUrl:dataUrl,createdAt:serverTimestamp()});
        await updateDoc(doc(db,"chats",chatId),{lastMessage:"🎙 Voice message",lastSenderUid:currentUser.uid,updatedAt:serverTimestamp()});toast("Voice message sent!");
      }catch(err){toast(err.message);}};
      recorder.start();recordBtn.textContent="■";toast("Recording… tap ■ to send.");
    }catch(err){toast(err.message);}
  });
  stopChatMeta=onSnapshot(doc(db,"chats",chatId),snap=>{const meta=snap.data()||{},typing=meta.typing||{},active=Object.entries(typing).some(([id,on])=>id!==currentUser.uid&&on);let pinned=$("#pinned-message-banner");if(meta.pinnedMessage?.messageId){if(!pinned){pinned=document.createElement("button");pinned.type="button";pinned.id="pinned-message-banner";pinned.className="pinned-message-banner";chatPanel.insertBefore(pinned,messagesEl);}pinned.textContent="⌖ Pinned · "+(meta.pinnedMessage.senderName||"Member")+": "+(meta.pinnedMessage.text||"Message");pinned.onclick=()=>{const target=[...messagesEl.querySelectorAll(".message")].find(node=>node.dataset.messageId===meta.pinnedMessage.messageId);target?.scrollIntoView({behavior:"smooth",block:"center"});target?.classList.add("context-active");setTimeout(()=>target?.classList.remove("context-active"),1300);};}else pinned?.remove();const indicator=$("#typing-indicator");if(indicator)indicator.textContent=active?"Typing…":"";const field=$("#message-input"),send=$("#message-form button[type=submit]");const locked=!!(meta.isGroup&&meta.announcementsOnly&&!(meta.admins||[meta.createdBy]).includes(currentUser.uid));if(field){field.disabled=locked;field.placeholder=locked?"Only group admins can send messages":"Write a message…";}if(send)send.disabled=locked;});
  $("#message-form").addEventListener("submit",async e=>{
    e.preventDefault(); const input=$("#message-input"), text=input.value.trim(); if(!text)return;
    input.value=""; input.focus();
    try{
      const replyTo=window.replyDraft?{messageId:window.replyDraft.id,senderName:window.replyDraft.senderName,text:window.replyDraft.text}:null;
      await addDoc(collection(db,"chats",chatId,"messages"),{senderId:currentUser.uid,text,type:"text",...(replyTo?{replyTo}:{}),createdAt:serverTimestamp()});
      window.replyDraft=null;input.placeholder="Write a message…";$("#message-form").parentNode.querySelector(".reply-preview")?.remove();
      await updateDoc(doc(db,"chats",chatId),{lastMessage:text.slice(0,120),lastSenderUid:currentUser.uid,updatedAt:serverTimestamp(),["typing."+currentUser.uid]:false});
    }catch(err){toast("Message not sent: "+err.message);input.value=text;}
  });
}
async function showMessageMenu(messageId,message,sender,chatId) {
  document.querySelector(".message-context-menu")?.remove();
  document.querySelectorAll(".message.context-active").forEach(node=>node.classList.remove("context-active"));
  const messageNode=[...document.querySelectorAll("#messages .message")].find(node=>node.dataset.messageId===messageId);
  messageNode?.classList.add("context-active");
  const menu=document.createElement("div");menu.className="message-context-menu";menu.setAttribute("aria-label","Message actions");
  const heading=document.createElement("div");heading.className="message-menu-heading";
  const headingText=document.createElement("span");headingText.textContent="Message options";
  const close=document.createElement("button");close.type="button";close.className="message-menu-close";close.setAttribute("aria-label","Close message options");close.textContent="×";
  close.addEventListener("click",()=>menu.remove());heading.append(headingText,close);menu.appendChild(heading);
  const tray=document.createElement("div");tray.className="message-menu-reactions";tray.setAttribute("aria-label","React to message");
  REACTIONS.forEach(emoji=>{
    const b=document.createElement("button");b.type="button";b.textContent=emoji;b.setAttribute("aria-label","React "+emoji);
    b.addEventListener("click",async()=>{try{await updateDoc(doc(db,"chats",chatId,"messages",messageId),{["reactions."+currentUser.uid]:emoji});menu.remove();}catch(err){toast("Reaction failed: "+err.message);}});
    tray.appendChild(b);
  });
  menu.appendChild(tray);
  const actions=[
    ["↩","Reply",()=>setReplyDraft(messageId,sender.displayName||"Member",message.text||"Attachment")],
    ["➦","Forward",async()=>{
      const targets=chatCache.filter(chat=>chat.id!==chatId);
      if(!targets.length){toast("Open or create another conversation first.");return;}
      const menuText=targets.map((chat,index)=>(index+1)+". "+(chat.name||chat.memberNames?.[chat.members?.find(uid=>uid!==currentUser.uid)]||"Conversation")).join("\n");
      const answer=prompt("Forward to which chat? Enter its number:\n"+menuText);
      const index=Number(answer)-1;if(!Number.isInteger(index)||index<0||index>=targets.length)return;
      const target=targets[index],payload={senderId:currentUser.uid,type:message.type||"text",forwarded:true,forwardedFrom:message.senderId,createdAt:serverTimestamp()};
      if(message.text)payload.text=message.text;if(message.imageDataUrl)payload.imageDataUrl=message.imageDataUrl;if(message.audioDataUrl)payload.audioDataUrl=message.audioDataUrl;
      if(!payload.text&&!payload.imageDataUrl&&!payload.audioDataUrl){toast("This message cannot be forwarded.");return;}
      await addDoc(collection(db,"chats",target.id,"messages"),payload);
      await updateDoc(doc(db,"chats",target.id),{lastMessage:"↪ Forwarded message",lastSenderUid:currentUser.uid,updatedAt:serverTimestamp()});toast("Message forwarded.");
    }],
    ["▢","Copy",async()=>{
      const value=message.text||message.replyTo?.text||"";
      if(!value){toast("This message has no text to copy.");return;}
      await navigator.clipboard.writeText(value);toast("Message copied.");
    }]
  ];
  if(message.senderId===currentUser.uid&&message.type==="text")actions.push(["✎","Edit",async()=>{
    const next=prompt("Edit your message:",message.text||"");if(next===null)return;const value=next.trim();
    if(!value){toast("Message cannot be empty.");return;}if(value.length>4000){toast("Message is too long (max 4000 characters).");return;}
    await updateDoc(doc(db,"chats",chatId,"messages",messageId),{text:value,edited:true});toast("Message updated.");
  }]);
  if(message.senderId===currentUser.uid)actions.push(["⌫","Delete for everyone",async()=>{
    if(confirm("Delete this message for everyone?"))await deleteDoc(doc(db,"chats",chatId,"messages",messageId));
  }]);
  const chatMetaSnap=await getDoc(doc(db,"chats",chatId));const chatMeta=chatMetaSnap.data()||{};
  if(chatMeta.isGroup&&(chatMeta.admins||[chatMeta.createdBy]).includes(currentUser.uid)){
    actions.push(["⌖",chatMeta.pinnedMessage?.messageId===messageId?"Unpin message":"Pin message",async()=>{
      const pinnedMessage=chatMeta.pinnedMessage?.messageId===messageId?null:{messageId,text:(message.text||"Attachment").slice(0,180),senderName:sender.displayName||"Member",pinnedBy:currentUser.uid};
      await updateDoc(doc(db,"chats",chatId),{pinnedMessage,updatedAt:serverTimestamp()});toast(pinnedMessage?"Message pinned.":"Message unpinned.");
    }]);
  }
  actions.forEach(([icon,label,run])=>{
    const b=document.createElement("button");b.type="button";b.className="message-menu-action";
    const glyph=document.createElement("span");glyph.className="message-menu-action-icon";glyph.textContent=icon;
    const text=document.createElement("span");text.textContent=label;b.append(glyph,text);
    b.addEventListener("click",async()=>{try{await run();}catch(err){toast(err.message||"Action failed.");}menu.remove();});menu.appendChild(b);
  });
  document.body.appendChild(menu);
  const closeOutside=e=>{if(!menu.contains(e.target)){menu.remove();messageNode?.classList.remove("context-active");document.removeEventListener("pointerdown",closeOutside);}};
  setTimeout(()=>document.addEventListener("pointerdown",closeOutside),0);
}
async function loadBlockedUsers() {
  const root=$("#blocked-users-list");if(!root)return;root.textContent="Loading…";
  try{
    const snap=await getDocs(collection(db,"users",currentUser.uid,"blocked"));root.innerHTML="";
    if(snap.empty){root.textContent="No blocked users.";return;}
    for(const item of snap.docs){const data=item.data(),row=document.createElement("div");row.className="blocked-user-row";
      const label=document.createElement("span");label.textContent="@"+(data.handle||item.id);
      const btn=document.createElement("button");btn.type="button";btn.className="row-action";btn.textContent="Unblock";
      btn.addEventListener("click",async()=>{try{await deleteDoc(doc(db,"users",currentUser.uid,"blocked",item.id));row.remove();if(!root.children.length)root.textContent="No blocked users.";toast("User unblocked.");}catch(err){toast(err.message);}});
      row.append(label,btn);root.appendChild(row);
    }
  }catch(err){root.textContent="Could not load blocked users: "+err.message;}
}
async function showProfile(uid) {
  const feedback=$("#profile-view-feedback"); feedback.textContent="Loading profile…";
  try{
    const snap=await getDoc(doc(db,"publicProfiles",uid));
    if(!snap.exists()) throw new Error("This profile is unavailable.");
    const p=snap.data(); window.profileBeingViewed={uid,...p};
    const root=$("#profile-view-content"); root.innerHTML="";
    const cover=document.createElement("div");cover.className="profile-cover";if(p.coverURL)cover.style.backgroundImage="url("+JSON.stringify(p.coverURL)+")";
    const avatar=document.createElement("div");avatar.className="profile-view-avatar";if(p.photoURL)avatar.style.backgroundImage="url("+JSON.stringify(p.photoURL)+")";else avatar.textContent=initials(p.displayName);
    const name=document.createElement("h2");name.className="profile-view-name";name.textContent=p.displayName||"PrimeTalk member";
    const handle=document.createElement("div");handle.className="profile-view-handle";handle.textContent="@"+(p.handle||"member");
    const status=document.createElement("div");status.className="profile-view-status";status.textContent=p.status||"";
    const bio=document.createElement("p");bio.className="profile-view-bio";bio.textContent=p.bio||"No bio added yet.";
    root.append(cover,avatar,name,handle,status,bio);
    const addButton=$("#profile-view-add");
    addButton.style.display=uid===currentUser.uid?"none":"block";
    addButton.disabled=uid===currentUser.uid;
    addButton.textContent="Add friend";
    if(uid!==currentUser.uid){
      const relation=await getFriendRelation(uid);
      addButton.textContent=relation.label;
      addButton.disabled=relation.disabled;
    }
    $("#profile-view-block").style.display=uid===currentUser.uid?"none":"block";
    feedback.textContent="";
    $("#view-profile-dialog").showModal();
  }catch(err){feedback.textContent=err.message;}
}
async function blockProfile() {
  const p=window.profileBeingViewed;if(!p)return;
  try{
    await setDoc(doc(db,"users",currentUser.uid,"blocked",p.uid),{uid:p.uid,handle:p.handle||"",blockedAt:serverTimestamp()});
    $("#profile-view-feedback").textContent="User blocked. They can no longer start a direct chat or send you a friend request.";
    $("#profile-view-block").textContent="Blocked";
    $("#profile-view-block").disabled=true;
  }catch(err){$("#profile-view-feedback").textContent="Could not block user: "+err.message;}
}
async function getFriendRelation(uid){
  const [friendSnap,outgoingSnap,incomingSnap]=await Promise.all([
    getDoc(doc(db,"users",currentUser.uid,"friends",uid)),
    getDoc(doc(db,"friendRequests",currentUser.uid+"_"+uid)),
    getDoc(doc(db,"friendRequests",uid+"_"+currentUser.uid))
  ]);
  if(friendSnap.exists())return {label:"Already friends",disabled:true};
  if(outgoingSnap.exists()&&outgoingSnap.data().status==="pending")return {label:"Request sent",disabled:true};
  if(incomingSnap.exists()&&incomingSnap.data().status==="pending")return {label:"Check requests",disabled:true};
  return {label:"Add",disabled:false};
}

async function sendRequestToProfile(target) {
  const feedback=$("#friend-feedback"); feedback.classList.remove("error");
  try{
    if(target.uid===currentUser.uid) throw new Error("You cannot add yourself.");
    if((await getDoc(doc(db,"users",currentUser.uid,"blocked",target.uid))).exists()) throw new Error("Unblock this user before sending a request.");
    if((await getDoc(doc(db,"users",currentUser.uid,"friends",target.uid))).exists()) throw new Error("You are already friends.");
    const requestId=currentUser.uid+"_"+target.uid, reverseId=target.uid+"_"+currentUser.uid;
    const reverse=await getDoc(doc(db,"friendRequests",reverseId));
    if(reverse.exists() && reverse.data().status==="pending") throw new Error("This person has already sent you a request. Check Requests.");
    const existing=await getDoc(doc(db,"friendRequests",requestId));
    if(existing.exists() && existing.data().status==="pending") throw new Error("Friend request already sent.");
    await setDoc(doc(db,"friendRequests",requestId),{fromUid:currentUser.uid,toUid:target.uid,status:"pending",createdAt:serverTimestamp()});
    feedback.textContent="Friend request sent to @"+target.handle+"!";
  }catch(err){feedback.textContent=err.message;feedback.classList.add("error");}
}
async function searchPeople() {
  const term=$("#friend-handle").value.trim().replace(/^@/,"").toLowerCase();
  const feedback=$("#friend-feedback"), results=$("#people-results");
  feedback.classList.remove("error"); results.innerHTML="";
  if(term.length<2){feedback.textContent="Type at least 2 characters of a username.";return;}
  feedback.textContent="Searching PrimeTalk…";
  try{
    const q=query(collection(db,"publicProfiles"),orderBy("handle"),startAt(term),endAt(term+"\uf8ff"),limit(15));
    const snap=await getDocs(q), profiles=snap.docs.map(d=>d.data()).filter(p=>p.uid!==currentUser.uid);profiles.forEach(p=>profileCache.set(p.uid,p));
    if(!profiles.length){feedback.textContent="No matching users found. Try another username.";return;}
    feedback.textContent=profiles.length+" user(s) found.";
    for(const p of profiles){
      const row=document.createElement("div"); row.className="people-result";
      const avatar=document.createElement("div"); avatar.className="people-result-avatar";
      if(p.photoURL){avatar.style.backgroundImage="url("+JSON.stringify(p.photoURL)+")";avatar.style.backgroundSize="cover";}
      else avatar.textContent=initials(p.displayName||"P");
      const meta=document.createElement("div"); meta.className="people-result-meta";
      const name=document.createElement("strong"); name.textContent=p.displayName||"PrimeTalk member";
      const handle=document.createElement("small"); handle.textContent="@"+p.handle+(p.bio?" · "+p.bio:"");
      meta.append(name,handle);
      const actions=document.createElement("div");actions.className="people-result-actions";
      const view=document.createElement("button");view.type="button";view.className="row-action";view.textContent="View";view.addEventListener("click",()=>showProfile(p.uid));
      const add=document.createElement("button");add.type="button";add.className="row-action";
      try{const relation=await getFriendRelation(p.uid);add.textContent=relation.label;add.disabled=relation.disabled;}
      catch(err){add.textContent="Unavailable";add.disabled=true;console.warn("Could not check friend status:",err);}
      add.addEventListener("click",async()=>{await sendRequestToProfile(p);const relation=await getFriendRelation(p.uid);add.textContent=relation.label;add.disabled=relation.disabled;});
      actions.append(view,add);row.append(avatar,meta,actions);results.appendChild(row);
    }
  }catch(err){feedback.textContent="Search failed: "+err.message;feedback.classList.add("error");}
}

async function acceptRequest(requestId, fromUid) {
  try{
    const batch=writeBatch(db);
    batch.update(doc(db,"friendRequests",requestId),{status:"accepted",respondedAt:serverTimestamp()});
    batch.set(doc(db,"users",currentUser.uid,"friends",fromUid),{since:serverTimestamp()});
    batch.set(doc(db,"users",fromUid,"friends",currentUser.uid),{since:serverTimestamp()});
    await batch.commit(); toast("Friend added!");
  }catch(err){toast("Could not accept request: "+err.message);}
}


function makeGroupInviteCode(){const bytes=new Uint8Array(16);crypto.getRandomValues(bytes);return [...bytes].map(x=>x.toString(16).padStart(2,"0")).join("");}
function groupInviteUrl(chatId,code){const url=new URL(location.href);url.search="";url.hash="";url.searchParams.set("joinGroup",chatId);url.searchParams.set("invite",code);return url.toString();}
async function ensureGroupInvite(chatId,data){
  if(data.inviteCode)return data.inviteCode;
  const code=makeGroupInviteCode();await updateDoc(doc(db,"chats",chatId),{inviteCode:code,updatedAt:serverTimestamp()});await setDoc(doc(db,"groupInvites",code),{chatId,inviteCode:code,active:true,createdBy:currentUser.uid,createdAt:serverTimestamp()});return code;
}
async function revokeGroupInvite(chatId,data){
  if(!(data.admins||[data.createdBy]).includes(currentUser.uid)||!data.inviteCode)return;
  if(!confirm("Revoke this invite link? Anyone with the old link will no longer be able to request access."))return;
  try{await updateDoc(doc(db,"groupInvites",data.inviteCode),{active:false,revokedAt:serverTimestamp()});await updateDoc(doc(db,"chats",chatId),{inviteCode:deleteField(),updatedAt:serverTimestamp()});toast("Invite link revoked.");await openGroupInfo(chatId,{...data,inviteCode:null});}
  catch(e){$("#group-info-feedback").textContent=e.message;}
}
async function saveGroupMutePreference(chatId,muted){
  const ref=doc(db,"users",currentUser.uid,"chatPrefs",chatId);
  await setDoc(ref,{muted,updatedAt:serverTimestamp()},{merge:true});
  cacheChatNotificationPreference(chatId,muted).catch(()=>{});$("#group-mute-state").textContent=muted?"Group notifications are muted on this device.":"Notifications are on for this group.";
  $("#group-mute-toggle").textContent=muted?"Unmute group notifications":"Mute group notifications";
}
async function loadGroupMutePreference(chatId){
  try{const snap=await getDoc(doc(db,"users",currentUser.uid,"chatPrefs",chatId)),muted=snap.exists()&&snap.data().muted===true;cacheChatNotificationPreference(chatId,muted).catch(()=>{});$("#group-mute-state").textContent=muted?"Group notifications are muted on this device.":"Notifications are on for this group.";$("#group-mute-toggle").textContent=muted?"Unmute group notifications":"Mute group notifications";}
  catch(e){$("#group-mute-state").textContent="Could not load notification preference.";}
}
async function renderGroupInvite(chatId,data){
  const root=$("#group-invite-panel");if(!root)return;
  root.innerHTML="<p class='modal-copy'>Create a private invite link or QR code. People who open it can request to join; an admin must approve.</p><button type='button' class='new-btn wide' id='make-group-invite'>Generate invite link & QR</button><div id='group-invite-output'></div><div class='group-join-requests' id='group-join-requests'></div>";
  const admin=(data.admins||[data.createdBy]).includes(currentUser.uid);
  if(!admin){root.querySelector("p").textContent="Only group admins can generate invite links and review join requests.";root.querySelector("#make-group-invite").classList.add("hidden");return;}
  root.querySelector("#make-group-invite").addEventListener("click",async()=>{
    const button=$("#make-group-invite");button.disabled=true;
    try{const code=await ensureGroupInvite(chatId,data),url=groupInviteUrl(chatId,code),out=$("#group-invite-output");out.innerHTML="";
      const link=document.createElement("input");link.readOnly=true;link.value=url;link.className="group-invite-link";
      const copy=document.createElement("button");copy.type="button";copy.className="new-btn wide";copy.textContent="Copy invite link";copy.onclick=async()=>{try{await navigator.clipboard.writeText(url);toast("Invite link copied.");}catch{link.select();toast("Select and copy the invite link.");}};
      const qr=document.createElement("img");qr.alt="Group invite QR code";qr.className="group-invite-qr";qr.src="https://api.qrserver.com/v1/create-qr-code/?size=220x220&data="+encodeURIComponent(url);
      out.append(link,copy,qr);
      await loadGroupJoinRequests(chatId,data);
      const revoke=document.createElement("button");revoke.type="button";revoke.className="group-leave-btn";revoke.textContent="Revoke invite link";revoke.onclick=()=>revokeGroupInvite(chatId,{...data,inviteCode:code});out.appendChild(revoke);
    }catch(e){$("#group-info-feedback").textContent=e.message;}finally{button.disabled=false;}
  });
  if(data.inviteCode) {const out=$("#group-invite-output"),url=groupInviteUrl(chatId,data.inviteCode),link=document.createElement("input");link.readOnly=true;link.value=url;link.className="group-invite-link";const copy=document.createElement("button");copy.type="button";copy.className="new-btn wide";copy.textContent="Copy invite link";copy.onclick=()=>navigator.clipboard.writeText(url).then(()=>toast("Invite link copied."),()=>toast("Clipboard unavailable."));const qr=document.createElement("img");qr.alt="Group invite QR code";qr.className="group-invite-qr";qr.src="https://api.qrserver.com/v1/create-qr-code/?size=220x220&data="+encodeURIComponent(url);out.append(link,copy,qr);const revoke=document.createElement("button");revoke.type="button";revoke.className="group-leave-btn";revoke.textContent="Revoke invite link";revoke.onclick=()=>revokeGroupInvite(chatId,data);out.appendChild(revoke);await loadGroupJoinRequests(chatId,data);}
}
async function loadGroupJoinRequests(chatId,data){
  const root=$("#group-join-requests");if(!root||(data.admins||[data.createdBy]).indexOf(currentUser.uid)<0)return;
  root.innerHTML="<strong>Join requests</strong>";
  try{const snap=await getDocs(query(collection(db,"chats",chatId,"joinRequests"),where("status","==","pending"),limit(30)));
    if(snap.empty){root.insertAdjacentHTML("beforeend","<small>No pending requests.</small>");return;}
    snap.forEach(item=>{const req=item.data(),row=document.createElement("div");row.className="group-join-request";const label=document.createElement("span");label.textContent=req.displayName||"PrimeTalk member";const approve=document.createElement("button");approve.type="button";approve.textContent="Approve";approve.onclick=async()=>{try{const fresh=await getDoc(doc(db,"chats",chatId));const group=fresh.data(),members=[...(group.members||[])];if(!members.includes(req.uid)){if(members.length>=100)throw new Error("Group is full.");members.push(req.uid);}await updateDoc(doc(db,"chats",chatId),{members,memberNames:{...(group.memberNames||{}),[req.uid]:req.displayName||"Member"},updatedAt:serverTimestamp()});await updateDoc(doc(db,"chats",chatId,"joinRequests",item.id),{status:"approved",reviewedAt:serverTimestamp()});row.remove();toast("Join request approved.");}catch(e){toast(e.message);}};const reject=document.createElement("button");reject.type="button";reject.textContent="Decline";reject.onclick=async()=>{try{await updateDoc(doc(db,"chats",chatId,"joinRequests",item.id),{status:"declined",reviewedAt:serverTimestamp()});row.remove();}catch(e){toast(e.message);}};row.append(label,approve,reject);root.appendChild(row);});
  }catch(e){root.append("Could not load requests: "+e.message);}
}
async function handleGroupInviteLink(){
  const params=new URLSearchParams(location.search),chatId=params.get("joinGroup"),code=params.get("invite");
  if(!chatId||!code)return;
  try{const inviteSnap=await getDoc(doc(db,"groupInvites",code));if(!inviteSnap.exists()||inviteSnap.data().active!==true||inviteSnap.data().chatId!==chatId)throw new Error("This group invite link is invalid or expired.");
    await setDoc(doc(db,"chats",chatId,"joinRequests",currentUser.uid),{uid:currentUser.uid,displayName:myProfile?.displayName||currentUser.displayName||"PrimeTalk member",inviteCode:code,status:"pending",createdAt:serverTimestamp()},{merge:true});
    toast("Join request sent. An admin must approve it.");history.replaceState(history.state,"",location.pathname);
  }catch(e){toast(e.message||"Could not request group access.");}
}

let groupInfoContext=null;
async function openGroupInfo(chatId,data){
  groupInfoContext={chatId,data};groupMemberSelections.clear();renderSelectedGroupPeople();$("#group-add-input").value="";$("#group-add-results").innerHTML="";
  const members=data.members||[],admins=data.admins||[data.createdBy],isAdmin=admins.includes(currentUser.uid),canEditInfo=isAdmin||data.allowMembersEditInfo===true;
  $("#group-info-title").textContent=data.name||"Group";
  $("#group-info-summary").textContent=members.length+" members · "+(admins.includes(currentUser.uid)?"You are an admin":"Group member");
  $("#group-rename-input").value=data.name||"";
  $("#group-description-input").value=data.description||"";
  $("#group-announcements-only").checked=!!data.announcementsOnly;
  $("#group-members-add-toggle").checked=data.allowMembersToAdd!==false;
  $("#group-members-edit-toggle").checked=!!data.allowMembersEditInfo;
  const canEditGroup=admins.includes(currentUser.uid);
  $("#group-members-add-toggle").disabled=!canEditGroup;$("#group-members-edit-toggle").disabled=!canEditGroup;
  loadGroupMutePreference(chatId);
  $("#group-photo-input").value="";
  $("#group-save-settings-btn").classList.toggle("hidden",!canEditInfo);
  ["#group-rename-input","#group-description-input"].forEach(sel=>$(sel).disabled=!canEditInfo);
  $("#group-announcements-only").disabled=!isAdmin;$("#group-photo-input").disabled=!isAdmin;
  $("#group-rename-btn").classList.add("hidden");

  $("#group-add-input").disabled=data.allowMembersToAdd===false&&!admins.includes(currentUser.uid);
  $("#group-add-btn").classList.toggle("hidden",data.allowMembersToAdd===false&&!admins.includes(currentUser.uid));
  $("#group-add-input").placeholder=admins.includes(currentUser.uid)?"Search people to add by name or @username":"As a member, you can also invite people";
  $("#group-member-list").innerHTML="";
  members.forEach(uid=>{
    const row=document.createElement("div");row.className="group-member-row";
    const name=document.createElement("span");name.textContent=(data.memberNames||{})[uid]||"Member";
    const role=document.createElement("small");role.textContent=uid===(data.groupOwnerUid||data.createdBy)?"Owner":admins.includes(uid)?"Admin":uid===currentUser.uid?"You":"Member";
    row.append(name,role);
    if(admins.includes(currentUser.uid)&&uid!==currentUser.uid){
      const toggle=document.createElement("button");toggle.type="button";toggle.textContent=admins.includes(uid)?"Remove admin":"Make admin";toggle.addEventListener("click",()=>toggleGroupAdmin(uid));row.appendChild(toggle);
      if(currentUser.uid===(data.groupOwnerUid||data.createdBy)){const transfer=document.createElement("button");transfer.type="button";transfer.textContent="Make owner";transfer.addEventListener("click",()=>transferGroupOwnership(uid));row.appendChild(transfer);}
      const remove=document.createElement("button");remove.type="button";remove.textContent="Remove";remove.addEventListener("click",()=>removeGroupMember(uid));row.appendChild(remove);
    }
    $("#group-member-list").appendChild(row);
  });
  renderGroupInvite(chatId,data);
  $("#group-info-feedback").textContent="";
  $("#group-info-dialog").showModal();
}
async function saveGroupSettings(){
  if(!groupInfoContext)return;
  const {chatId,data}=groupInfoContext,admins=data.admins||[data.createdBy],isAdmin=admins.includes(currentUser.uid);
  if(!isAdmin&&!data.allowMembersEditInfo)return;
  const name=$("#group-rename-input").value.trim(),description=$("#group-description-input").value.trim(),announcementsOnly=$("#group-announcements-only").checked,allowMembersToAdd=$("#group-members-add-toggle").checked,allowMembersEditInfo=$("#group-members-edit-toggle").checked,file=isAdmin?$("#group-photo-input").files[0]:null;
  if(!name){$("#group-info-feedback").textContent="Group name is required.";return;}
  try{
    const patch=isAdmin?{name,description,announcementsOnly,allowMembersToAdd,allowMembersEditInfo,updatedAt:serverTimestamp()}:{name,description,updatedAt:serverTimestamp()};
    if(file)patch.groupPhoto=await compressImage(file,240000);
    await updateDoc(doc(db,"chats",chatId),patch);
    const updated={...data,name,description,...(isAdmin?{announcementsOnly,allowMembersToAdd,allowMembersEditInfo}:{}),...(patch.groupPhoto?{groupPhoto:patch.groupPhoto}:{})};
    groupInfoContext.data=updated;
    toast("Group settings saved.");
    $("#group-info-dialog").close();
    await openChat(chatId,updated);
  }catch(e){$("#group-info-feedback").textContent=e.message;}
}
async function toggleGroupAdmin(uid){
  if(!groupInfoContext)return;
  const {chatId,data}=groupInfoContext,admins=[...(data.admins||[data.createdBy])];
  if(!admins.includes(currentUser.uid)||uid===(data.groupOwnerUid||data.createdBy))return;
  const next=admins.includes(uid)?admins.filter(x=>x!==uid):[...admins,uid];
  try{await updateDoc(doc(db,"chats",chatId),{admins:next,updatedAt:serverTimestamp()});toast(next.includes(uid)?"Member promoted to admin.":"Admin role removed.");await openGroupInfo(chatId,{...data,admins:next});}
  catch(e){$("#group-info-feedback").textContent=e.message;}
}
async function transferGroupOwnership(uid){
  if(!groupInfoContext)return;const {chatId,data}=groupInfoContext,admins=[...(data.admins||[data.createdBy])];
  if(currentUser.uid!==(data.groupOwnerUid||data.createdBy)||!(data.members||[]).includes(uid))return;
  if(!confirm("Make this member the group owner? You will remain an admin."))return;
  try{if(!admins.includes(uid))admins.push(uid);await updateDoc(doc(db,"chats",chatId),{admins,groupOwnerUid:uid,updatedAt:serverTimestamp()});toast("Group owner updated.");await openGroupInfo(chatId,{...data,admins,groupOwnerUid:uid});}
  catch(e){$("#group-info-feedback").textContent=e.message;}
}
async function saveGroupName(){
  if(!groupInfoContext)return;const {chatId,data}=groupInfoContext;
  if(!(data.admins||[data.createdBy]).includes(currentUser.uid))return;
  const name=$("#group-rename-input").value.trim();if(!name)return;
  try{await updateDoc(doc(db,"chats",chatId),{name,updatedAt:serverTimestamp()});toast("Group name updated.");$("#group-info-dialog").close();await openChat(chatId,{...data,name});}catch(e){$("#group-info-feedback").textContent=e.message;}
}
const groupMemberSelections=new Map();
let groupSearchTimer=null;
async function searchGroupPeople(term){
  const results=$("#group-add-results");results.innerHTML="";
  if(!groupInfoContext||term.trim().length<2)return;
  const q=term.trim(),isHandle=q.startsWith("@"),value=q.replace(/^@/,"");
  if(!value)return;
  try{
    let snaps=[];
    if(isHandle){
      snaps=[await getDocs(query(collection(db,"publicProfiles"),orderBy("handle"),startAt(value.toLowerCase()),endAt(value.toLowerCase()+"\\uf8ff"),limit(12)))];
    }else{
      snaps=await Promise.all([
        getDocs(query(collection(db,"publicProfiles"),orderBy("displayName"),startAt(value),endAt(value+"\\uf8ff"),limit(10))),
        getDocs(query(collection(db,"publicProfiles"),orderBy("handle"),startAt(value.toLowerCase()),endAt(value.toLowerCase()+"\\uf8ff"),limit(10)))
      ]);
    }
    const seen=new Set(),people=snaps.flatMap(s=>s.docs.map(d=>d.data())).filter(p=>p.uid&&p.uid!==currentUser.uid&&!seen.has(p.uid)&&seen.add(p.uid)&&!(groupInfoContext.data.members||[]).includes(p.uid));
    people.forEach(p=>profileCache.set(p.uid,p));
    if(!people.length){results.textContent="No people found. Try another name or username.";return;}
    people.forEach(p=>{
      const row=document.createElement("button");row.type="button";row.className="group-search-result";
      const avatar=document.createElement("img");avatar.src=p.photoURL||"assets/default-avatar.png";avatar.alt="";
      const info=document.createElement("span");info.className="group-search-person";
      const name=document.createElement("strong");name.textContent=p.displayName||"PrimeTalk member";
      const handle=document.createElement("small");handle.textContent="@"+(p.handle||"");
      info.append(name,handle);
      const add=document.createElement("span");add.className="group-search-add";add.textContent=groupMemberSelections.has(p.uid)?"✓":"＋";
      row.append(avatar,info,add);
      row.addEventListener("click",()=>{if(groupMemberSelections.has(p.uid))groupMemberSelections.delete(p.uid);else groupMemberSelections.set(p.uid,p);renderSelectedGroupPeople();searchGroupPeople($("#group-add-input").value);});
      results.appendChild(row);
    });
  }catch(e){$("#group-info-feedback").textContent="Search failed: "+e.message;}
}
function renderSelectedGroupPeople(){
  const box=$("#group-selected-members");box.innerHTML="";
  groupMemberSelections.forEach((p,uid)=>{
    const chip=document.createElement("button");chip.type="button";chip.className="group-selected-chip";chip.textContent=(p.displayName||p.handle||"Member")+" ×";
    chip.addEventListener("click",()=>{groupMemberSelections.delete(uid);renderSelectedGroupPeople();searchGroupPeople($("#group-add-input").value);});
    box.appendChild(chip);
  });
  $("#group-add-btn").textContent=groupMemberSelections.size?"Add "+groupMemberSelections.size+" selected":"Add selected members";
  $("#group-add-btn").disabled=!groupMemberSelections.size;
}
async function addGroupMembers(){
  if(!groupInfoContext||!groupMemberSelections.size)return;const {chatId,data}=groupInfoContext;
  if(!(data.members||[]).includes(currentUser.uid)||data.allowMembersToAdd===false)return;
  try{
    const freshSnap=await getDoc(doc(db,"chats",chatId)),freshData=freshSnap.data()||{};if(freshData.allowMembersToAdd===false&&!((freshData.admins||[freshData.createdBy]).includes(currentUser.uid)))throw new Error("Only admins can add members right now.");
    const members=[...(freshData.members||[])],memberNames={...(freshData.memberNames||{})};
    groupMemberSelections.forEach((p,uid)=>{if(!members.includes(uid)){members.push(uid);memberNames[uid]=p.displayName||p.handle||"Member";}});
    if(members.length>100)throw new Error("Groups can have up to 100 members.");
    await updateDoc(doc(db,"chats",chatId),{members,memberNames,updatedAt:serverTimestamp()});
    groupMemberSelections.clear();renderSelectedGroupPeople();$("#group-add-input").value="";$("#group-add-results").innerHTML="";
    toast("Members added.");await openGroupInfo(chatId,{...data,members,memberNames});
  }catch(e){$("#group-info-feedback").textContent=e.message;}
}
async function removeGroupMember(uid){
  if(!groupInfoContext)return;const {chatId,data}=groupInfoContext;
  if(!confirm("Remove this member from the group?"))return;
  try{const members=data.members.filter(x=>x!==uid);await updateDoc(doc(db,"chats",chatId),{members,updatedAt:serverTimestamp()});await openGroupInfo(chatId,{...data,members});toast("Member removed.");}catch(e){$("#group-info-feedback").textContent=e.message;}
}
async function leaveGroup(){
  if(!groupInfoContext)return;const {chatId,data}=groupInfoContext;
  if(!confirm("Leave this group?"))return;
  try{const members=data.members.filter(x=>x!==currentUser.uid);if(!members.length)throw new Error("You are the last member. Delete group is not available yet.");await updateDoc(doc(db,"chats",chatId),{members,updatedAt:serverTimestamp()});$("#group-info-dialog").close();closeActiveChat();toast("You left the group.");}catch(e){$("#group-info-feedback").textContent=e.message;}
}

async function createGroup() {
  const name=$("#group-name").value.trim(), raw=$("#group-members").value.trim();
  const feedback=$("#group-feedback"); feedback.classList.remove("error");
  if(!name){feedback.textContent="Please enter a group name.";feedback.classList.add("error");return;}
  feedback.textContent="Creating group…";
  try{
    const members=new Set([currentUser.uid]);
    if(raw){
      const handles=raw.split(",").map(s=>s.trim().replace(/^@/,"").toLowerCase()).filter(Boolean);
      for(const handle of handles){
        const q=query(collection(db,"publicProfiles"),where("handle","==",handle),limit(1));
        const result=await getDocs(q);
        if(result.empty) throw new Error("Could not find @"+handle);
        const uid=result.docs[0].data().uid;
        if(uid!==currentUser.uid) members.add(uid);
      }
    }
    const memberArray=[...members];
    if(memberArray.length < 2) throw new Error("Add at least one other member to create a group.");
    const memberNames={}; memberNames[currentUser.uid]=myProfile.displayName;
    for(const uid of memberArray.filter(x=>x!==currentUser.uid)){const p=await getDoc(doc(db,"publicProfiles",uid));memberNames[uid]=p.exists()?p.data().displayName:"Member";}
    const ref=await addDoc(collection(db,"chats"),{name,members:memberArray,isGroup:true,memberNames,createdBy:currentUser.uid,admins:[currentUser.uid],createdAt:serverTimestamp(),updatedAt:serverTimestamp(),lastMessage:"Group created"});
    $("#group-dialog").close(); $("#group-name").value="";$("#group-members").value="";
    showView("groups"); toast("Group created!"); await openChat(ref.id,{id:ref.id,name,isGroup:true,members:memberArray});
  }catch(err){feedback.textContent=err.message;feedback.classList.add("error");}
}

$("#enable-notifications-btn").addEventListener("click",async()=>{const button=$("#enable-notifications-btn");button.disabled=true;try{await enablePushNotifications(currentUser,toast);toast("Browser notifications enabled on this device.");button.innerHTML="<span>✓</span> Alerts enabled";}catch(err){toast(err.message);button.disabled=false;}});

$("#profile-edit-btn").addEventListener("click",()=>{$("#profile-name").value=myProfile?.displayName||"";$("#profile-handle").value=myProfile?.handle||"";$("#profile-bio").value=myProfile?.bio||"";$("#profile-status").value=myProfile?.status||"";$("#profile-show-last-seen").checked=myProfile?.showLastSeen!==false;loadBlockedUsers();$("#profile-avatar-file").value="";$("#profile-cover-file").value="";$("#profile-feedback").textContent="";$("#profile-dialog").showModal();});
$("#save-profile-btn").addEventListener("click",async()=>{const feedback=$("#profile-feedback"),displayName=$("#profile-name").value.trim(),handle=$("#profile-handle").value.trim().replace(/^@/,"").toLowerCase(),bio=$("#profile-bio").value.trim(),status=$("#profile-status").value.trim(),showLastSeen=$("#profile-show-last-seen").checked,file=$("#profile-avatar-file").files[0],coverFile=$("#profile-cover-file").files[0];if(!displayName){feedback.textContent="Please enter your name.";return;}if(!/^[a-z0-9_]{3,20}$/.test(handle)){feedback.textContent="Username must be 3–20 characters (a-z, 0-9, _).";return;}feedback.textContent="Saving…";try{if(handle!==myProfile.handle){const taken=await getDocs(query(collection(db,"publicProfiles"),where("handle","==",handle),limit(1)));if(!taken.empty && taken.docs[0].id!==currentUser.uid)throw new Error("That username is already taken.");}let photoURL=myProfile.photoURL||"",coverURL=myProfile.coverURL||"";if(file)photoURL=await compressImage(file);if(coverFile)coverURL=await compressImage(coverFile,420000);await updateDoc(doc(db,"publicProfiles",currentUser.uid),{displayName,displayNameLower:displayName.toLowerCase(),handle,bio,status,showLastSeen,photoURL,coverURL,updatedAt:serverTimestamp()});await updateProfile(currentUser,{displayName,photoURL});myProfile={...myProfile,displayName,displayNameLower:displayName.toLowerCase(),handle,bio,status,showLastSeen,photoURL,coverURL};$("#my-name").textContent=displayName;$("#my-handle").textContent="@"+handle;$("#my-avatar").textContent=photoURL?"":initials(displayName);$("#my-avatar").style.backgroundImage=photoURL?"url("+JSON.stringify(photoURL)+")":"";$("#my-avatar").style.backgroundSize="cover";$("#profile-dialog").close();toast("Profile updated!");}catch(err){feedback.textContent=err.message;}});
$("#logout-btn").addEventListener("click",async()=>{try{if(presenceHeartbeatTimer){clearInterval(presenceHeartbeatTimer);presenceHeartbeatTimer=null;}await setDoc(doc(db,"presence",currentUser.uid),{uid:currentUser.uid,state:"offline",lastSeen:serverTimestamp()},{merge:true});await signOut(auth);window.location.href="./";}catch(e){toast(e.message);}});
document.querySelectorAll(".nav-item[data-view],.mobile-nav-item[data-view]").forEach(b=>b.addEventListener("click",()=>showView(b.dataset.view)));
$("#find-friend-btn").addEventListener("click",()=>$("#friend-dialog").showModal());
$("#welcome-add-btn").addEventListener("click",()=>$("#friend-dialog").showModal());
$("#close-view-profile").addEventListener("click",()=>$("#view-profile-dialog").close());$("#profile-view-add").addEventListener("click",async()=>{if(!window.profileBeingViewed)return;await sendRequestToProfile(window.profileBeingViewed);try{const relation=await getFriendRelation(window.profileBeingViewed.uid);const button=$("#profile-view-add");button.textContent=relation.label;button.disabled=relation.disabled;}catch(err){$("#profile-view-feedback").textContent=err.message;}});$("#profile-view-block").addEventListener("click",blockProfile);$("#send-request-btn").addEventListener("click",searchPeople);$("#friend-handle").addEventListener("keydown",e=>{if(e.key==="Enter"){e.preventDefault();searchPeople();}});
$("#new-group-btn").addEventListener("click",()=>$("#group-dialog").showModal());
$("#create-group-btn").addEventListener("click",createGroup);
$("#close-group-info").addEventListener("click",()=>$("#group-info-dialog").close());
$("#group-rename-btn").addEventListener("click",saveGroupName);
$("#group-save-settings-btn").addEventListener("click",saveGroupSettings);
$("#group-add-btn").addEventListener("click",addGroupMembers);
$("#group-add-input").addEventListener("input",()=>{clearTimeout(groupSearchTimer);groupSearchTimer=setTimeout(()=>searchGroupPeople($("#group-add-input").value),220);});
$("#group-mute-toggle").addEventListener("click",async()=>{try{const snap=await getDoc(doc(db,"users",currentUser.uid,"chatPrefs",groupInfoContext.chatId));await saveGroupMutePreference(groupInfoContext.chatId,!(snap.exists()&&snap.data().muted===true));}catch(e){$("#group-info-feedback").textContent=e.message;}});
$("#group-leave-btn").addEventListener("click",leaveGroup);
$("#search-input").addEventListener("input",e=>{
  const term=e.target.value.trim().toLowerCase();
  document.querySelectorAll(".person-row").forEach(row=>row.classList.toggle("hidden",!row.textContent.toLowerCase().includes(term)));
});


