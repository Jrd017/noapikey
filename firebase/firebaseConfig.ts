// firebase/firebaseConfig.ts
// This file connects your app to Firebase

import { initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';



const firebaseConfig = {
  apiKey: "AIzaSyBfcWzulouby2Ax6bgB0xtQstwiJhb6pqI",
  authDomain: "finalruta-ph.firebaseapp.com",
  projectId: "finalruta-ph",
  storageBucket: "finalruta-ph.firebasestorage.app",
  messagingSenderId: "1064199542381",
  appId: "1:1064199542381:web:489140245aeb1e1d8d9164"
};



const app = initializeApp(firebaseConfig);


export const auth = getAuth(app);
export const db = getFirestore(app);

export default app;