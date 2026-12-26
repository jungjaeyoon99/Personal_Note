/* ==========================================================================
   Personal Note — scripts/mock_firebase.js
   UI 스모크 테스트 전용 '가짜 Firebase SDK' (브라우저 인메모리, 실제 DB 접근 0)
   실제 firebase-*-compat.js 요청을 가로채 이 파일로 응답한다.

   규칙 평가 (2026-12-23 추가)
   · scripts/rule_engine.js 가 읽어들인 실제 database.rules.json 규칙을
     모든 읽기(.read)와 쓰기(.write/.validate)에서 그대로 평가한다.
   · 쓰기 시 ServerValue.TIMESTAMP 는 규칙의 now 와 동일한 값으로 치환된다.
   · 거부된 작업은 DB 를 바꾸지 않고 code:'PERMISSION_DENIED' 오류로 reject 하며,
     window.__mockDenied 에 { op, path, code } 로 기록된다 (UI 테스트가 0 건을 검사).
   · 시드 데이터는 콘솔에서 직접 넣은 것으로 간주해 검증하지 않는다.

   seed: window.__NOTE_MOCK_SEED = { db: {...}, accounts: { uid: {email, password} } }
   rules: window.__NOTE_MOCK_RULES = { rules: {...} }  (+ window.NoteRuleEngine)
   ========================================================================== */
