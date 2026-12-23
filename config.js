// Firebase settings for this golf group's app.
// These values are not secret: they ship to every phone that opens the app.
// Your data is protected by sign-in and the Firestore rules.

export const firebaseConfig = {
  apiKey: "AIzaSyDjaXL4aa1CBzdRQRhdQq7XB-JQg19g_eY",
  authDomain: "golf-group-d0f21.firebaseapp.com",
  projectId: "golf-group-d0f21",
  storageBucket: "golf-group-d0f21.firebasestorage.app",
  messagingSenderId: "305357750671",
  appId: "1:305357750671:web:61730030db60085a084bfa"
};

// The group invites from before there could be more than one are for. Each group's data is under groups/{id} in the database.
export const firstGroup = 'main';
