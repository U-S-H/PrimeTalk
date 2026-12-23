import { auth, db } from "./firebase.js";
import {
  createUserWithEmailAndPassword, signInWithEmailAndPassword,
  updateProfile, onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { doc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";

const form = document.querySelector("#auth-form");
const loginTab = document.querySelector("#login-tab");
const signupTab = document.querySelector("#signup-tab");
const nameInput = document.querySelector("#display-name");
const nameLabel = document.querySelector("#name-label");
const emailInput = document.querySelector("#email");
const passwordInput = document.querySelector("#password");
const submitBtn = document.querySelector("#submit-btn");
const message = document.querySelector("#form-message");
const intro = document.querySelector("#form-intro");
const togglePassword = document.querySelector("#toggle-password");
let mode = "login";
let authFlowBusy = false;

document.querySelector("#year").textContent = new Date().getFullYear();

function setMode(nextMode) {
  mode = nextMode;
  const signup = mode === "signup";
  loginTab.classList.toggle("active", !signup);
  signupTab.classList.toggle("active", signup);
  nameInput.classList.toggle("hidden", !signup);
  nameLabel.classList.toggle("hidden", !signup);
  nameInput.required = signup;
  passwordInput.autocomplete = signup ? "new-password" : "current-password";
  submitBtn.querySelector("span").textContent = signup ? "Create account" : "Log in";
  intro.textContent = signup ? "Create your PrimeTalk account to get started." : "Welcome back. Sign in to continue.";
  message.textContent = "";
  message.classList.remove("success");
}
loginTab.addEventListener("click", () => setMode("login"));
signupTab.addEventListener("click", () => setMode("signup"));
togglePassword.addEventListener("click", () => {
  const showing = passwordInput.type === "text";
  passwordInput.type = showing ? "password" : "text";
  togglePassword.textContent = showing ? "Show" : "Hide";
  togglePassword.setAttribute("aria-label", showing ? "Show password" : "Hide password");
});

function friendlyError(error) {
  const errors = {
    "auth/email-already-in-use": "This email already has an account. Try logging in.",
    "auth/invalid-email": "Please enter a valid email address.",
    "auth/weak-password": "Please choose a password with at least 6 characters.",
    "auth/invalid-credential": "Email or password is incorrect.",
    "auth/network-request-failed": "Network error. Check your internet connection.",
    "permission-denied": "Firebase permissions are not ready yet. Publish the Firestore rules from firestore.rules."
  };
  return errors[error.code] || error.message || "Something went wrong. Please try again.";
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  authFlowBusy = true;
  message.textContent = "";
  message.classList.remove("success");
  submitBtn.disabled = true;
  submitBtn.querySelector("span").textContent = mode === "signup" ? "Creating account…" : "Signing in…";
  try {
    const email = emailInput.value.trim().toLowerCase();
    const password = passwordInput.value;
    if (mode === "signup") {
      const displayName = nameInput.value.trim();
      if (!displayName) throw new Error("Please enter your name.");
      const credential = await createUserWithEmailAndPassword(auth, email, password);
      const user = credential.user;
      await updateProfile(user, { displayName });
      const handleBase = displayName.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 14) || "member";
      const handle = handleBase + user.uid.slice(-5).toLowerCase();
      await Promise.all([
        setDoc(doc(db, "users", user.uid), {
          uid: user.uid, displayName, email, photoURL: "", bio: "",
          createdAt: serverTimestamp(), online: true
        }),
        setDoc(doc(db, "publicProfiles", user.uid), {
          uid: user.uid, displayName, handle, photoURL: "", bio: "",
          createdAt: serverTimestamp()
        })
      ]);
    } else {
      await signInWithEmailAndPassword(auth, email, password);
    }
    window.location.href = "./dashboard.html";
  } catch (error) {
    authFlowBusy = false;
    message.textContent = error.message?.startsWith("Please enter") ? error.message : friendlyError(error);
    submitBtn.disabled = false;
    submitBtn.querySelector("span").textContent = mode === "signup" ? "Create account" : "Log in";
  }
});

onAuthStateChanged(auth, (user) => {
  if (user && !authFlowBusy) window.location.href = "./dashboard.html";
});