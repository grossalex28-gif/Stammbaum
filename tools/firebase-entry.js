// Bündelt nur die benötigten Teile des Firebase-SDKs (Apache-2.0) in web/vendor/firebase.js
export { initializeApp } from 'firebase/app';
export { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
export { initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence, browserPopupRedirectResolver, connectAuthEmulator,
  onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithRedirect, sendSignInLinkToEmail, isSignInWithEmailLink,
  signInWithEmailLink, signOut } from 'firebase/auth';
export { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, memoryLocalCache, connectFirestoreEmulator, doc, collection,
  getDoc, getDocs, setDoc, updateDoc, deleteDoc, writeBatch, onSnapshot, query, where, serverTimestamp, arrayUnion,
  arrayRemove, deleteField, Timestamp, terminate, clearIndexedDbPersistence } from 'firebase/firestore';
