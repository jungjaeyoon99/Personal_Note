/* ==========================================================================
   Personal Note — js/firebase-config.js
   ↓ Firebase Console → 프로젝트 설정 → 내 앱(웹) → SDK 설정 및 구성 의
     '구성' 스니펫을 아래에 그대로 붙여넣으세요. (아래 예시는 자리표시자입니다)

   아래 두 가지 방식 모두 자동으로 인식됩니다:
     A) const firebaseConfig = { apiKey: '...', ... };   ← Console 스니펫 그대로
     B) window.NOTE_FIREBASE_CONFIG = { ... };
   ========================================================================== */
window.NOTE_FIREBASE_CONFIG = {
  apiKey: 'YOUR_API_KEY',
  authDomain: 'YOUR_PROJECT.firebaseapp.com',
  databaseURL: 'https://YOUR_PROJECT-default-rtdb.asia-southeast1.firebasedatabase.app',
  projectId: 'YOUR_PROJECT',
  storageBucket: 'YOUR_PROJECT.appspot.com',
  messagingSenderId: 'YOUR_SENDER_ID',
  appId: 'YOUR_APP_ID'
};

/* 예시 — Console 스니펫을 그대로 붙여넣은 경우:
const firebaseConfig = {
  apiKey: "AIza...",
  authDomain: "my-note.firebaseapp.com",
  databaseURL: "https://my-note-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "my-note",
  storageBucket: "my-note.appspot.com",
  messagingSenderId: "1234567890",
  appId: "1:1234567890:web:abcdef"
};
*/
