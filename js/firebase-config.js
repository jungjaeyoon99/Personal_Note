/* ==========================================================================
   Personal Note — js/firebase-config.js
   Firebase Console → 프로젝트 설정 → 내 앱(웹) → SDK 설정 및 구성 의 '구성' 스니펫
   (Firebase 프로젝트: personal-907ed · Realtime Database: asia-southeast1)

   · Firebase 웹 앱 구성(apiKey 등)은 클라이언트 공개용 식별자이며,
     접근 제어는 전적으로 database.rules.json (RTDB Security Rules)이 담당한다.
   · js/common.js 의 N.detectConfig() 는 아래 두 가지를 모두 읽을 수 있다:
       A) const firebaseConfig = { ... };      ← Console 스니펫 그대로
       B) window.NOTE_FIREBASE_CONFIG = { ... };
     여기서는 A 를 선언한 뒤 B 로도 노출한다 (common.js 는 B 를 우선 사용).
   ========================================================================== */
const firebaseConfig = {
  apiKey: "AIzaSyDY5nPPQZzViwZ9tHp1_q5J0Rl_QXoXABg",
  authDomain: "personal-907ed.firebaseapp.com",
  databaseURL: "https://personal-907ed-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "personal-907ed",
  storageBucket: "personal-907ed.firebasestorage.app",
  messagingSenderId: "876573642272",
  appId: "1:876573642272:web:3578b310206720f8d67645",
  measurementId: "G-0JFFX7X3P0"
};
window.NOTE_FIREBASE_CONFIG = firebaseConfig;