(function () {
  'use strict';
  if (window.firebase) return;

  const SEED = window.__NOTE_MOCK_SEED || {};
  const DB_KEY = '__note_mock_db_v1';
  const AUTH_KEY = '__note_mock_auth_user';
  /* 선택적 cross-tab 브리지 (window.__NOTE_MOCK_BRIDGE = true 인 테스트에서만):
     같은 origin 의 두 페이지(예: /admin/ + /play/)가 localStorage 변경 이벤트로 DB 를 공유한다. */
  const BRIDGE = window.__NOTE_MOCK_BRIDGE === true;
  const BRIDGE_KEY = '__note_mock_bridge_v1';
  let DB;
  try { const saved = sessionStorage.getItem(DB_KEY); DB = saved ? JSON.parse(saved) : JSON.parse(JSON.stringify(SEED.db || {})); }
  catch (_) { DB = JSON.parse(JSON.stringify(SEED.db || {})); }
  if (BRIDGE) {
    try { const shared = localStorage.getItem(BRIDGE_KEY); if (shared) DB = JSON.parse(shared); } catch (_) {}
  }
  function saveSession() { try { sessionStorage.setItem(DB_KEY, JSON.stringify(DB)); } catch (_) {} }
  let lastSynced = null;
  function isPlainObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  // 3-way 병합: 로컬 탭이 바꾼 부분(mine vs base)만 최신 공유 DB(latest) 위에 덮어써서
  // 다른 탭이 동시에 쓴 내용(예: adminLogs 추가)이 통째로 사라지지 않게 한다.
  function threeWay(latest, base, mine) {
    if (JSON.stringify(mine) === JSON.stringify(base)) return latest;
    if (isPlainObj(latest) && isPlainObj(base) && isPlainObj(mine)) {
      const out = {}; const keys = new Set(Object.keys(latest).concat(Object.keys(base)).concat(Object.keys(mine)));
      keys.forEach((k) => { const m = Object.prototype.hasOwnProperty.call(mine, k) ? mine[k] : undefined; const b = Object.prototype.hasOwnProperty.call(base, k) ? base[k] : undefined; const l = Object.prototype.hasOwnProperty.call(latest, k) ? latest[k] : undefined; const v = threeWay(l, b, m); if (v !== undefined) out[k] = v; });
      return out;
    }
    return mine;
  }
  function persistDb() {
    saveSession();
    if (BRIDGE) {
      try {
        let latest = null;
        try { const raw = localStorage.getItem(BRIDGE_KEY); if (raw) latest = JSON.parse(raw); } catch (_) {}
        if (latest && lastSynced) DB = threeWay(latest, lastSynced, DB);
        localStorage.setItem(BRIDGE_KEY, JSON.stringify(DB));
      } catch (_) {}
    }
    lastSynced = JSON.parse(JSON.stringify(DB));
  }
  lastSynced = JSON.parse(JSON.stringify(DB));
  const accounts = JSON.parse(JSON.stringify(SEED.accounts || {}));
  window.__mockOps = [];
  window.__mockReads = [];
  window.__mockDenied = [];
  window.__mockPathErrors = [];
  window.__mockRuleChecks = 0;
  let listeners = [];
  let pushSeq = 0;
  let pendingDisconnects = [];

  /* ── 규칙 엔진 ─────────────────────────────────────────────────────────── */
  const RULES = window.__NOTE_MOCK_RULES || null;
  const ENGINE = (window.NoteRuleEngine && RULES) ? window.NoteRuleEngine.createEngine(RULES) : null;
  if (!ENGINE) {
    try { console.error('[mock_firebase] rule engine/rules missing — refusing to run unenforced'); } catch (_) {}
    throw new Error('mock_firebase: window.NoteRuleEngine and window.__NOTE_MOCK_RULES are required');
  }

  function deepClone(o) { return o === undefined ? undefined : JSON.parse(JSON.stringify(o)); }
  function resolveTs(v, now) {
    if (v && typeof v === 'object') {
      if (v['.sv'] === 'timestamp') return now;
      const out = Array.isArray(v) ? [] : {};
      Object.keys(v).forEach((k) => { const r = resolveTs(v[k], now); if (r !== undefined) out[k] = r; });
      return out;
    }
    return v;
  }
  function normPath(p) { return String(p || '').split('/').filter(Boolean).join('/'); }
  /* ── 실제 Firebase RTDB JS SDK v10 compat 와 동일한 경로 검증 ─────────────
     · db.ref() (인수 없음, undefined) → 루트 참조 (정상)
     · db.ref('') / db.ref('   ') / ref.child('') → 동기 throw
     · 경로에 ".", "#", "$", "[", "]", 제어문자 포함 → 동기 throw
     실제 SDK 메시지: child failed: path argument was an invalid path = "". ...
     (예전에는 '' 를 조용히 루트로 정규화해 프로덕션 크래시를 숨겼다) */
  const INVALID_PATH_CHARS_RE = /[.#$\[\]\u0000-\u001F\u007F]/;
  function invalidPathError(p) {
    return new Error('child failed: path argument was an invalid path = "' + String(p) + '". Paths must be non-empty strings and can\'t contain ".", "#", "$", "[", or "]".');
  }
  function validatePathArg(p) {
    if (typeof p !== 'string' || p.trim() === '' || INVALID_PATH_CHARS_RE.test(p)) {
      const e = invalidPathError(p);
      try { window.__mockPathErrors.push({ path: String(p), message: e.message }); } catch (_) {}
      throw e;
    }
  }
  function getPath(path) {
    const segs = normPath(path).split('/').filter(Boolean);
    let cur = DB;
    for (const s of segs) {
      if (cur == null || typeof cur !== 'object') return null;
      cur = cur[s];
    }
    return cur === undefined ? null : deepClone(cur);
  }
  function applySet(rootObj, path, val) {
    const segs = normPath(path).split('/').filter(Boolean);
    if (!segs.length) return (val === null || val === undefined) ? {} : deepClone(val);
    let cur = rootObj;
    for (let i = 0; i < segs.length - 1; i++) {
      if (cur[segs[i]] == null || typeof cur[segs[i]] !== 'object') cur[segs[i]] = {};
      cur = cur[segs[i]];
    }
    if (val === null || val === undefined) delete cur[segs[segs.length - 1]];
    else cur[segs[segs.length - 1]] = deepClone(val);
    return rootObj;
  }
  function setPath(path, val) {
    const segs = normPath(path).split('/').filter(Boolean);
    if (!segs.length) { DB = deepClone(val) || {}; persistDb(); return; }
    applySet(DB, path, val);
    persistDb();
  }

  /* ── 인증 컨텍스트 (규칙의 auth / auth.token.email) ────────────────────── */
  function authCtx() {
    if (!currentUser) return null;
    return { uid: currentUser.uid, token: { email: currentUser.email || '' } };
  }
  function permissionError(kind, path, detail) {
    const e = new Error('PERMISSION_DENIED: Permission denied (' + kind + ' ' + (path || '/') + (detail ? ' — ' + detail : '') + ')');
    e.code = 'PERMISSION_DENIED';
    return e;
  }
  function recordDenied(op, path, code, detail) {
    window.__mockDenied.push({ op: op, path: path || '', code: code || 'DENIED', detail: detail || '' });
  }
  function checkRead(path) {
    window.__mockRuleChecks++;
    const ok = ENGINE.canRead(path, { auth: authCtx(), root: DB });
    if (!ok) recordDenied('read', path, 'READ', '');
    return ok;
  }
  function checkWrite(path, value, now) {
    window.__mockRuleChecks++;
    const res = ENGINE.checkWrite(path, value, { auth: authCtx(), root: DB, now: now });
    if (!res.allowed) recordDenied('write', path, res.code, res.detail || res.path || '');
    return res;
  }
  function recordOp(op, path, value) {
    const rec = { op: op, path: path };
    if (value !== undefined) rec.value = deepClone(value);
    window.__mockOps.push(rec);
  }

  function snapVal(path, limit) {
    let v = getPath(path);
    if (limit && v && typeof v === 'object') {
      const keys = Object.keys(v).sort();
      const keep = keys.slice(-limit);
      const out = {};
      keep.forEach((k) => { out[k] = v[k]; });
      v = out;
    }
    return v;
  }
  function makeSnap(q) {
    const v = snapVal(q.path, q.limit);
    return {
      key: normPath(q.path).split('/').pop() || null,
      val() { return deepClone(v); },
      exists() { return v !== null && v !== undefined; },
    };
  }
  function related(a, b) { return a === b || a === '' || b === '' || a.indexOf(b + '/') === 0 || b.indexOf(a + '/') === 0; }
  function notify(path) {
    listeners.slice().forEach((l) => {
      if (related(l.path, path)) {
        try { l.cb(makeSnap(l)); } catch (e) { console.error(e); }
      }
    });
  }
  if (BRIDGE) {
    window.addEventListener('storage', (e) => {
      if (e.key !== BRIDGE_KEY || !e.newValue) return;
      try { DB = JSON.parse(e.newValue); lastSynced = JSON.parse(JSON.stringify(DB)); saveSession(); notify(''); } catch (_) {}
    });
  }

  function makeQuery(q) {
    return {
      once() {
        window.__mockReads.push(q.path);
        if (!checkRead(q.path)) return Promise.reject(permissionError('read', q.path));
        return Promise.resolve(makeSnap(q));
      },
      on(ev, cb, cancelCb) {
        if (!checkRead(q.path)) {
          if (typeof cancelCb === 'function') setTimeout(() => { try { cancelCb(permissionError('read', q.path)); } catch (_) {} }, 0);
          return cb;
        }
        const l = { path: q.path, limit: q.limit, cb };
        listeners.push(l);
        setTimeout(() => { try { cb(makeSnap(q)); } catch (e) { console.error(e); } }, 0);
        return cb;
      },
      off(ev, cb) { if (cb) listeners = listeners.filter((l) => !(l.path === q.path && l.limit === q.limit && l.cb === cb)); else listeners = listeners.filter((l) => l.path !== q.path); },
    };
  }

  function makeRef(path) {
    path = normPath(path);
    return {
      key: path.split('/').pop() || null,
      child(p) { validatePathArg(p); return makeRef(path ? path + '/' + p : p); },
      once() {
        window.__mockReads.push(path);
        if (!checkRead(path)) return Promise.reject(permissionError('read', path));
        return Promise.resolve(makeSnap({ path }));
      },
      on(ev, cb, cancelCb) {
        if (!checkRead(path)) {
          if (typeof cancelCb === 'function') setTimeout(() => { try { cancelCb(permissionError('read', path)); } catch (_) {} }, 0);
          return cb;
        }
        const l = { path, cb };
        listeners.push(l);
        setTimeout(() => { try { cb(makeSnap({ path })); } catch (e) { console.error(e); } }, 0);
        return cb;
      },
      off(ev, cb) { if (cb) listeners = listeners.filter((l) => !(l.path === path && l.cb === cb)); else listeners = listeners.filter((l) => l.path !== path); },
      set(val) {
        const now = Date.now();
        const resolved = resolveTs(val, now);
        const res = checkWrite(path, resolved === undefined ? null : resolved, now);
        if (!res.allowed) return Promise.reject(permissionError('write', path, res.code));
        recordOp('set', path, resolved);
        setPath(path, resolved === undefined ? null : resolved);
        setTimeout(() => notify(path), 0);
        return Promise.resolve();
      },
      remove() {
        const now = Date.now();
        const res = checkWrite(path, null, now);
        if (!res.allowed) return Promise.reject(permissionError('write', path, res.code));
        recordOp('remove', path);
        setPath(path, null);
        setTimeout(() => notify(path), 0);
        return Promise.resolve();
      },
      update(obj) {
        const now = Date.now();
        const entries = Object.keys(obj).map((k) => {
          const p = normPath((path ? path + '/' : '') + k);
          return [p, resolveTs(obj[k], now)];
        });
        // 멀티패스 업데이트: 모든 경로가 허용돼야 전체 적용 (하나라도 거부되면 아무것도 쓰지 않음)
        // 실제 Firebase 처럼, 여러 경로가 하나의 노드(공통 조상) 안에 모이면 그 조상 노드에 대한
        // 병합 쓰기 1회로 평가한다(조상 .validate 의 newData 가 업데이트 전체를 반영).
        let common = entries.length ? entries[0][0].split('/') : [];
        for (const [p] of entries) {
          const segs = p.split('/');
          let i = 0;
          while (i < common.length && i < segs.length && common[i] === segs[i]) i++;
          common = common.slice(0, i);
        }
        const commonPath = common.join('/');
        if (commonPath) {
          let temp = deepClone(DB);
          for (const [p, rawVal] of entries) applySet(temp, p, rawVal === undefined ? null : rawVal);
          let cur = temp;
          for (const s of commonPath.split('/')) { cur = (cur == null || typeof cur !== 'object') ? undefined : cur[s]; }
          const mergedVal = cur === undefined ? null : deepClone(cur);
          window.__mockRuleChecks++;
          const res = ENGINE.checkWrite(commonPath, mergedVal === undefined ? null : mergedVal, { auth: authCtx(), root: DB, now: now });
          if (!res.allowed) {
            recordDenied('write', commonPath, res.code, res.detail || res.path || '');
            return Promise.reject(permissionError('write', commonPath, res.code));
          }
          DB = temp;
          persistDb();
          recordOp('set', commonPath, mergedVal);
          setTimeout(() => notify(path), 0);
          return Promise.resolve();
        }
        let temp = deepClone(DB);
        for (const [p, rawVal] of entries) {
          window.__mockRuleChecks++;
          const res = ENGINE.checkWrite(p, rawVal === undefined ? null : rawVal, { auth: authCtx(), root: temp, now: now });
          if (!res.allowed) {
            recordDenied('write', p, res.code, res.detail || res.path || '');
            return Promise.reject(permissionError('write', p, res.code));
          }
          applySet(temp, p, rawVal === undefined ? null : rawVal);
        }
        DB = temp;
        persistDb();
        if (!path) entries.forEach(([p, rawVal]) => recordOp('set', p, rawVal));
        else recordOp('set', path, getPath(path)); // 비루트 update → 병합된 노드 전체를 한 op 로 기록 (값은 항상 객체)
        setTimeout(() => notify(path), 0);
        return Promise.resolve();
      },
      push(val) {
        pushSeq++;
        const key = '-Nmock' + pushSeq + Math.random().toString(36).slice(2, 6);
        const p = path ? path + '/' + key : key;
        if (val === undefined) return makeRef(p);
        const now = Date.now();
        const resolved = resolveTs(val, now);
        const res = checkWrite(p, resolved === undefined ? null : resolved, now);
        if (!res.allowed) {
          const pr = Promise.reject(permissionError('write', p, res.code));
          pr.key = key;
          return pr;
        }
        recordOp('set', p, resolved);
        setPath(p, resolved === undefined ? null : resolved);
        setTimeout(() => notify(path), 0);
        const pr = Promise.resolve({ key });
        pr.key = key;
        return pr;
      },
      orderByKey() {
        const q = { path, limit: null };
        return { limitToLast(n) { q.limit = n; return makeQuery(q); } };
      },
      /* onDisconnect 는 예약만 해둔다 (no-op) — window.__mockFireDisconnect() 로 서버 측 실행을 시뮬레이션. */
      onDisconnect() {
        const ctxAuth = authCtx();
        return {
          set(v) {
            pendingDisconnects.push({ path: path, kind: 'set', value: deepClone(v), auth: ctxAuth ? deepClone(ctxAuth) : null });
            return Promise.resolve();
          },
          update(o) {
            pendingDisconnects.push({ path: path, kind: 'update', value: deepClone(o || {}), auth: ctxAuth ? deepClone(ctxAuth) : null });
            return Promise.resolve();
          },
          cancel() {
            for (let i = pendingDisconnects.length - 1; i >= 0; i--) {
              if (pendingDisconnects[i].path === path) pendingDisconnects.splice(i, 1);
            }
            return Promise.resolve();
          },
        };
      },
    };
  }

  /* ── auth ─────────────────────────────────────────────────────────────── */
  let currentUser = null;
  let authListeners = [];
  function makeUser(uid, email) {
    const u = {
      uid: uid,
      email: email,
      /* 실제 SDK 와 동일한 재인증 흐름: EmailAuthProvider.credential(user.email, pw) → user.reauthenticateWithCredential(cred) */
      reauthenticateWithCredential(cred) {
        return new Promise((resolve, reject) => {
          const acc = accounts[uid];
          const pw = cred && typeof cred.password === 'string' ? cred.password : '';
          if (!acc || String(acc.email).toLowerCase() !== String(email || '').toLowerCase() || String(acc.password) !== pw) {
            const e = new Error('Firebase: Error (auth/invalid-credential).'); e.code = 'auth/invalid-credential'; reject(e); return;
          }
          resolve({ user: u });
        });
      },
    };
    return u;
  }
  (function restoreAuth() {
    try {
      const saved = sessionStorage.getItem(AUTH_KEY);
      if (saved) {
        const o = JSON.parse(saved);
        if (o && o.uid) { currentUser = makeUser(o.uid, o.email || (accounts[o.uid] && accounts[o.uid].email) || ''); return; }
      }
    } catch (_) {}
    if (window.__MOCK_AUTH_UID && accounts[window.__MOCK_AUTH_UID]) {
      currentUser = makeUser(window.__MOCK_AUTH_UID, accounts[window.__MOCK_AUTH_UID].email);
    }
  })();
  function persistAuth() { try { if (currentUser) sessionStorage.setItem(AUTH_KEY, JSON.stringify({ uid: currentUser.uid, email: currentUser.email })); else sessionStorage.removeItem(AUTH_KEY); } catch (_) {} }
  function emitAuth() { persistAuth(); authListeners.slice().forEach((cb) => setTimeout(() => { try { cb(currentUser); } catch (e) { console.error(e); } }, 0)); }
  const authObj = {
    get currentUser() { return currentUser; },
    onAuthStateChanged(cb) { authListeners.push(cb); const u = currentUser; setTimeout(() => { try { cb(u); } catch (e) { console.error(e); } }, 0); return () => { authListeners = authListeners.filter((x) => x !== cb); }; },
    signInWithEmailAndPassword(email, pw) {
      return new Promise((resolve, reject) => {
        const ent = Object.keys(accounts).map((uid) => [uid, accounts[uid]]).find(([, a]) => a.email.toLowerCase() === String(email).toLowerCase());
        if (!ent || ent[1].password !== String(pw)) {
          const e = new Error('Firebase: Error (auth/invalid-credential).'); e.code = 'auth/invalid-credential'; reject(e); return;
        }
        currentUser = makeUser(ent[0], ent[1].email);
        emitAuth();
        resolve({ user: currentUser });
      });
    },
    createUserWithEmailAndPassword(email, pw) {
      return new Promise((resolve, reject) => {
        if (Object.keys(accounts).some((uid) => accounts[uid].email.toLowerCase() === String(email).toLowerCase())) {
          const e = new Error('Firebase: Error (auth/email-already-in-use).'); e.code = 'auth/email-already-in-use'; reject(e); return;
        }
        if (String(pw).length < 6) { const e = new Error('Firebase: Error (auth/weak-password).'); e.code = 'auth/weak-password'; reject(e); return; }
        let uid = 'uid-new' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        while (accounts[uid] || (DB.users && DB.users[uid])) uid = 'uid-new' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
        accounts[uid] = { email: String(email), password: String(pw) };
        currentUser = makeUser(uid, String(email));
        emitAuth();
        resolve({ user: currentUser });
      });
    },
    signOut() { currentUser = null; emitAuth(); return Promise.resolve(); },
  };

  /* ── firebase namespace ───────────────────────────────────────────────── */
  const appObj = { name: '[DEFAULT]' };
  const firebase = {
    apps: [],
    initializeApp() { if (!firebase.apps.length) firebase.apps.push(appObj); return appObj; },
    app() { return appObj; },
    auth() { return authObj; },
    database() { return dbObj; },
  };
  const dbObj = {
    ref(path) {
      if (path === undefined) return makeRef('');
      validatePathArg(path);
      return makeRef(path);
    },
    ServerValue: { TIMESTAMP: { '.sv': 'timestamp' } },
  };
  /* 실제 compat SDK 처럼 firebase.database.ServerValue.TIMESTAMP 노출 (Q.serverTs 가 placeholder 를 쓰도록) */
  firebase.database.ServerValue = dbObj.ServerValue;
  /* firebase.auth.EmailAuthProvider.credential(email, password) (compat SDK) */
  firebase.auth.EmailAuthProvider = {
    credential(email, password) {
      return { providerId: 'password', email: String(email || ''), password: String(password || ''), _mockCredential: true };
    },
  };
  window.firebase = firebase;

  /* 테스트 헬퍼: 서버 측 변경 시뮬레이션 (규칙 우회 — 콘솔에서 직접 수정한 것과 동일, 리스너 알림) */
  window.__mockUpdate = function (path, value) { setPath(path, deepClone(value)); notify(normPath(path)); };  // setPath persists
  window.__mockGet = function (path) { return getPath(path); };
  window.__mockDump = function () { return deepClone(DB); };
  window.__mockClearOps = function () { window.__mockOps.length = 0; window.__mockReads.length = 0; window.__mockDenied.length = 0; };
  window.__mockClearPathErrors = function () { window.__mockPathErrors.length = 0; };
  /* 예약된 onDisconnect 작업을 서버가 대신 실행하는 것처럼 처리한다 (규칙 평가 포함 · 하드 삭제 없음). */
  window.__mockFireDisconnect = function () {
    const ops = pendingDisconnects.splice(0);
    const results = [];
    for (const op of ops) {
      const now = Date.now();
      if (op.kind === 'set') {
        const val = resolveTs(op.value, now);
        window.__mockRuleChecks++;
        const res = ENGINE.checkWrite(op.path, val === undefined ? null : val, { auth: op.auth, root: DB, now: now });
        if (!res.allowed) { recordDenied('write', op.path, res.code, res.detail || res.path || ''); results.push(false); continue; }
        recordOp('set', op.path, val);
        setPath(op.path, val);
        setTimeout(() => notify(op.path), 0);
        results.push(true);
      } else {
        const entries = Object.keys(op.value || {}).map((k) => [normPath((op.path ? op.path + '/' : '') + k), resolveTs(op.value[k], now)]);
        let temp = deepClone(DB);
        let ok = true;
        for (const [p, rawVal] of entries) {
          window.__mockRuleChecks++;
          const res = ENGINE.checkWrite(p, rawVal === undefined ? null : rawVal, { auth: op.auth, root: temp, now: now });
          if (!res.allowed) { recordDenied('write', p, res.code, res.detail || res.path || ''); ok = false; break; }
          applySet(temp, p, rawVal === undefined ? null : rawVal);
        }
        if (!ok) { results.push(false); continue; }
        DB = temp;
        persistDb();
        recordOp('set', op.path, getPath(op.path));
        setTimeout(() => notify(op.path), 0);
        results.push(true);
      }
    }
    return results;
  };
})();
