import { initializeApp } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";
import { getDatabase } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-database.js";
import { getStorage } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-storage.js";

const firebaseConfig = {
  apiKey: "AIzaSyBdthYAmw8h_buzaeijMzzoUkZI-fKnvBY",
  authDomain: "primetalk-a7094.firebaseapp.com",
  databaseURL: "https://primetalk-a7094-default-rtdb.firebaseio.com",
  projectId: "primetalk-a7094",
  storageBucket: "primetalk-a7094.firebasestorage.app",
  messagingSenderId: "948772771243",
  appId: "1:948772771243:web:1a2b49236bcf6958daaeee",
  measurementId: "G-084V2CM9TY"
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
export const rtdb = getDatabase(app);
export const storage = getStorage(app);
