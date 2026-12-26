/* ==========================================================================
   Personal Note — js/app.js (로그인 · 회원가입 승인제 · 내 노트 · 실시간 편집 · 공유)
   ========================================================================== */
(function () {
  'use strict';
  const N = window.Note;
  if (!N) return;
  const $ = N.$, $$ = N.$$, esc = N.esc;

  const S = {
    user: null, uid: '', email: '', role: 'user', perms: null, profile: null,
    settings: {}, moderation: {}, ipChecked: false, ipBlock: null,
    status: 'loading',
    ownIndex: {}, inbox: {}, notes: {}, sharesByNote: {}, myShares: {}, drafts: {}, presence: {}, publicLinks: {}, publicLinkP: {},
    noteL: {}, shareL: {}, myShareL: {}, draftL: {}, presL: {},
    tab: 'mine', currentNoteId: null,
    editing: false, editContent: null,
    rt: null, rtTimer: null,
    pendingLimit: null, limitL: {},
    trashSel: {}, trashVisibleIds: [], focus: false, mdPreview: false, editorPreview: false,
    unsubs: [], blockTimer: null, bindersReady: false,
    authMode: 'login', pendingDisplayName: ''
  };
  let db, auth;

  function userRef(p) { return p ? db.ref(p) : db.ref(); }
  function isAdmin() { return S.role === 'admin'; }
  /* ── 내보내기 워터마크 — 모든 사용자(관리자 포함) 산출물(.md/.txt/클립보드/인쇄) 맨 아래에만 · 저장 데이터는 건드리지 않음 ──
     내보내기·복사·인쇄는 확인 창 없이 즉시 실행되고, 워터마크는 항상 강제로 붙는다.
     빼는 선택지(체크박스·설정)는 없다. */
  const EXPORT_WATERMARK = 'JJY Memo · © 2026 Jeong Jae Yun. All rights reserved.';
  function withExportWatermark(text) {
    const raw = String(text == null ? '' : text);
    return raw.replace(/\s+$/, '') + '\n\n---\n' + EXPORT_WATERMARK + '\n';
  }
  function isMaint() { return S.settings && S.settings.maintenanceMode === true; }
  function curNote() { return S.currentNoteId ? S.notes[S.currentNoteId] : null; }

  /* ── 노트 캐시 동기화 헬퍼 (ServerValue.TIMESTAMP 센티널 방지) ──────────
     notes/{id}.set() 에 N.SV() 를 보내면 서버는 숫자로 해석하지만, 클라이언트 메모리에는
     {".sv":"timestamp"} 그대로 남는다. 그 상태로 바로 저장하면 불변 createdAt 규칙에 걸려
     첫 저장이 PERMISSION_DENIED 가 되므로(2026-12-26 수정), 쓰기 직후에는 항상 서버 값을
     다시 읽어 캐시에 넣는다. */
  async function readFreshNote(id) {
    try { const s = await userRef('notes/' + id).once('value'); return s.exists() ? s.val() : null; } catch (_) { return null; }
  }
  async function syncNoteCache(id) {
    const fresh = await readFreshNote(id);
    if (fresh) { S.notes[id] = fresh; return fresh; }
    return null;
  }
  async function freshNoteBase(id, note) {
    if (note && Number.isFinite(note.createdAt) && !N.hasCreatedAtSentinel(note)) return note;
    const fresh = await syncNoteCache(id);
    return fresh || note;
  }

  /* ── 시작 ────────────────────────────────────────────────────────────── */
  function init() {
    bindDom();
    const ok = N.initFirebase();
    if (!ok) { show('viewConfig'); return; }
    db = N.db(); auth = firebase.auth();
    auth.onAuthStateChanged(onAuth);
  }
  function show(viewId) {
    ['viewLoading', 'viewConfig', 'viewAuth', 'viewPending', 'viewRejected', 'viewWorkspace'].forEach((id) => {
      const el = document.getElementById(id); if (el) el.hidden = (id !== viewId);
    });
    if (viewId !== 'viewLoading') clearLoadingTimer();
  }

  /* ── 로딩 실패/재시도 UI (무한 스피너 방지: 오류 즉시 표시 + 6초 안전 타임아웃) ── */
  const LOADING_TIMEOUT_MS = 6000;
  const RT_SOLO_MSG = '공유된 사용자가 있을 때만 실시간 편집을 열 수 있어요. 혼자 쓰는 노트는 일반 편집을 이용해 주세요.';
  let loadingTimer = null;
  function clearLoadingTimer() { if (loadingTimer) { clearTimeout(loadingTimer); loadingTimer = null; } }
  function setLoadingNormal() {
    const sp = $('#loadingSpinner'), tx = $('#loadingText'), box = $('#loadingError');
    if (sp) sp.hidden = false; if (tx) tx.hidden = false; if (box) box.hidden = true;
  }
  function startLoadingTimer() {
    clearLoadingTimer();
    loadingTimer = setTimeout(() => {
      loadingTimer = null;
      if (S.user && S.status === 'loading' && !S.profile) showLoadingError({ code: 'TIMEOUT' });
    }, LOADING_TIMEOUT_MS);
  }
  function loadingErrorInfo(err) {
    const code = err && err.code ? String(err.code) : 'UNKNOWN';
    const map = {
      'PERMISSION_DENIED': '내 프로필 정보를 저장하거나 불러올 권한이 없어요. Firebase Realtime Database 규칙에 최신 database.rules.json 이 게시되어 있는지 확인해 주세요.',
      'auth/network-request-failed': '네트워크 연결이 원활하지 않아요. 연결을 확인한 뒤 다시 시도해 주세요.',
      'TIMEOUT': '사용자 정보를 불러오는 데 6초 이상 걸리고 있어요. 네트워크 연결과 Firebase 규칙 설정을 확인해 주세요.'
    };
    const msg = map[code] || ('노트를 불러오는 중 문제가 생겼어요. 다시 시도하거나 로그아웃해 주세요.' + (err && err.message ? ' (' + String(err.message).slice(0, 120) + ')' : ''));
    return { code: code, msg: msg };
  }
  function showLoadingError(err) {
    clearLoadingTimer();
    if (S.user) { S.status = 'loading'; gateKey = 'loading'; }
    const info = loadingErrorInfo(err);
    if (S.user) show('viewLoading');
    const sp = $('#loadingSpinner'), tx = $('#loadingText'), box = $('#loadingError');
    if (sp) sp.hidden = true; if (tx) tx.hidden = true;
    if (!box) return;
    $('#loadingErrorMsg').textContent = info.msg;
    $('#loadingErrorCode').textContent = '오류 코드: ' + info.code;
    box.hidden = false;
  }

  /* ── 인증 ────────────────────────────────────────────────────────────── */
  function setAuthMsg(msg, isErr) {
    const el = $('#authMsg'); if (!el) return;
    if (!msg) { el.hidden = true; el.textContent = ''; return; }
    el.hidden = false; el.className = 'status-message ' + (isErr === false ? 'success' : 'error'); el.textContent = msg;
  }
  function setAuthMode(mode) {
    S.authMode = mode;
    $('#authTabLogin').classList.toggle('active', mode === 'login');
    $('#authTabSignup').classList.toggle('active', mode === 'signup');
    $('#authNameGroup').hidden = (mode !== 'signup');
    $('#authPanelTitle').textContent = mode === 'login' ? '다시 오신 걸 환영해요' : '새 계정을 만들어요';
    $('#authPanelDesc').textContent = mode === 'login' ? '이메일과 비밀번호로 로그인하세요.' : '가입 후 관리자 승인이 필요해요.';
    $('#btnAuthSubmit').textContent = mode === 'login' ? '로그인' : '회원가입';
    $('#authPassword').setAttribute('autocomplete', mode === 'login' ? 'current-password' : 'new-password');
    setAuthMsg('');
  }
  function authErrorText(code) {
    switch (code) {
      case 'auth/invalid-credential': case 'auth/wrong-password': case 'auth/user-not-found': return '이메일 또는 비밀번호가 올바르지 않아요.';
      case 'auth/email-already-in-use': return '이미 가입된 이메일이에요.';
      case 'auth/weak-password': return '비밀번호는 6자 이상이어야 해요.';
      case 'auth/invalid-email': return '이메일 형식이 올바르지 않아요.';
      case 'auth/too-many-requests': return '시도가 너무 많아요. 잠시 후 다시 시도해 주세요.';
      default: return '요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요.';
    }
  }
  async function onAuthSubmit(e) {
    e.preventDefault();
    setAuthMsg('');
    const email = $('#authEmail').value.trim();
    const pw = $('#authPassword').value;
    const name = $('#authName').value.trim();
    if (!N.EMAIL_RE.test(email)) { setAuthMsg('이메일 형식이 올바르지 않아요.'); return; }
    if (pw.length < 6) { setAuthMsg('비밀번호는 6자 이상이어야 해요.'); return; }
    const btn = $('#btnAuthSubmit'); btn.disabled = true;
    try {
      if (S.authMode === 'signup') {
        S.pendingDisplayName = name || email.split('@')[0];
        await auth.createUserWithEmailAndPassword(email, pw);
        await ensureProfile({ isSignup: true, displayName: S.pendingDisplayName });
        N.logAccess('auth.signup', { role: S.role });
      } else {
        await auth.signInWithEmailAndPassword(email, pw);
        await ensureProfile({ isSignup: false });
        N.logAccess('auth.login', { role: S.role });
      }
    } catch (err) {
      setAuthMsg(authErrorText(err && err.code));
    } finally { btn.disabled = false; }
  }

  /* ── 프로필 보장(가입 승인제 + 자동 승인 + 관리자 본인 승인) ─────────── */
  // onAuthStateChanged 와 가입 제출이 거의 동시에 호출하므로 in-flight 를 공유해 한 번만 쓴다.
  // ⚠ 오류를 절대 삼키지 않는다 — 실패 시 onAuth 가 로딩 오류/재시도 UI 를 보여 준다.
  let ensurePromise = null;
  function ensureProfile(opts) {
    if (!ensurePromise) ensurePromise = ensureProfileInner(opts).finally(() => { ensurePromise = null; });
    return ensurePromise;
  }
  async function ensureProfileInner(opts) {
    const user = auth.currentUser; if (!user) return;
    const uid = user.uid, email = user.email || '';
    const o = opts || {};
    const roleSnap = await userRef('roles/' + uid).once('value');
    const role = roleSnap.exists() ? roleSnap.val() : 'user';
    S.role = role; N.ctx.role = role;
    const pSnap = await userRef('users/' + uid).once('value');
    if (pSnap.exists()) return;
    let autoApprove = false;
    try { const s = await userRef('settings/autoApproveSignup').once('value'); autoApprove = s.val() === true; } catch (_) {}
    const displayName = (o.displayName || S.pendingDisplayName || (email.split('@')[0] || '사용자')).slice(0, 60);
    S.pendingDisplayName = '';
    const now = N.SV();
    const rec = { email: email, displayName: displayName, createdAt: now, updatedAt: now, deleted: false };
    let isPending = false;
    if (role === 'admin') {
      rec.status = 'approved'; rec.approvedBy = uid; rec.approvedByEmail = email; rec.approvedAt = now; rec.selfApproved = true; rec.autoApproved = false;
    } else if (autoApprove) {
      rec.status = 'approved'; rec.autoApproved = true;
    } else {
      rec.status = 'pending'; isPending = true;
    }
    // 1) 필수 프로필 생성만 먼저 원자적으로 쓴다. 이 단계가 성공하면 로딩 화면에서 반드시 벗어난다.
    //    (예전에는 emailIndex·accessLogs 까지 한 update(multi) 에 묶여 하나만 규칙에 걸려도 통째로 실패 → 무한 로딩)
    const required = {};
    required['users/' + uid] = rec;
    required['userDirectory/' + uid] = { email: email, emailLower: email.toLowerCase(), displayName: displayName, createdAt: now, updatedAt: now };
    if (isPending) {
      required['signupPending/' + uid] = { email: email, displayName: displayName, status: 'pending', createdAt: now, updatedAt: now, deleted: false };
      required['signupQueue/' + uid] = true;
    }
    await userRef().update(required);
    // 2) 이메일 검색 인덱스 — 부가 기능이므로 실패해도 로그인/로딩을 막지 않는다.
    const key = N.encodeEmailKey(email);
    if (key) {
      try {
        const ex = await userRef('emailIndex/' + key).once('value');
        if (!ex.exists()) await userRef('emailIndex/' + key).set({ uid: uid, email: email, createdAt: N.SV() });
      } catch (e) { console.warn('[note] emailIndex skipped:', e && (e.code || e.message)); }
    }
    // 3) 접속 로그 — 부가 기록이므로 실패해도 로그인/로딩을 막지 않는다.
    try {
      const ip = await N.getIp();
      const si = N.screenInfo();
      const lk = N.pushKey('accessLogs');
      await userRef('accessLogs/' + lk).set({
        event: 'auth.signup', uid: uid, email: email, role: role, path: '/', ts: N.SV(),
        screenW: si.screenW, screenH: si.screenH, aspect: si.aspect, dpr: si.dpr, ua: si.ua, ip: ip || '', deleted: false
      });
    } catch (e) { console.warn('[note] accessLog skipped:', e && (e.code || e.message)); }
    if (role === 'admin') {
      try { await N.logAdmin('signup.admin_self_approve', { targetUid: uid, targetEmail: email, detail: '관리자 본인 승인(가입 승인 우회)', selfApproved: true }); } catch (e) { console.warn('[note] adminLog skipped:', e && (e.code || e.message)); }
    }
  }

  /* ── 로그인 상태 처리 ────────────────────────────────────────────────── */
  async function onAuth(user) {
    detachAll();
    clearLoadingTimer(); setLoadingNormal();
    if (!user) {
      S.user = null; S.uid = ''; S.email = ''; S.status = 'auth'; S.role = 'user';
      N.ctx = { uid: '', email: '', role: 'user', perms: null, profile: null, settings: {}, moderation: {} };
      $('#userBar').hidden = true; show('viewAuth'); setAuthMode('login'); $('#authEmail').value = ''; $('#authPassword').value = ''; return;
    }
    S.user = user; S.uid = user.uid; S.email = user.email || '';
    S.profile = null; N.ctx.profile = null;
    N.ctx.uid = S.uid; N.ctx.email = S.email;
    $('#userBar').hidden = false;
    $('#userEmail').textContent = S.email;
    S.status = 'loading'; gateKey = 'loading'; show('viewLoading'); startLoadingTimer();
    try { await ensureProfile({ isSignup: false }); } catch (e) {
      console.warn('[note] ensureProfile failed:', e && e.code, e && e.message);
      if (S.user && S.uid === user.uid) showLoadingError(e);
      return;
    }
    if (!S.user || S.uid !== user.uid) return;
    $('#roleBadge').textContent = N.ROLE_LABEL[S.role] || S.role;
    $('#roleBadge').className = 'role-badge role-' + S.role;
    $('#btnAdminPanel').hidden = (S.role !== 'admin');
    bindLive();
  }
  async function retryLoading() {
    const user = auth.currentUser;
    if (!user) { show('viewAuth'); return; }
    ensurePromise = null;
    setLoadingNormal();
    await onAuth(user);
  }

  function detachAll() {
    S.unsubs.forEach((u) => { try { u(); } catch (_) {} });
    S.unsubs = [];
    Object.keys(S.noteL).forEach((id) => { try { userRef('notes/' + id).off('value', S.noteL[id]); } catch (_) {} });
    Object.keys(S.shareL).forEach((id) => { try { userRef('noteShares/' + id).off('value', S.shareL[id]); } catch (_) {} });
    Object.keys(S.myShareL).forEach((id) => { try { userRef('noteShares/' + id + '/' + S.uid).off('value', S.myShareL[id]); } catch (_) {} });
    Object.keys(S.draftL).forEach((id) => { try { userRef('realtimeDrafts/' + id).off('value', S.draftL[id]); } catch (_) {} });
    Object.keys(S.presL).forEach((id) => { try { userRef('realtimePresence/' + id).off('value', S.presL[id]); } catch (_) {} });
    Object.keys(S.limitL).forEach((id) => { try { userRef('limitRequests/' + id).off('value', S.limitL[id]); } catch (_) {} });
    S.noteL = {}; S.shareL = {}; S.myShareL = {}; S.draftL = {}; S.presL = {}; S.limitL = {};
    S.ownIndex = {}; S.inbox = {}; S.notes = {}; S.sharesByNote = {}; S.myShares = {}; S.drafts = {}; S.presence = {};
    S.publicLinks = {}; S.publicLinkP = {};
    S.pendingLimit = null;
    if (S.rtTimer) { clearInterval(S.rtTimer); S.rtTimer = null; }
    S.rt = null; S.editing = false; S.editContent = null; S.currentNoteId = null;
    S.trashSel = {}; S.trashVisibleIds = []; S.mdPreview = false; S.editorPreview = false;
    setFocusMode(false);
  }

  function bindLive() {
    const add = (ref, ev, cb) => {
      ref.on(ev, cb, (err) => { console.warn('[note] listener denied:', err && err.code ? err.code : ''); });
      S.unsubs.push(() => { try { ref.off(ev, cb); } catch (_) {} });
    };
    add(userRef('roles/' + S.uid), 'value', (s) => {
      S.role = s.exists() ? s.val() : 'user'; N.ctx.role = S.role;
      $('#roleBadge').textContent = N.ROLE_LABEL[S.role] || S.role;
      $('#roleBadge').className = 'role-badge role-' + S.role;
      $('#btnAdminPanel').hidden = (S.role !== 'admin');
      applyGate();
    });
    add(userRef('permissions'), 'value', (s) => { S.perms = s.exists() ? s.val() : null; N.ctx.perms = S.perms; afterContextChange(); });
    add(userRef('settings'), 'value', (s) => { S.settings = s.exists() ? (s.val() || {}) : {}; N.ctx.settings = S.settings; afterContextChange(); });
    // users/{uid} 리스너: 거부/오류도 절대 무시하지 않고 로딩 오류 상태로 보여 준다.
    {
      const ucb = (s) => { S.profile = s.exists() ? s.val() : null; N.ctx.profile = S.profile; applyGate(); };
      const uerr = (err) => {
        console.warn('[note] listener denied: users', err && err.code ? err.code : '');
        if (S.user) showLoadingError(err && err.code ? err : { code: 'PERMISSION_DENIED', message: err && err.message });
      };
      userRef('users/' + S.uid).on('value', ucb, uerr);
      S.unsubs.push(() => { try { userRef('users/' + S.uid).off('value', ucb); } catch (_) {} });
    }
    // 제재 필드(본인 읽기 허용 필드만)
    ['banned', 'banReason', 'banUntil', 'timeoutUntil', 'timeoutReason', 'maxNotesOverride', 'realtimeLimitsOverride'].forEach((f) => {
      add(userRef('userModeration/' + S.uid + '/' + f), 'value', (s) => { S.moderation[f] = s.exists() ? s.val() : null; N.ctx.moderation = S.moderation; afterContextChange(); });
    });
    // IP 차단/타임아웃 확인 (2.5초 타임아웃, 실패 시 열림)
    N.getIp().then(async (ip) => {
      S.ipChecked = true;
      if (!ip) { S.ipBlock = { blocked: false }; afterContextChange(); return; }
      try {
        const k = N.encodeIpKey(ip);
        const snap = await userRef('ipBans/' + k).once('value');
        S.ipBlock = snap.exists() ? N.evalIpBan(snap.val()) : { blocked: false };
      } catch (_) { S.ipBlock = { blocked: false }; }
      afterContextChange();
    });
  }

  function afterContextChange() {
    if (!S.user) return;
    applyGate();
    if (S.status === 'workspace') { updateModerationOverlay(); renderAll(); }
  }

  /* ── 게이트(대기/거부/차단/워크스페이스) ─────────────────────────────── */
  let gateKey = '';
  function applyGate() {
    if (!S.user) return;
    const p = S.profile;
    const st = p ? p.status : 'pending';
    let key;
    // ADMIN 역할은 권한 매트릭스·프로필 승인 상태(user-role)와 무관하게 항상 워크스페이스로 통과한다
    // (규칙의 ADMIN 우회와 동일한 정책 — 콘솔에서 users/{adminUid}.status 가 pending/rejected 로 바뀌어도 막히지 않음)
    if (S.role === 'admin') key = 'workspace';
    else if (!p) key = 'loading';
    else if (st === 'pending') key = 'pending';
    else if (st === 'rejected') key = 'rejected';
    else key = 'workspace';
    updateModerationOverlay();
    if (key !== 'loading') clearLoadingTimer();
    if (key === gateKey && S.status === key) return;
    const prev = gateKey; gateKey = key; S.status = key;
    if (key === 'pending') { $('#pendingEmail').textContent = S.email; show('viewPending'); }
    else if (key === 'rejected') { $('#rejectedEmail').textContent = S.email; show('viewRejected'); }
    else if (key === 'loading') { show('viewLoading'); }
    else if (key === 'workspace') {
      show('viewWorkspace');
      if (prev !== 'workspace') startWorkspace();
    }
  }

  function startWorkspace() {
    const add = (ref, ev, cb) => { ref.on(ev, cb, (err) => { console.warn('[note] listener denied:', err && err.code ? err.code : ''); }); S.unsubs.push(() => { try { ref.off(ev, cb); } catch (_) {} }); };
    add(userRef('userNotes/' + S.uid), 'value', (s) => {
      S.ownIndex = s.exists() ? (s.val() || {}) : {};
      Object.keys(S.ownIndex).forEach((id) => { if (S.ownIndex[id] && S.ownIndex[id].active !== false) subscribeNote(id); });
      renderAll();
    });
    add(userRef('userShareInbox/' + S.uid), 'value', (s) => {
      S.inbox = s.exists() ? (s.val() || {}) : {};
      Object.keys(S.inbox).forEach((id) => {
        const rec = S.inbox[id] || {};
        if (rec.deleted === false && rec.status === 'accepted') { subscribeNote(id); subscribeMyShare(id); }
      });
      renderAll();
    });
    loadPendingLimitRequest();
    N.logAccess('page.open', { path: '/' });
    N.logAccess('note.open', { path: '/' });
  }

  async function loadPendingLimitRequest() {
    S.pendingLimit = null;
    let ids = [];
    try {
      const idx = await userRef('userLimitReqIndex/' + S.uid).once('value');
      ids = idx.exists() ? Object.keys(idx.val() || {}) : [];
    } catch (_) {}
    let found = false;
    for (const id of ids) {
      try { const r = await userRef('limitRequests/' + id).once('value'); if (r.exists() && r.val().status === 'pending' && !found) { S.pendingLimit = Object.assign({ id: id }, r.val()); found = true; } } catch (_) {}
    }
    renderLimitBar();
    // 관리자가 승인·거절하면 새로고침 없이 '검토 중' 상태가 풀리도록 내 요청 레코드를 실시간으로 지켜본다.
    ids.forEach((id) => {
      if (S.limitL[id]) return;
      const cb = (s) => {
        const v = s.exists() ? s.val() : null;
        if (v && v.status === 'pending') {
          if (!S.pendingLimit || S.pendingLimit.id !== id) { S.pendingLimit = Object.assign({ id: id }, v); renderLimitBar(); }
        } else if (S.pendingLimit && S.pendingLimit.id === id) {
          S.pendingLimit = null; renderLimitBar();
        }
      };
      S.limitL[id] = cb;
      userRef('limitRequests/' + id).on('value', cb, () => {});
    });
  }

  function subscribeNote(id) {
    if (S.noteL[id]) return;
    const cb = (s) => {
      if (s.exists()) {
        const v = s.val(); const cur = S.notes[id];
        // 방금 서버에서 다시 읽어 채운 값(syncNoteCache)과 완전히 같으면 객체를 불필요하게
        // 갈아치우지 않는다(내용이 하나라도 다르면 그대로 반영, 렌더 갱신은 onNoteData 가 항상 수행).
        const same = !!(cur && v && JSON.stringify(cur) === JSON.stringify(v));
        if (!same) S.notes[id] = v;
      } else delete S.notes[id];
      onNoteData(id);
    };
    S.noteL[id] = cb;
    userRef('notes/' + id).on('value', cb, (err) => { console.warn('[note] note read denied:', id, err && err.code ? err.code : ''); });
  }
  function subscribeSharesAll(id) {
    if (S.shareL[id]) return;
    const cb = (s) => {
      S.sharesByNote[id] = s.exists() ? (s.val() || {}) : {};
      if (S.currentNoteId === id) {
        if (!S.editing && !S.rt) renderViewer(); else { renderShareSection(); updateRealtimeUi(); }
      }
    };
    S.shareL[id] = cb;
    userRef('noteShares/' + id).on('value', cb, (err) => { console.warn('[note] shares read denied:', err && err.code ? err.code : ''); });
  }
  function subscribeMyShare(id) {
    if (S.myShareL[id]) return;
    const cb = (s) => { S.myShares[id] = s.exists() ? s.val() : null; if (S.currentNoteId === id) { renderViewer(); renderShareSection(); } };
    S.myShareL[id] = cb;
    userRef('noteShares/' + id + '/' + S.uid).on('value', cb, (err) => { console.warn('[note] share read denied:', err && err.code ? err.code : ''); });
  }
  function subscribeDraft(id) {
    if (S.draftL[id]) return;
    const cb = (s) => { S.drafts[id] = s.exists() ? s.val() : null; onDraftChange(id); };
    S.draftL[id] = cb;
    userRef('realtimeDrafts/' + id).on('value', cb, (err) => { console.warn('[note] draft read denied:', err && err.code ? err.code : ''); });
  }
  function subscribePresence(id) {
    if (S.presL[id]) return;
    const cb = (s) => { S.presence[id] = s.exists() ? (s.val() || {}) : {}; if (S.currentNoteId === id) { renderPresence(); updateRealtimeUi(); } };
    S.presL[id] = cb;
    userRef('realtimePresence/' + id).on('value', cb, (err) => { console.warn('[note] presence read denied:', err && err.code ? err.code : ''); });
  }
  function onNoteData(id) {
    if (S.currentNoteId === id) {
      if (S.editing || S.rt) { /* 편집 중에는 편집본 유지 */ }
      else renderViewer();
      const n = S.notes[id];
      if (n && n.publicSlug) ensurePublicLink(String(n.publicSlug)).then(() => { if (S.currentNoteId === id && !S.editing && !S.rt) updateRealtimeUi(); });
    }
    // 노트 데이터가 도착하면 인덱스만 먼저 온 경우에도 목록/개수를 항상 다시 그린다
    renderNoteList();
    renderInbox();
    renderTopStats();
  }
  function onDraftChange(noteId) {
    const d = S.drafts[noteId];
    if (S.rt && S.rt.noteId === noteId && !S.rt.localEnding) {
      if (d && d.active === false) { handleAdminStop(d); return; }
      if (d && d.active === true && d.liveUpdatedBy && d.liveUpdatedBy !== S.uid) {
        S.rt.liveContent = N.contentFromSnapshot(d.live);
        S.rt.draft = d;
        if (!editorHasFocus()) renderEditor();
      }
    }
    if (S.currentNoteId === noteId && !S.rt) updateRealtimeUi();
    renderNoteList();
  }

  /* ── 실시간 협업 가능 여부 (공유된 노트만 · 관리자 예외) ─────────────── */
  function activeCollaborators(noteId) {
    const note = S.notes[noteId]; const out = [];
    const shares = S.sharesByNote[noteId] || {};
    Object.keys(shares).forEach((uid) => {
      const r = shares[uid] || {};
      if (note && uid === note.ownerUid) return;
      if (r.status === 'accepted' && r.deleted !== true && (r.forced === true || r.adminApproved === true)) out.push(uid);
    });
    const mine = S.myShares[noteId];
    if (mine && note && note.ownerUid !== S.uid && mine.status === 'accepted' && mine.deleted !== true && (mine.forced === true || mine.adminApproved === true)) {
      if (out.indexOf(S.uid) < 0) out.push(S.uid);
    }
    return out;
  }
  function publicLinkRealtimeActive(noteId) {
    const note = noteId ? S.notes[noteId] : curNote();
    if (!note || !note.publicSlug) return false;
    const pl = S.publicLinks[String(note.publicSlug)];
    if (!pl) return false;
    if (pl.active !== true || pl.deleted === true) return false;
    if (pl.noteId !== noteId) return false;
    if (typeof pl.expiresAt === 'number' && pl.expiresAt > 0 && pl.expiresAt <= Date.now()) return false;
    return !!(pl.perms && pl.perms.realtime === true);
  }
  function noteHasRtAccess(noteId) {
    if (isAdmin()) return true;
    return activeCollaborators(noteId).length > 0 || publicLinkRealtimeActive(noteId);
  }
  function pickProofUid(noteId) {
    const list = activeCollaborators(noteId);
    if (!list.length) return null;
    return list.indexOf(S.uid) >= 0 ? S.uid : list[0];
  }
  function ensurePublicLink(slug) {
    if (!slug) return Promise.resolve(null);
    if (Object.prototype.hasOwnProperty.call(S.publicLinks, slug)) return Promise.resolve(S.publicLinks[slug]);
    if (!S.publicLinkP[slug]) {
      S.publicLinkP[slug] = userRef('publicLinks/' + slug).once('value').then((s) => {
        S.publicLinks[slug] = s.exists() ? s.val() : null;
        return S.publicLinks[slug];
      }).catch(() => { S.publicLinks[slug] = null; return null; });
    }
    return S.publicLinkP[slug];
  }

  /* ── 공유/권한 계산 ──────────────────────────────────────────────────── */
  function noteShareRec(noteId) {
    const note = S.notes[noteId];
    if (!note) return null;
    if (note.ownerUid === S.uid) return (S.sharesByNote[noteId] || {})[S.uid] || null;
    if (S.sharesByNote[noteId] && S.sharesByNote[noteId][S.uid]) return S.sharesByNote[noteId][S.uid];
    return S.myShares[noteId] || null;
  }
  function noteCaps(noteId) {
    const note = S.notes[noteId]; const out = { isOwner: false, isAdmin: isAdmin(), share: null, canEdit: false, canRealtime: false, canDelete: false, canShare: false, locked: false };
    if (!note) return out;
    out.isOwner = note.ownerUid === S.uid;
    out.locked = note.locked === true;
    if (isAdmin()) { out.canEdit = out.canRealtime = out.canDelete = out.canShare = true; return out; }
    const maintBlock = isMaint();
    if (out.isOwner) {
      out.canEdit = !maintBlock && N.myCap('editOwnNote');
      out.canRealtime = !maintBlock && N.myCap('realtimeEdit');
      out.canDelete = !maintBlock && N.myCap('deleteOwnNote');
      out.canShare = !maintBlock && N.myCap('shareNote') && !maintBlock;
    } else {
      const sh = noteShareRec(noteId);
      out.share = sh;
      const active = N.shareActiveAccepted(sh);
      if (active && !maintBlock) {
        const p = sh.perms || {};
        out.canEdit = p.edit === true;
        out.canRealtime = p.realtime === true && p.edit === true;
        out.canDelete = p.delete === true;
      }
    }
    if (out.locked) { out.canEdit = false; out.canRealtime = false; out.canDelete = false; }
    if (note.deleted === true) { out.canEdit = false; out.canRealtime = false; }
    // 일반 사용자는 혼자 쓰는 노트(활성 협업자·실시간 공개 링크 없음)에서 실시간 편집을 열 수 없다 (관리자 예외)
    out.rtSoloBlocked = !!(out.canRealtime && !isAdmin() && !out.locked && note.deleted !== true && !noteHasRtAccess(noteId));
    return out;
  }

  /* ── 렌더링 ──────────────────────────────────────────────────────────── */
  function ownedActiveCount() {
    return Object.keys(S.ownIndex).filter((id) => S.ownIndex[id] && S.ownIndex[id].active !== false && S.notes[id] && S.notes[id].ownerUid === S.uid && S.notes[id].deleted !== true).length;
  }
  function renderTopStats() {
    // userNotes/{uid} 에는 고정(pinned)한 '공유받은 노트'의 개인 인덱스도 들어올 수 있으므로
    // '내 노트' / '휴지통' 은 반드시 소유자(ownerUid === 나)인 노트만 센다.
    const allOwned = Object.keys(S.ownIndex).filter((id) => S.ownIndex[id] && S.ownIndex[id].active !== false && S.notes[id] && S.notes[id].ownerUid === S.uid);
    const mine = allOwned.filter((id) => S.notes[id].deleted !== true);
    const trash = allOwned.filter((id) => S.notes[id].deleted === true);
    const shared = Object.keys(S.inbox).filter((id) => { const r = S.inbox[id] || {}; return r.deleted === false && r.status === 'accepted' && S.notes[id] && S.notes[id].ownerUid !== S.uid && S.notes[id].deleted !== true; });
    const pend = Object.keys(S.inbox).filter((id) => { const r = S.inbox[id] || {}; return r.deleted === false && r.status === 'pending_recipient'; });
    $('#cntMine').textContent = mine.length;
    $('#cntShared').textContent = shared.length;
    $('#cntInbox').textContent = pend.length;
    $('#cntTrash').textContent = trash.length;
    const lim = N.effectiveMaxNotes(S.settings, S.moderation, S.role);
    if (lim === -1) $('#noteCapChip').textContent = '관리자 · 무제한';
    else $('#noteCapChip').textContent = mine.length + ' / ' + lim;
    renderLimitBar(mine.length, lim);
    renderQuotaBar();
    return { mine, trash, shared, pend };
  }
  function renderLimitBar(countArg, limArg) {
    const count = typeof countArg === 'number' ? countArg : ownedActiveCount();
    const lim = typeof limArg === 'number' ? limArg : N.effectiveMaxNotes(S.settings, S.moderation, S.role);
    const bar = $('#limitBar'); if (!bar) return;
    if (lim === -1) { bar.hidden = true; return; }
    const reached = count >= lim;
    bar.hidden = !(reached || S.pendingLimit);
    if (!bar.hidden) {
      $('#limitInfo').textContent = reached
        ? (S.pendingLimit ? '노트 한도(' + count + ' / ' + lim + ')에 도달했어요. 상향 요청을 기다리는 중이에요.' : '노트 한도(' + count + ' / ' + lim + ')에 도달했어요. 관리자에게 상향을 요청해 보세요.')
        : '상향 요청을 검토 중이에요.';
      $('#btnRequestLimit').hidden = !!S.pendingLimit || !reached;
      $('#pendingLimitNote').hidden = !S.pendingLimit;
    }
  }
  async function renderQuotaBar() {
    const bar = $('#rtQuotaBar'); if (!bar) return;
    if (isAdmin()) { bar.textContent = '실시간 편집 한도: 관리자 — 제한 없음'; return; }
    const eff = N.effectiveRealtimeLimits(S.settings, S.moderation, S.role);
    const keys = N.periodKeys();
    const get = async (k) => { try { const s = await userRef('realtimeUsage/' + S.uid + '/' + k).once('value'); return s.exists() ? (s.val().count || 0) : 0; } catch (_) { return 0; } };
    const [d, w, m] = await Promise.all([get(keys.daily), get(keys.weekly), get(keys.monthly)]);
    const f = (used, lim) => lim === -1 ? used + '/∞' : used + '/' + lim;
    bar.textContent = '실시간 편집 가능: 일 ' + f(d, eff.daily) + ' · 주 ' + f(w, eff.weekly) + ' · 월 ' + f(m, eff.monthly) + ' · 세션 최대 ' + (eff.sessionMinutes === -1 ? '∞' : eff.sessionMinutes + '분');
  }

  function renderAll() {
    const info = renderTopStats();
    renderNoteList();
    renderInbox();
    updateModerationOverlay();
    $('#maintenanceBanner').hidden = !isMaint();
    if (isMaint()) $('#maintenanceText').textContent = S.settings.maintenanceMessage || '현재 긴급 점검(읽기 전용) 모드입니다. 관리자만 편집할 수 있어요.';
    renderNoticeBanner();
    const note = curNote();
    if (note) { if (S.editing || S.rt) renderEditor(); else renderViewer(); }
    else { $('#noteEmpty').hidden = false; $('#noteViewer').hidden = true; $('#noteEditor').hidden = true; }
  }

  function renderNoticeBanner() {
    const el = $('#noticeBanner'); if (!el) return;
    const txt = String(S.settings && S.settings.noticeBanner || '').trim();
    const on = !!(S.settings && S.settings.noticeBannerEnabled === true && txt);
    el.hidden = !on;
    if (on) $('#noticeBannerText').textContent = txt;
  }

  function isPinned(id) { return !!(S.ownIndex[id] && S.ownIndex[id].pinned === true); }
  function noteMatchesQuery(id, n, q) {
    if (!q) return true;
    const parts = [n.title || '', n.tag || '', n.label && n.label !== 'none' ? N.labelName(n.label) : '', n.ownerEmail || ''];
    Object.keys(n.sections || {}).forEach((k) => { const s = n.sections[k]; if (s && s.deleted !== true) parts.push(s.heading || '', s.body || ''); });
    Object.keys(n.links || {}).forEach((k) => { const l = n.links[k]; if (l && l.deleted !== true) parts.push(l.label || '', l.url || ''); });
    return parts.join(' ').toLowerCase().indexOf(q) >= 0;
  }
  function sortNoteIds(ids, mode) {
    const arr = ids.slice();
    const nt = (id) => S.notes[id] || {};
    if (mode === 'updated') arr.sort((a, b) => (nt(b).updatedAt || 0) - (nt(a).updatedAt || 0));
    else if (mode === 'created') arr.sort((a, b) => (nt(a).createdAt || 0) - (nt(b).createdAt || 0));
    else if (mode === 'title') arr.sort((a, b) => String(nt(a).title || '').localeCompare(String(nt(b).title || ''), 'ko'));
    else arr.sort((a, b) => ((isPinned(b) ? 1 : 0) - (isPinned(a) ? 1 : 0)) || ((nt(b).updatedAt || 0) - (nt(a).updatedAt || 0)));
    return arr;
  }
  function renderNoteList() {
    const info = renderTopStats();
    let ids = [];
    if (S.tab === 'mine') ids = info.mine;
    else if (S.tab === 'trash') ids = info.trash;
    else if (S.tab === 'shared') ids = info.shared;
    else ids = [];
    const q = String(($('#noteSearch') && $('#noteSearch').value) || '').trim().toLowerCase();
    const sortMode = ($('#noteSort') && $('#noteSort').value) || 'pinned';
    ids = sortNoteIds(ids.filter((id) => S.notes[id] && noteMatchesQuery(id, S.notes[id], q)), sortMode);
    if (S.tab === 'trash') {
      const valid = {}; ids.forEach((id) => { if (S.trashSel[id]) valid[id] = true; }); S.trashSel = valid;
    }
    // 휴지통 일괄 선택/복구는 '지금 목록에 보이는' 노트만 대상으로 한다 (검색 필터와 일치)
    S.trashVisibleIds = S.tab === 'trash' ? ids.slice() : [];
    renderTrashBulkBar();
    const list = $('#noteList');
    const empty = $('#noteListEmpty');
    if (!ids.length) { list.innerHTML = ''; empty.hidden = false; const p = empty.querySelector('p'); const h = empty.querySelector('h3');
      if (S.tab === 'trash') { h.textContent = '휴지통이 비어 있어요'; p.textContent = isAdmin() ? '삭제한 노트는 여기에서 복구할 수 있어요.' : '삭제한 노트는 여기에서 확인할 수 있어요. 복구는 관리자만 할 수 있어요.'; }
      else if (S.tab === 'shared') { h.textContent = '공유받은 노트가 없어요'; p.textContent = '관리자 승인과 상대 수락을 마친 노트가 여기에 표시돼요.'; }
      else if (q) { h.textContent = '검색 결과가 없어요'; p.textContent = '다른 검색어를 입력해 보세요.'; }
      else { h.textContent = '아직 노트가 없어요'; p.textContent = '‘＋ 새 노트’로 첫 노트를 만들어 보세요.'; }
      return; }
    empty.hidden = true;
    list.innerHTML = ids.map((id) => {
      const n = S.notes[id]; const active = id === S.currentNoteId;
      const secCount = Object.keys(n.sections || {}).filter((k) => n.sections[k].deleted !== true).length;
      const lnCount = Object.keys(n.links || {}).filter((k) => n.links[k].deleted !== true).length;
      const forced = S.inbox[id] && S.inbox[id].forced === true && n.ownerUid !== S.uid;
      const isShared = n.ownerUid !== S.uid;
      const d = S.drafts[id];
      const pinned = isPinned(id);
      const trashChk = (S.tab === 'trash' && isAdmin()) ? '<input type="checkbox" class="trash-chk" data-trash-chk="' + esc(id) + '"' + (S.trashSel[id] ? ' checked' : '') + ' aria-label="복구 선택">' : '';
      return '<div class="note-card' + (active ? ' active' : '') + '" data-note="' + esc(id) + '" role="button" tabindex="0">' +
        '<div class="note-card-top"><span class="note-card-title">' + esc(n.title || '제목 없는 노트') + '</span>' +
        '<span class="note-card-actions">' + trashChk +
        '<button type="button" class="note-pin-btn' + (pinned ? ' on' : '') + '" data-pin-note="' + esc(id) + '" title="' + (pinned ? '고정 해제' : '고정') + '" aria-label="' + (pinned ? '고정 해제' : '고정') + '">' + (pinned ? '📌' : '📍') + '</button></span></div>' +
        '<span class="note-card-meta">' +
          (pinned ? '<span class="badge badge-amber pin-badge">📌 고정</span>' : '') +
          N.labelChipHtml(n) +
          (isShared ? '<span class="badge badge-slate">공유받음</span>' : '') +
          (forced ? '<span class="badge badge-violet">강제 공유</span>' : '') +
          (n.singleMode === true ? '<span class="badge badge-slate">통으로 쓰기</span>' : '') +
          (n.locked ? '<span class="badge badge-red">🔒 잠김</span>' : '') +
          (d && d.active ? '<span class="badge badge-amber">실시간 편집 중</span>' : '') +
          '<span>섹션 ' + secCount + ' · 링크 ' + lnCount + '</span><span>' + esc(N.fmt(n.updatedAt)) + '</span>' +
        '</span></div>';
    }).join('');
  }
  function renderTrashBulkBar() {
    const bar = $('#trashBulkBar'); if (!bar) return;
    const onTrash = S.tab === 'trash';
    const notice = $('#trashAdminNotice'); if (notice) notice.hidden = !(onTrash && !isAdmin());
    // 휴지통 일괄 선택/복구는 관리자 전용 (일반 사용자·부관리자는 복구 불가)
    const on = onTrash && isAdmin();
    bar.hidden = !on;
    if (!on) return;
    const visible = (S.trashVisibleIds || []).filter((id) => S.notes[id] && S.notes[id].deleted === true && S.notes[id].ownerUid === S.uid);
    const sel = visible.filter((id) => S.trashSel[id]);
    $('#trashSelCount').textContent = sel.length + '개 선택';
    $('#trashSelectAll').checked = visible.length > 0 && sel.length === visible.length;
    $('#btnTrashBulkRestore').disabled = sel.length === 0;
  }

  function renderInbox() {
    const panel = $('#inboxPanel');
    const on = S.tab === 'inbox';
    panel.hidden = !on;
    if (!on) return;
    const ids = Object.keys(S.inbox).filter((id) => { const r = S.inbox[id] || {}; return r.status === 'pending_recipient' && r.deleted === false; });
    const list = $('#inboxList');
    if (!ids.length) { list.innerHTML = '<div class="empty-state"><h3>받은 공유 요청이 없어요</h3><p>관리자 승인을 통과한 요청이 도착하면 여기에 표시돼요.</p></div>'; return; }
    list.innerHTML = ids.map((id) => {
      const r = S.inbox[id];
      return '<div class="inbox-item" data-inbox="' + esc(id) + '">' +
        '<div class="inbox-main"><strong>' + esc(r.ownerEmail || r.ownerUid) + ' 님의 노트 공유 요청</strong>' +
        '<div class="share-badges" style="margin-top:6px">' + N.permBadges(r.perms) + '</div>' +
        '<p class="muted-note">' + esc(N.fmt(r.updatedAt || r.createdAt)) + ' · 관리자 승인 완료</p></div>' +
        '<div class="share-actions"><button class="btn-glass-success btn-sm" data-accept="' + esc(id) + '">수락</button>' +
        '<button class="btn-glass-danger btn-sm" data-decline="' + esc(id) + '">거절</button></div></div>';
    }).join('');
  }

  function renderViewer() {
    const id = S.currentNoteId; const note = S.notes[id];
    if (!note) return;
    $('#noteEmpty').hidden = true; $('#noteEditor').hidden = true; $('#noteViewer').hidden = false;
    const caps = noteCaps(id);
    const content = N.contentFromNote(note);
    $('#viewerTitle').textContent = note.title || '제목 없는 노트';
    $('#viewerOwnershipBadge').hidden = caps.isOwner;
    $('#viewerForcedBadge').hidden = !(caps.share && caps.share.forced === true && !caps.isOwner);
    $('#viewerLockedBadge').hidden = !note.locked;
    $('#viewerPublicBadge').hidden = !(note.publicSlug && String(note.publicSlug).length > 0);
    $('#viewerPinnedBadge').hidden = !isPinned(id);
    $('#viewerLabelChip').innerHTML = N.labelChipHtml(note);
    const d = S.drafts[id];
    const rtActive = !!(d && d.active === true);
    $('#viewerRtBadge').hidden = !rtActive;
    $('#viewerMeta').textContent = (caps.isOwner ? '내 노트' : '공유받은 노트 · 소유자 ' + (note.ownerEmail || note.ownerUid)) + ' · rev ' + note.revNumber + ' · 수정 ' + N.fmt(note.updatedAt);
    $('#viewerStats').textContent = N.statsLine(N.bodyTextOf(content));
    const interactive = caps.canEdit === true && note.deleted !== true && note.locked !== true && (!isMaint() || isAdmin());
    const bodyHtml = (text, sid) => S.mdPreview
      ? N.markdownLite(text, { sid: sid, interactive: interactive })
      : N.renderPlainBody(text, { sid: sid, interactive: interactive });
    let body;
    if (content.singleMode === true) {
      const act = N.activeSectionsOf(content);
      const s0 = act[0];
      body = s0
        ? '<div class="viewer-single-body" data-sid="' + esc(s0.id) + '">' + bodyHtml(s0.body || '', s0.id) + '</div>'
        : '<p class="muted-note">내용이 없어요. ‘편집’에서 본문을 적어 보세요.</p>';
    } else {
      body = content.sections.filter((s) => s.deleted !== true).map((s) =>
        '<div class="viewer-section" data-sid="' + esc(s.id) + '"><h3>' + esc(s.heading || '제목 없음') + '</h3>' + bodyHtml(s.body || '', s.id) + '</div>'
      ).join('') || '<p class="muted-note">표시할 섹션이 없어요.</p>';
    }
    $('#viewerSections').innerHTML = body;
    const links = content.links.filter((l) => l.deleted !== true);
    $('#viewerLinksWrap').hidden = links.length === 0;
    $('#btnCopyLinks').disabled = links.length === 0;
    $('#btnOpenAllLinks').hidden = links.length === 0;
    $('#viewerLinks').innerHTML = links.map((l) => {
      const safe = N.validLinkUrl(l.url);
      return '<a class="viewer-link" data-lid="' + esc(l.id) + '"' + (safe ? ' href="' + esc(l.url) + '" target="_blank" rel="noopener noreferrer"' : ' aria-disabled="true"') + '>' +
        '<span class="link-label">' + esc(l.label || l.url) + '</span><span class="link-url">' + esc(safe ? l.url : '잘못된 주소') + '</span></a>';
    }).join('');
    // 버튼
    const pinned = isPinned(id);
    $('#btnPinNote').textContent = pinned ? '📌 고정 해제' : '📌 고정';
    $('#btnPinNote').classList.toggle('on', pinned);
    $('#btnMdPreview').textContent = S.mdPreview ? '일반 보기' : '마크다운 미리보기';
    $('#btnMdPreview').classList.toggle('on', S.mdPreview);
    $('#btnFocusMode').textContent = S.focus ? '집중 읽기 종료' : '집중 읽기';
    $('#btnDuplicateNote').hidden = !((isAdmin() || N.myCap('createNote')) && (!isMaint() || isAdmin()));
    $('#btnEditNote').hidden = !caps.canEdit || note.deleted === true;
    $('#btnRealtimeStart').hidden = !caps.canRealtime || note.deleted === true || rtActive;
    $('#btnDeleteNote').hidden = !caps.canDelete || note.deleted === true;
    $('#btnRestoreNote').hidden = !(isAdmin() && caps.canDelete && note.deleted === true);
    const pwm = $('#viewerPrintWatermark'); if (pwm) pwm.classList.add('always-print');
    $('#btnAdminHistory').hidden = !isAdmin();
    $('#btnJoinRealtime').hidden = !(rtActive && caps.canRealtime);
    $('#viewerRtBanner').hidden = !(rtActive && !S.rt);
    let hint = '';
    if (!caps.isOwner) {
      const sh = caps.share;
      if (sh) {
        const p = sh.perms || {};
        if (!p.edit) hint = '보기 전용 권한으로 공유받은 노트예요.';
        else if (p.realtime && !p.delete) hint = '편집 · 실시간 편집 권한으로 공유받은 노트예요.';
      }
    }
    if (note.locked && !isAdmin()) hint = '관리자가 이 노트를 잠갔어요. 보기만 가능해요.';
    if (isMaint() && !isAdmin()) hint = '긴급 점검 모드 중이라 편집할 수 없어요.';
    if (note.deleted === true && !isAdmin()) hint = '휴지통의 노트는 관리자만 복구할 수 있어요.';
    $('#viewerPermHint').hidden = !hint; $('#viewerPermHint').textContent = hint;
    renderPresence();
    updateRealtimeUi();
    renderShareSection();
  }

  function presenceEntries(noteId) {
    const p = S.presence[noteId] || {};
    return Object.keys(p).filter((k) => p[k] && p[k].online === true).map((k) => Object.assign({ uid: k }, p[k]));
  }
  function updateRealtimeUi() {
    const id = S.currentNoteId; const note = id ? S.notes[id] : null; if (!note) return;
    const d = S.drafts[id]; const rtActive = !!(d && d.active === true);
    const caps = noteCaps(id);
    const rt = !!S.rt;
    const blocked = caps.rtSoloBlocked === true;
    const hiddenByState = note.locked === true || note.deleted === true;
    const inEditor = $('#btnRealtimeStartInEditor');
    if (inEditor) {
      inEditor.hidden = rt || !caps.canRealtime || hiddenByState;
      inEditor.disabled = !inEditor.hidden && blocked;
      inEditor.title = blocked ? RT_SOLO_MSG : '';
    }
    const soloEditor = $('#editorRtSoloNotice');
    if (soloEditor) soloEditor.hidden = !(blocked && !rt && caps.canRealtime && !hiddenByState && !$('#noteEditor').hidden);
    const joinBtn = $('#btnJoinRealtime'); if (joinBtn) joinBtn.hidden = !(rtActive && caps.canRealtime && !rt && note.locked !== true);
    const banner = $('#viewerRtBanner'); if (banner) banner.hidden = !(rtActive && !rt);
    const rtStart = $('#btnRealtimeStart');
    if (rtStart) {
      rtStart.hidden = !caps.canRealtime || rt || rtActive || hiddenByState;
      rtStart.disabled = !rtStart.hidden && blocked;
      rtStart.title = blocked ? RT_SOLO_MSG : '';
    }
    const soloView = $('#viewerRtSoloNotice');
    if (soloView) soloView.hidden = !(blocked && !rt && !rtActive && !hiddenByState && !$('#noteViewer').hidden);
    const rtBadge = $('#viewerRtBadge'); if (rtBadge) rtBadge.hidden = !rtActive;
    const tb = $('#rtToolbar'); if (tb) tb.hidden = !rt;
    updateRtCountdown();
    renderPresence();
  }
  function renderPresence() {
    const id = S.currentNoteId; if (!id) return;
    const html = presenceEntries(id).map((p) =>
      '<span class="presence-pill role-' + esc(p.role || 'user') + '"><span class="dot"></span>' + esc(p.email || p.uid) + ' · ' + esc(N.ROLE_LABEL[p.role] || p.role) + '</span>'
    ).join('');
    $('#viewerPresence').innerHTML = html;
    const rtp = $('#rtPresence'); if (rtp) rtp.innerHTML = html;
  }
  function renderShareSection() {
    const sec = $('#shareSection'); const id = S.currentNoteId;
    if (!sec || !id) return;
    const note = S.notes[id]; const caps = noteCaps(id);
    if (!note || !(caps.isOwner || caps.isAdmin)) { sec.hidden = true; return; }
    if (sec.dataset.open !== '1') { sec.hidden = true; return; }
    sec.hidden = false;
    $('#shareApprovalNote').textContent = (S.settings.autoApproveShare === true)
      ? '공유 자동 승인이 켜져 있어 요청 즉시 상대에게 전달돼요.'
      : '공유 요청은 관리자 승인 후 상대에게 전달돼요. ‘실시간’은 ‘편집’을 포함해요.';
    const shares = S.sharesByNote[id] || {};
    const rows = Object.keys(shares).map((tuid) => {
      const r = shares[tuid] || {};
      const active = r.deleted === false && r.status !== 'revoked';
      let changeNote = '';
      if (r.changeStatus === 'pending_admin' && r.pendingPerms) {
        changeNote = '<span class="change-req">권한 변경 요청: ' + esc(permShort(r.perms)) + ' → ' + esc(permShort(r.pendingPerms)) + ' · 관리자 승인 대기</span>';
      }
      const actions = [];
      if (active) {
        actions.push('<button class="btn-glass btn-xs" data-share-perm="' + esc(tuid) + '">권한 변경</button>');
        actions.push('<button class="btn-glass-danger btn-xs" data-share-revoke="' + esc(tuid) + '">해제</button>');
      } else if (r.deleted === true && r.status === 'revoked') {
        actions.push('<button class="btn-glass btn-xs" data-share-reinvite="' + esc(tuid) + '">재요청</button>');
      }
      return '<div class="share-row" data-share="' + esc(tuid) + '">' +
        '<div><div class="share-who">' + esc(tuid) + '</div><div class="share-badges">' + N.shareBadge(r) + ' ' + N.permBadges(r.perms) + (changeNote ? ' ' + changeNote : '') + '</div></div>' +
        '<div class="share-actions">' + actions.join('') + '</div></div>';
    }).join('');
    $('#shareList').innerHTML = rows || '<p class="muted-note">아직 공유한 사용자가 없어요.</p>';
  }
  /* ── 공유 모달: 공유(소유자/관리자) + 내보내기 4종을 한 창에서 ─────────── */
  function restoreShareSection() {
    const sec = $('#shareSection'); const home = $('#shareSectionHome');
    if (sec && home && sec.parentNode !== home) home.appendChild(sec);
    if (sec) { sec.dataset.open = '0'; sec.hidden = true; }
  }
  function closeShareModal() {
    const m = document.getElementById('noteModal');
    if (m && m.dataset && m.dataset.modal === 'share') N.closeModal();
  }
  function openShareModal() {
    const id = S.currentNoteId; const note = id ? S.notes[id] : null; if (!note) return;
    const caps = noteCaps(id);
    const canShare = !!(caps.isOwner || caps.isAdmin);
    const bd = N.openModal(
      '<div class="modal-head share-modal-head">' +
        '<div class="share-modal-title"><p class="eyebrow">SHARE &amp; EXPORT</p><h3>공유 · 내보내기</h3></div>' +
        '<button type="button" class="btn-glass btn-xs" id="btnShareClose" data-close>닫기</button>' +
      '</div>' +
      '<div class="share-modal-grid' + (canShare ? '' : ' single') + '" id="shareModalGrid">' +
        '<section class="share-modal-col" id="shareModalShareCol"' + (canShare ? '' : ' hidden') + '>' +
          '<div class="share-modal-col-head"><span class="share-modal-col-icon" aria-hidden="true">🔗</span><h4>공유</h4></div>' +
          '<div id="shareSectionMount"></div>' +
        '</section>' +
        '<section class="share-modal-col" id="shareModalExportCol">' +
          '<div class="share-modal-col-head"><span class="share-modal-col-icon" aria-hidden="true">📤</span><h4>내보내기</h4></div>' +
          '<div class="share-export-list">' +
            '<button type="button" class="share-export-btn" id="btnExportMd"><span class="se-icon" aria-hidden="true">📄</span><span class="se-text"><b>.md 내보내기</b><small>마크다운 파일로 저장</small></span></button>' +
            '<button type="button" class="share-export-btn" id="btnExportTxt"><span class="se-icon" aria-hidden="true">📝</span><span class="se-text"><b>.txt 내보내기</b><small>일반 텍스트 파일로 저장</small></span></button>' +
            '<button type="button" class="share-export-btn" id="btnCopyNote"><span class="se-icon" aria-hidden="true">📋</span><span class="se-text"><b>텍스트 복사</b><small>노트 본문을 클립보드에 복사</small></span></button>' +
            '<button type="button" class="share-export-btn" id="btnPrintNote"><span class="se-icon" aria-hidden="true">🖨️</span><span class="se-text"><b>인쇄 / PDF</b><small>인쇄하거나 PDF로 저장</small></span></button>' +
          '</div>' +
          '<p class="share-export-note">내보내기·복사·인쇄 결과 맨 아래에는 <b>JJY Memo · © 2026 Jeong Jae Yun. All rights reserved.</b> 워터마크가 항상 붙어요.</p>' +
        '</section>' +
      '</div>',
      { className: 'share-modal-panel' }
    );
    bd.dataset.modal = 'share';
    const sec = $('#shareSection'); const mount = $('#shareSectionMount');
    if (sec && mount) { sec.dataset.open = '1'; mount.appendChild(sec); }
    renderShareSection();
    if (canShare) subscribeSharesAll(id);
    const close = $('#btnShareClose'); if (close) close.addEventListener('click', closeShareModal);
    const bindExport = (sel, kind) => { const b = $(sel); if (b) b.addEventListener('click', () => { closeShareModal(); runExport(kind); }); };
    bindExport('#btnExportMd', 'md');
    bindExport('#btnExportTxt', 'txt');
    bindExport('#btnCopyNote', 'copy');
    bindExport('#btnPrintNote', 'print');
  }
  function permShort(p) {
    const x = p || {}; const out = ['보기']; if (x.edit) out.push('편집'); if (x.realtime) out.push('실시간'); if (x.delete) out.push('삭제'); return out.join('·');
  }

  /* ── 편집기 ──────────────────────────────────────────────────────────── */
  function editorHasFocus() { const ed = $('#noteEditor'); return !!(ed && ed.contains(document.activeElement) && /INPUT|TEXTAREA/.test(document.activeElement.tagName)); }

  function enterEditMode() {
    const note = curNote(); if (!note) return;
    closeShareModal();
    S.editContent = N.contentFromNote(note);
    S.editing = true; S.rt = null; S.editorPreview = false;
    renderEditor();
  }
  function renderEditor() {
    const note = curNote(); if (!note) return;
    const rtMode = !!S.rt;
    const c = rtMode ? S.rt.liveContent : S.editContent;
    if (!c) return;
    $('#noteEmpty').hidden = true; $('#noteViewer').hidden = true; $('#noteEditor').hidden = false;
    $('#rtToolbar').hidden = !rtMode;
    const single = c.singleMode === true;
    $('#editTitle').value = c.title || '';
    const selLb = $('#editLabel');
    if (selLb && !selLb.options.length) selLb.innerHTML = N.LABELS.map((l) => '<option value="' + esc(l.key) + '">' + esc(l.name) + '</option>').join('');
    if (selLb) selLb.value = (c.label && N.LABEL_KEYS.indexOf(c.label) >= 0) ? c.label : 'none';
    const tagEl = $('#editTag'); if (tagEl) tagEl.value = c.tag || '';
    const metaRow = $('#editorMetaRow'); if (metaRow) metaRow.hidden = rtMode;
    $('#btnEditorPreview').textContent = S.editorPreview ? '미리보기 닫기' : '미리보기';
    $('#btnEditorPreview').classList.toggle('on', S.editorPreview);
    const toggleBtn = $('#btnToggleSingleMode');
    if (toggleBtn) toggleBtn.textContent = single ? '섹션으로 구분하기' : '통으로 쓰기 (섹션 해제)';
    const secBlock = $('#editSectionsBlock'), singleBlock = $('#editSingleBlock');
    if (secBlock) secBlock.hidden = single;
    if (singleBlock) singleBlock.hidden = !single;
    if (single) {
      const ta = $('#editSingleBody'); if (ta) ta.value = N.singleBodyText(c);
      const host = $('#editSections'); if (host) host.innerHTML = '';
    } else {
      renderEditSections(c);
    }
    renderEditLinks(c);
    updateEditorStats();
    refreshEditorPreview();
    updateRealtimeUi();
  }
  function updateEditorStats() {
    const c = activeContent(); const el = $('#editStats'); if (!el) return;
    el.textContent = c ? N.statsLine(N.bodyTextOf(c)) : '0자 · 0단어 · 0줄';
  }
  function refreshEditorPreview() {
    const host = $('#editPreview'); if (!host) return;
    const c = activeContent();
    host.hidden = !(S.editorPreview && c);
    if (host.hidden || !c) return;
    const acts = N.activeSectionsOf(c);
    host.innerHTML = S.editorPreview ? (c.singleMode === true
      ? N.markdownLite(acts.length ? String(acts[0].body || '') : '', { interactive: false })
      : acts.map((s) => '<div class="edit-preview-sec"><h3>' + esc(s.heading || '제목 없음') + '</h3>' + N.markdownLite(s.body || '', { interactive: false }) + '</div>').join('') || '<p class="muted-note">표시할 섹션이 없어요.</p>') : '';
  }
  function toggleSingleMode() {
    const c = activeContent(); if (!c) return;
    const single = c.singleMode === true;
    if (!single) {
      const act = N.activeSectionsOf(c);
      const hasMultiple = act.length > 1 && act.some((s) => String(s.heading || '').trim() !== '' || String(s.body || '').trim() !== '');
      if (hasMultiple && typeof window.confirm === 'function') {
        if (!window.confirm('여러 섹션의 내용을 하나의 본문으로 합쳐요. 섹션 제목은 사라지고 본문만 이어 붙여져요. 계속할까요?')) return;
      }
      N.mergeSectionsToSingle(c, S.uid || 'guest');
      if (S.rt) touchLive();
      renderEditor();
      N.toast('통으로 쓰기 모드로 바꿨어요.', 'success');
    } else {
      N.splitSingleToSections(c);
      if (S.rt) touchLive();
      renderEditor();
      N.toast('섹션으로 구분하기 모드로 바꿨어요.', 'success');
    }
  }
  function renderEditSections(c) {
    const host = $('#editSections');
    host.innerHTML = (c.sections || []).map((s, i) =>
      '<div class="edit-section' + (s.deleted ? ' deleted' : '') + '" data-sid="' + esc(s.id) + '">' +
        '<div class="row-top"><input type="text" class="sec-heading" data-sid="' + esc(s.id) + '" placeholder="섹션 제목" value="' + esc(s.heading || '') + '" maxlength="200"' + (s.deleted ? ' disabled' : '') + '>' +
        '<div class="edit-row-actions">' +
          '<button type="button" class="btn-glass btn-xs" data-sec-up="' + esc(s.id) + '"' + (i === 0 || s.deleted ? ' disabled' : '') + '>↑</button>' +
          '<button type="button" class="btn-glass btn-xs" data-sec-down="' + esc(s.id) + '"' + (i === c.sections.length - 1 || s.deleted ? ' disabled' : '') + '>↓</button>' +
          '<button type="button" class="btn-glass' + (s.deleted ? '-success' : '-danger') + ' btn-xs" data-sec-del="' + esc(s.id) + '">' + (s.deleted ? '복구' : '삭제') + '</button>' +
        '</div></div>' +
        '<textarea class="sec-body" data-sid="' + esc(s.id) + '" placeholder="내용" maxlength="20000"' + (s.deleted ? ' disabled' : '') + '>' + esc(s.body || '') + '</textarea>' +
        (s.deleted ? '<span class="badge badge-red">삭제됨 (저장하면 반영)</span>' : '') +
      '</div>'
    ).join('') || '<p class="muted-note">섹션이 없어요. ‘＋ 섹션 추가’를 눌러 주세요.</p>';
  }
  function renderEditLinks(c) {
    const host = $('#editLinks');
    host.innerHTML = (c.links || []).map((l, i) => {
      const invalid = l.deleted ? false : !N.validLinkUrl(l.url);
      return '<div class="edit-link' + (l.deleted ? ' deleted' : '') + '" data-lid="' + esc(l.id) + '">' +
        '<div class="row-top"><input type="text" class="lnk-label" data-lid="' + esc(l.id) + '" placeholder="링크 이름" value="' + esc(l.label || '') + '" maxlength="120"' + (l.deleted ? ' disabled' : '') + '>' +
        '<div class="edit-row-actions">' +
          '<button type="button" class="btn-glass btn-xs" data-lnk-up="' + esc(l.id) + '"' + (i === 0 || l.deleted ? ' disabled' : '') + '>↑</button>' +
          '<button type="button" class="btn-glass btn-xs" data-lnk-down="' + esc(l.id) + '"' + (i === c.links.length - 1 || l.deleted ? ' disabled' : '') + '>↓</button>' +
          '<button type="button" class="btn-glass' + (l.deleted ? '-success' : '-danger') + ' btn-xs" data-lnk-del="' + esc(l.id) + '">' + (l.deleted ? '복구' : '삭제') + '</button>' +
        '</div></div>' +
        '<input type="url" class="lnk-url" data-lid="' + esc(l.id) + '" placeholder="https://example.com" value="' + esc(l.url || '') + '" maxlength="2048"' + (l.deleted ? ' disabled' : '') + '>' +
        '<span class="link-preview' + (invalid ? ' invalid' : '') + '" data-preview="' + esc(l.id) + '">' + (invalid ? '⚠ http:// 또는 https:// 로 시작하는 주소만 저장할 수 있어요.' : (l.url ? esc(l.url) : '')) + '</span>' +
        (l.deleted ? '<span class="badge badge-red">삭제됨 (저장하면 반영)</span>' : '') +
      '</div>';
    }).join('') || '<p class="muted-note">링크가 없어요. ‘＋ 링크 추가’를 눌러 주세요.</p>';
  }
  function activeContent() { return S.rt ? S.rt.liveContent : S.editContent; }
  function touchLive() { if (S.rt) scheduleLiveSync(); }
  function setEditMsg(msg) { const el = $('#editMsg'); if (!el) return; if (!msg) { el.hidden = true; el.textContent = ''; } else { el.hidden = false; el.textContent = msg; } }

  let liveTimer = null;
  function scheduleLiveSync() {
    if (!S.rt) return;
    if (liveTimer) clearTimeout(liveTimer);
    liveTimer = setTimeout(() => { liveTimer = null; pushLive().catch((e) => console.warn('[note] live sync', e && e.message)); }, 320);
  }
  async function pushLive() {
    if (!S.rt || S.rt.localEnding) return;
    const id = S.rt.noteId;
    const cur = S.drafts[id] || {};
    const parts = Object.assign({}, cur.participants || {});
    const prev = parts[S.uid] || {};
    parts[S.uid] = { email: S.email, role: S.role, joinedAt: prev.joinedAt || Date.now() };
    const snap = N.snapshotFromContent(S.rt.liveContent);
    await userRef('realtimeDrafts/' + id).update({ live: snap, liveUpdatedAt: N.SV(), liveUpdatedBy: S.uid, participants: parts });
  }

  /* ── 실시간 편집 ─────────────────────────────────────────────────────── */
  async function checkRealtimeQuota() {
    if (isAdmin()) return { ok: true };
    const eff = N.effectiveRealtimeLimits(S.settings, S.moderation, S.role);
    const keys = N.periodKeys();
    const labels = { daily: '일별', weekly: '주별', monthly: '월별' };
    for (const p of ['daily', 'weekly', 'monthly']) {
      const lim = eff[p];
      if (lim === -1) continue;
      let used = 0;
      try { const s = await userRef('realtimeUsage/' + S.uid + '/' + keys[p]).once('value'); used = s.exists() ? (s.val().count || 0) : 0; } catch (_) {}
      if (used >= lim) return { ok: false, message: labels[p] + ' 실시간 편집 한도를 모두 사용했어요 (' + used + '/' + lim + '). 다음 초기화 후 다시 시도해 주세요.' };
    }
    return { ok: true };
  }
  async function consumeRealtimeQuota() {
    if (isAdmin()) return;
    const keys = N.periodKeys();
    for (const p of ['daily', 'weekly', 'monthly']) {
      const key = keys[p];
      let cur = 0;
      try { const s = await userRef('realtimeUsage/' + S.uid + '/' + key).once('value'); cur = s.exists() ? (s.val().count || 0) : 0; } catch (_) {}
      try { await userRef('realtimeUsage/' + S.uid + '/' + key).set({ count: cur + 1, updatedAt: N.SV() }); } catch (e) { console.warn('[note] quota write', e && e.code); }
    }
  }
  async function writePresence(noteId, online) {
    try {
      await userRef('realtimePresence/' + noteId + '/' + S.uid).set({ online: online === true, email: S.email, role: S.role, displayName: (S.profile && S.profile.displayName) || '', lastSeen: N.SV() });
    } catch (e) { console.warn('[note] presence', e && e.code); }
  }
  function registerDisconnect(noteId) {
    try {
      userRef('realtimePresence/' + noteId + '/' + S.uid).onDisconnect().set({ online: false, email: S.email, role: S.role, displayName: (S.profile && S.profile.displayName) || '', lastSeen: N.SV() });
    } catch (_) {}
  }

  async function startRealtime() {
    const note = curNote(); if (!note) return;
    const id = S.currentNoteId;
    const caps = noteCaps(id);
    if (!caps.canRealtime) { N.toast('실시간 편집 권한이 없어요.', 'error'); return; }
    // 공개 링크 실시간 권한은 publicLinks/{slug} 를 읽어서 확인한다 (비동기)
    if (note.publicSlug) { try { await ensurePublicLink(String(note.publicSlug)); } catch (_) {} }
    if (!isAdmin() && !noteHasRtAccess(id)) { N.toast(RT_SOLO_MSG, 'error', 6000); return; }
    const d = S.drafts[id];
    if (d && d.active === true) { await joinRealtime(); return; }
    const q = await checkRealtimeQuota();
    if (!q.ok) { N.toast(q.message, 'error', 6000); return; }
    const eff = N.effectiveRealtimeLimits(S.settings, S.moderation, S.role);
    const maxDurationMs = eff.sessionMinutes === -1 ? 0 : eff.sessionMinutes * 60000;
    const expiresAt = maxDurationMs > 0 ? Date.now() + maxDurationMs : 0;
    const baseSnapshot = N.snapshotOfNote(note);
    const content = N.contentFromNote(note);
    const liveSnap = N.snapshotFromContent(content);
    const draft = {
      active: true, baseSnapshot: baseSnapshot, baseRevNumber: note.revNumber,
      startedBy: S.uid, startedByEmail: S.email, startedAt: N.SV(),
      live: liveSnap, liveUpdatedAt: N.SV(), liveUpdatedBy: S.uid,
      participants: { [S.uid]: { email: S.email, role: S.role, joinedAt: N.SV() } }
    };
    // 일반 사용자는 공유된 노트임을 증명하는 proofUid(수락된 협업자 UID)를 함께 쓴다. 관리자는 예외.
    if (!isAdmin()) {
      const proofUid = pickProofUid(id);
      if (proofUid) draft.proofUid = proofUid;
    }
    if (expiresAt > 0) { draft.maxDurationMs = maxDurationMs; draft.expiresAt = expiresAt; }
    try {
      await userRef('realtimeDrafts/' + id).set(draft);
    } catch (e) { N.toast('실시간 편집을 시작하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); return; }
    await consumeRealtimeQuota();
    await writePresence(id, true);
    registerDisconnect(id);
    N.logAccess('realtime.start', { noteId: id });
    N.logAdmin('realtime.join', { noteId: id, detail: '실시간 편집 시작' });
    subscribeDraft(id); subscribePresence(id);
    enterRtLocal({ noteId: id, baseSnapshot: baseSnapshot, baseRevNumber: note.revNumber, content: content, draft: draft, maxDurationMs: maxDurationMs, expiresAt: expiresAt });
  }
  async function joinRealtime() {
    const id = S.currentNoteId; const note = S.notes[id]; if (!note) return;
    const caps = noteCaps(id);
    if (!caps.canRealtime) { N.toast('실시간 편집 권한이 없어요.', 'error'); return; }
    const d = S.drafts[id];
    if (!d || d.active !== true) { N.toast('진행 중인 실시간 편집 세션이 없어요.', 'warn'); return; }
    const parts = Object.assign({}, d.participants || {});
    if (!parts[S.uid]) parts[S.uid] = { email: S.email, role: S.role, joinedAt: N.SV() };
    try {
      await userRef('realtimeDrafts/' + id).update({ liveUpdatedAt: N.SV(), liveUpdatedBy: S.uid, participants: parts });
      await writePresence(id, true);
      registerDisconnect(id);
      N.logAccess('realtime.start', { noteId: id });
      N.logAdmin('realtime.join', { noteId: id, detail: '실시간 편집 참여(참여자)' });
    } catch (e) { N.toast('실시간 편집에 참여하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); return; }
    subscribeDraft(id); subscribePresence(id);
    enterRtLocal({ noteId: id, baseSnapshot: d.baseSnapshot, baseRevNumber: d.baseRevNumber, content: N.contentFromSnapshot(d.live), draft: d, maxDurationMs: d.maxDurationMs || 0, expiresAt: d.expiresAt || 0 });
  }
  function enterRtLocal(opts) {
    S.rt = { noteId: opts.noteId, baseSnapshot: opts.baseSnapshot, baseRevNumber: opts.baseRevNumber, liveContent: opts.content, draft: opts.draft, maxDurationMs: opts.maxDurationMs || 0, expiresAt: opts.expiresAt || 0, localEnding: false };
    S.editing = true; S.editContent = null; setEditMsg('');
    renderEditor();
    if (S.rtTimer) clearInterval(S.rtTimer);
    S.rtTimer = setInterval(updateRtCountdown, 1000);
    updateRtCountdown();
  }
  function updateRtCountdown() {
    const chip = $('#rtCountdown'); if (!chip) return;
    if (!S.rt) { chip.hidden = true; return; }
    // DB 초안의 expiresAt 을 우선 사용(관리자/서버가 갱신한 만료 시각도 반영)
    const dd = S.drafts[S.rt.noteId];
    const exp = (dd && typeof dd.expiresAt === 'number' && dd.expiresAt > 0) ? dd.expiresAt : (S.rt.expiresAt || 0);
    if (!exp) { chip.hidden = false; chip.className = 'rt-chip'; chip.textContent = '⏱ 시간 제한 없음'; return; }
    const remain = exp - Date.now();
    chip.hidden = false;
    chip.className = 'rt-chip' + (remain <= 60000 ? ' warn' : '');
    chip.textContent = '⏱ 남은 시간 ' + N.fmtClock(Math.max(0, remain));
    if (remain <= 0 && !S.rt.localEnding) {
      endRealtime('time_limit');
    }
  }
  async function endRealtime(stopReason) {
    if (!S.rt || S.rt.localEnding) return;
    if (liveTimer) { clearTimeout(liveTimer); liveTimer = null; }
    const rt = S.rt; rt.localEnding = true;
    const id = rt.noteId;
    try {
      // 캐시에 미해석 센티널이 남아 있으면 서버 값으로 교체한 뒤 쓴다 (createdAt 불변)
      const note = Object.assign({}, await freshNoteBase(id, S.notes[id] || {}));
      const draftNow = Object.assign({}, S.drafts[id] || rt.draft || {});
      const content = rt.liveContent;
      const newNote = N.assertNoteWritable(Object.assign({}, note, {
        title: String(content.title || '').slice(0, 200),
        singleMode: content.singleMode === true,
        sections: N.sectionsMapForWrite(content.sections, note, S.uid),
        revNumber: (note.revNumber || rt.baseRevNumber || 0) + 1,
        updatedAt: N.SV(), updatedBy: S.uid, deleted: false
      }));
      const lm = N.linksMapForWrite(content.links, note, S.uid);
      if (Object.keys(lm).length) newNote.links = lm; else delete newNote.links;
      delete newNote.deletedAt; delete newNote.deletedBy;
      await userRef('notes/' + id).set(newNote);
      await syncNoteCache(id);
      const rev = newNote.revNumber;
      const parts = Object.assign({}, draftNow.participants || {});
      if (!parts[S.uid]) parts[S.uid] = { email: S.email, role: S.role, joinedAt: Date.now() };
      const hist = {
        revNumber: rev, editType: 'realtime', editorUid: S.uid, editorEmail: S.email, editorRole: S.role, createdAt: N.SV(),
        summary: stopReason === 'time_limit' ? '실시간 편집 (제한 시간 만료)' : '실시간 편집',
        before: rt.baseSnapshot, after: N.snapshotFromContent(content, { revNumber: rev }),
        startedBy: draftNow.startedBy || S.uid, startedByEmail: draftNow.startedByEmail || S.email, startedAt: draftNow.startedAt || Date.now(),
        endedBy: S.uid, endedByEmail: S.email, endedAt: N.SV(), participants: parts, stopReason: stopReason
      };
      await userRef('noteHistory/' + id + '/' + revKey(rev)).set(hist);
      await userRef('realtimeDrafts/' + id).update({ active: false, stopReason: stopReason, stoppedBy: S.uid, stoppedAt: N.SV(), endedBy: S.uid, endedByEmail: S.email, endedAt: N.SV() });
      await writePresence(id, false);
      N.logAdmin('note.realtime_end', { noteId: id, detail: '실시간 편집 종료(' + (N.STOP_REASON[stopReason] || stopReason) + ')' });
      N.logAccess('realtime.end', { noteId: id });
      if (stopReason === 'time_limit') N.toast('실시간 편집 제한 시간이 만료되어 현재 내용을 저장하고 종료했습니다.', 'warn', 7000);
      else N.toast('실시간 편집을 종료하고 기록을 저장했어요.', 'success');
    } catch (e) {
      N.toast('실시간 편집을 저장하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error');
      rt.localEnding = false; return;
    }
    cleanupRt();
  }
  function cleanupRt() {
    if (S.rtTimer) { clearInterval(S.rtTimer); S.rtTimer = null; }
    S.rt = null; S.editing = false; S.editContent = null;
    renderAll();
  }
  function handleAdminStop(d) {
    const rt = S.rt; if (!rt) return;
    rt.localEnding = true;
    if (S.rtTimer) { clearInterval(S.rtTimer); S.rtTimer = null; }
    const sr = d.stopReason;
    try { writePresence(rt.noteId, false); } catch (_) {}
    if (sr === 'admin_save_stop') N.toast('관리자가 실시간 편집 세션을 종료했습니다. 현재 내용이 저장되었습니다.', 'warn', 7000);
    else if (sr === 'admin_discard_stop') N.toast('관리자가 실시간 편집 세션을 종료했습니다. 저장되지 않은 변경 사항은 버려졌습니다.', 'warn', 7000);
    else N.toast('관리자가 실시간 편집 세션을 종료했습니다.', 'warn', 7000);
    const id = rt.noteId;
    S.rt = null; S.editing = false; S.editContent = null;
    userRef('notes/' + id).once('value').then((s) => { if (s.exists()) S.notes[id] = s.val(); renderAll(); }).catch(() => renderAll());
  }

  function revKey(rev) { return 'r' + rev + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); }

  /* ── 일반 저장 / 생성 / 삭제 / 복구 ─────────────────────────────────── */
  function validateContentForSave(c, allowEmptyLinks) {
    const title = String((c && c.title) || '').trim();
    const secs = (c && c.sections) || [];
    const activeSecs = secs.filter((s) => s.deleted !== true);
    if (activeSecs.length === 0) return { error: '최소 1개의 섹션이 필요해요.' };
    for (const l of ((c && c.links) || [])) {
      if (l.deleted !== true) {
        if (!N.validLinkUrl(l.url)) return { error: '링크 주소는 http:// 또는 https:// 로 시작해야 해요. (javascript:·data: 주소는 저장할 수 없어요)' };
      }
    }
    return { ok: true };
  }
  function buildNoteFromContent(note, c) {
    const newNote = Object.assign({}, note, {
      title: String(c.title || '').slice(0, 200) || '제목 없는 노트',
      singleMode: c.singleMode === true,
      sections: N.sectionsMap(c.sections),
      revNumber: (note.revNumber || 0) + 1,
      updatedAt: N.SV(), updatedBy: S.uid
    });
    const lm = N.linksMap(c.links);
    if (Object.keys(lm).length) newNote.links = lm; else delete newNote.links;
    N.applyLabelTag(newNote, c);
    // createdAt 에 미해석 ServerValue.TIMESTAMP 센티널이 남아 있으면 절대 내보내지 않는다
    return N.assertNoteWritable(newNote);
  }
  async function writeNoteContent(content, summary) {
    const id = S.currentNoteId; if (!S.notes[id]) return null;
    // 캐시에 미해석 센티널이 남아 있으면 서버 값으로 교체한 뒤 쓴다
    const note = await freshNoteBase(id, S.notes[id]);
    const newNote = buildNoteFromContent(note, content);
    const before = N.snapshotOfNote(note);
    await userRef('notes/' + id).set(newNote);
    const rev = newNote.revNumber;
    // 쓰기 직후 서버가 해석한 스냅샷(숫자 createdAt·updatedAt, 새 revNumber)을 즉시 캐시에 반영
    await syncNoteCache(id);
    await userRef('noteHistory/' + id + '/' + revKey(rev)).set({
      revNumber: rev, editType: 'normal', editorUid: S.uid, editorEmail: S.email, editorRole: S.role, createdAt: N.SV(),
      summary: summary, before: before, after: N.snapshotOfNote(newNote)
    });
    N.logAdmin('note.edit', { noteId: id, detail: summary + ' (rev ' + rev + ')' });
    return newNote;
  }
  async function saveEdit() {
    const id = S.currentNoteId; const note = S.notes[id]; if (!note || !S.editContent) return;
    const caps = noteCaps(id);
    if (!caps.canEdit) { N.toast('편집 권한이 없어요.', 'error'); return; }
    const v = validateContentForSave(S.editContent);
    if (v.error) { setEditMsg(v.error); N.toast(v.error, 'error'); return; }
    setEditMsg('');
    try {
      const newNote = await writeNoteContent(S.editContent, '제목/섹션/링크 수정');
      const rev = newNote.revNumber;
      N.toast('저장했어요. (rev ' + rev + ')', 'success');
      S.editing = false; S.editContent = null;
      renderAll();
    } catch (e) { N.toast('저장하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
  }
  function openTemplatePicker() {
    if (isMaint() && !isAdmin()) { N.toast('긴급 점검 모드 중에는 새 노트를 만들 수 없어요.', 'error'); return; }
    if (!isAdmin() && !N.myCap('createNote')) { N.toast('노트를 만들 권한이 없어요.', 'error'); return; }
    const lim = N.effectiveMaxNotes(S.settings, S.moderation, S.role);
    const count = ownedActiveCount();
    if (lim !== -1 && count >= lim) {
      if (S.pendingLimit) N.toast('이미 상향 요청을 보냈어요. 관리자 승인을 기다려 주세요.', 'warn');
      else openLimitRequestModal();
      return;
    }
    const cards = N.NOTE_TEMPLATES.map((t) =>
      '<button type="button" class="tpl-chip" data-tpl="' + esc(t.key) + '"><b>' + esc(t.label) + '</b><span>' + esc(t.desc) + '</span></button>'
    ).join('');
    N.openModal(
      '<div class="modal-head"><h3>빠른 노트 템플릿</h3><button class="btn-glass btn-xs" data-close>닫기</button></div>' +
      '<p class="muted-note" style="margin-top:0">템플릿을 고르면 구조가 미리 채워진 새 노트가 열려요. 나중에 자유롭게 고칠 수 있어요.</p>' +
      '<div class="tpl-grid" id="templatePicker">' + cards + '</div>'
    );
    const bd = $('#noteModal');
    bd.querySelector('[data-close]').addEventListener('click', N.closeModal);
    bd.addEventListener('click', (e) => {
      const b = e.target.closest ? e.target.closest('[data-tpl]') : null;
      if (!b) return;
      const key = b.dataset.tpl;
      N.closeModal();
      createNote(key);
    });
  }
  async function createNote(templateKey) {
    if (isMaint() && !isAdmin()) { N.toast('긴급 점검 모드 중에는 새 노트를 만들 수 없어요.', 'error'); return; }
    if (!isAdmin() && !N.myCap('createNote')) { N.toast('노트를 만들 권한이 없어요.', 'error'); return; }
    const lim = N.effectiveMaxNotes(S.settings, S.moderation, S.role);
    const count = ownedActiveCount();
    if (lim !== -1 && count >= lim) {
      if (S.pendingLimit) N.toast('이미 상향 요청을 보냈어요. 관리자 승인을 기다려 주세요.', 'warn');
      else openLimitRequestModal();
      return;
    }
    const tpl = N.NOTE_TEMPLATES.find((t) => t.key === templateKey) || N.NOTE_TEMPLATES[0];
    const id = N.newId('n');
    const sections = {};
    (tpl.sections || []).forEach((s, i) => { const sid = N.newId('s'); sections[sid] = { id: sid, heading: String(s.heading || '').slice(0, 200), body: String(s.body || '').slice(0, 20000), order: i, deleted: false }; });
    if (!Object.keys(sections).length) { const sid = N.newId('s'); sections[sid] = { id: sid, heading: '제목 없는 섹션', body: '', order: 0, deleted: false }; }
    const note = {
      ownerUid: S.uid, ownerEmail: S.email, title: tpl.title || '새 노트', singleMode: tpl.singleMode === true,
      sections: sections,
      revNumber: 1, createdAt: N.SV(), updatedAt: N.SV(), createdBy: S.uid, updatedBy: S.uid, deleted: false
    };
    try {
      await userRef('notes/' + id).set(note);
      await userRef('userNotes/' + S.uid + '/' + id).set({ active: true, deleted: false, updatedAt: N.SV() });
      await userRef('noteHistory/' + id + '/' + revKey(1)).set({
        revNumber: 1, editType: 'normal', editorUid: S.uid, editorEmail: S.email, editorRole: S.role, createdAt: N.SV(),
        summary: tpl.key === 'blank' ? '노트 생성' : ('노트 생성 (' + tpl.label + ')'), before: N.emptySnapshot(), after: N.snapshotOfNote(note)
      });
      N.logAdmin('note.create', { noteId: id, detail: '노트 생성 · 템플릿: ' + tpl.label });
      S.tab = 'mine'; syncTabButtons();
      subscribeNote(id);
      // 캐시에는 반드시 서버가 해석한 스냅샷(숫자 createdAt·updatedAt)을 넣는다.
      // N.SV() 센티널({".sv":"timestamp"})이 캐시에 남으면 바로 이어지는 첫 저장이
      // 불변 createdAt 규칙에 걸려 PERMISSION_DENIED 가 된다(2026-12-26 수정).
      const fresh = await readFreshNote(id);
      const cached = fresh || Object.assign({}, note);
      if (!fresh) { delete cached.createdAt; delete cached.updatedAt; } // 읽기 실패 시에도 센티널은 남기지 않는다
      S.currentNoteId = id; S.notes[id] = cached;
      S.mdPreview = false; S.editorPreview = false;
      enterEditMode();
      renderNoteList();
    } catch (e) { N.toast('노트를 만들지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
  }
  async function duplicateNote() {
    const srcId = S.currentNoteId; const src = S.notes[srcId]; if (!src) return;
    if (isMaint() && !isAdmin()) { N.toast('긴급 점검 모드 중에는 노트를 복제할 수 없어요.', 'error'); return; }
    if (!isAdmin() && !N.myCap('createNote')) { N.toast('노트를 만들 권한이 없어요.', 'error'); return; }
    const lim = N.effectiveMaxNotes(S.settings, S.moderation, S.role);
    const count = ownedActiveCount();
    if (lim !== -1 && count >= lim) { N.toast('노트 한도(' + count + ' / ' + lim + ')에 도달해 복제할 수 없어요. 한도를 먼저 늘려 주세요.', 'error', 6000); return; }
    const id = N.newId('n');
    const sections = {}; let i = 0;
    N.activeSectionsOf({ sections: N.normalizeSections(src.sections) }).forEach((s) => { const sid = N.newId('s'); sections[sid] = { id: sid, heading: String(s.heading || '').slice(0, 200), body: String(s.body || '').slice(0, 20000), order: i++, deleted: false }; });
    if (!Object.keys(sections).length) { const sid = N.newId('s'); sections[sid] = { id: sid, heading: '제목 없는 섹션', body: '', order: 0, deleted: false }; }
    const links = {}; let j = 0;
    N.normalizeLinks(src.links).filter((l) => l.deleted !== true).forEach((l) => { const lid = N.newId('l'); links[lid] = { id: lid, label: String(l.label || '').slice(0, 120), url: String(l.url || '').slice(0, 2048), order: j++, deleted: false }; });
    const title = (String(src.title || '제목 없는 노트') + ' (복사본)').slice(0, 200);
    const now = N.SV();
    const note = {
      ownerUid: S.uid, ownerEmail: S.email, title: title, singleMode: src.singleMode === true,
      sections: sections, revNumber: 1, createdAt: now, updatedAt: now, createdBy: S.uid, updatedBy: S.uid, deleted: false
    };
    if (Object.keys(links).length) note.links = links;
    if (src.label && src.label !== 'none' && N.LABEL_KEYS.indexOf(src.label) >= 0) note.label = src.label;
    if (src.tag) note.tag = String(src.tag).slice(0, 20);
    try {
      await userRef('notes/' + id).set(note);
      await userRef('userNotes/' + S.uid + '/' + id).set({ active: true, deleted: false, updatedAt: N.SV() });
      await userRef('noteHistory/' + id + '/' + revKey(1)).set({
        revNumber: 1, editType: 'normal', editorUid: S.uid, editorEmail: S.email, editorRole: S.role, createdAt: N.SV(),
        summary: '노트 복제', before: N.emptySnapshot(), after: N.snapshotOfNote(note)
      });
      N.logAdmin('note.create', { noteId: id, detail: '노트 복제 (원본 ' + srcId + ')' });
      S.tab = 'mine'; syncTabButtons();
      subscribeNote(id);
      // 생성과 동일: 서버가 해석한 스냅샷을 캐시에 넣어 첫 저장이 불변 createdAt 규칙에 걸리지 않게 한다
      const fresh = await readFreshNote(id);
      const cached = fresh || Object.assign({}, note);
      if (!fresh) { delete cached.createdAt; delete cached.updatedAt; }
      S.currentNoteId = id; S.notes[id] = cached;
      S.editing = false; S.editContent = null; S.mdPreview = false;
      renderAll();
      N.toast('노트를 복제했어요.', 'success');
    } catch (e) { N.toast('노트를 복제하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
  }
  async function togglePin(id) {
    if (!S.notes[id]) return;
    const cur = S.ownIndex[id];
    const pinned = !(cur && cur.pinned === true);
    const rec = cur ? Object.assign({}, cur, { pinned: pinned, updatedAt: N.SV() }) : { active: true, deleted: false, pinned: pinned, updatedAt: N.SV() };
    try {
      await userRef('userNotes/' + S.uid + '/' + id).set(rec);
      N.toast(pinned ? '노트를 고정했어요.' : '노트 고정을 해제했어요.', 'success', 2000);
    } catch (e) { N.toast('고정 상태를 저장하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
  }

  /* ── 체크리스트 토글 (뷰어) ──────────────────────────────────────── */
  async function onChecklistToggle(el) {
    const id = S.currentNoteId; const note = S.notes[id]; if (!note) return;
    const caps = noteCaps(id);
    if (!caps.canEdit || note.deleted === true || note.locked === true || (isMaint() && !isAdmin())) { renderViewer(); return; }
    const lineIdx = parseInt(el.dataset.line, 10);
    const sid = el.dataset.sid;
    const content = N.contentFromNote(note);
    const sec = content.sections.find((s) => s.id === sid && s.deleted !== true) || (content.singleMode === true ? N.activeSectionsOf(content)[0] : null);
    if (!sec || !Number.isInteger(lineIdx)) { renderViewer(); return; }
    sec.body = N.toggleChecklistLine(sec.body || '', lineIdx, el.checked === true);
    try {
      await writeNoteContent(content, '체크리스트 업데이트');
      N.toast(el.checked ? '체크했어요.' : '체크를 해제했어요.', 'success', 1800);
    } catch (e) { N.toast('체크리스트를 저장하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); renderViewer(); }
  }

  /* ── 내보내기 · 복사 · 인쇄 · 집중 모드 · 링크 도구 ──────────────── */
  function noteToMarkdown(note) {
    const c = N.contentFromNote(note);
    const acts = N.activeSectionsOf(c);
    const links = c.links.filter((l) => l.deleted !== true && N.validLinkUrl(l.url));
    let out = '# ' + (c.title || '제목 없는 노트') + '\n';
    if (c.singleMode === true) {
      out += '\n' + (acts.length ? String(acts[0].body || '') : '') + '\n';
    } else {
      acts.forEach((s) => { out += '\n## ' + (s.heading || '제목 없음') + '\n\n' + String(s.body || '') + '\n'; });
    }
    if (links.length) out += '\n## 링크\n\n' + links.map((l) => '- [' + (l.label || l.url) + '](' + l.url + ')').join('\n') + '\n';
    return out;
  }
  function noteToPlain(note) {
    const c = N.contentFromNote(note);
    const acts = N.activeSectionsOf(c);
    const links = c.links.filter((l) => l.deleted !== true && N.validLinkUrl(l.url));
    let out = (c.title || '제목 없는 노트') + '\n' + '─'.repeat(20) + '\n';
    if (c.singleMode === true) out += '\n' + (acts.length ? String(acts[0].body || '') : '') + '\n';
    else acts.forEach((s) => { out += '\n[' + (s.heading || '제목 없음') + ']\n' + String(s.body || '') + '\n'; });
    if (links.length) out += '\n[링크]\n' + links.map((l) => (l.label || l.url) + ': ' + l.url).join('\n') + '\n';
    return out;
  }
  function runExport(kind) {
    const note = curNote(); if (!note) return;
    if (kind === 'md' || kind === 'txt') {
      const base = N.safeFilename(note.title, 'note');
      const text = kind === 'md' ? noteToMarkdown(note) : noteToPlain(note);
      const ok = N.downloadText(base + '.' + kind, withExportWatermark(text), kind === 'md' ? 'text/markdown' : 'text/plain');
      if (ok) N.toast((kind === 'md' ? '.md' : '.txt') + ' 파일로 내보냈어요.', 'success'); else N.toast('내보내지 못했어요.', 'error');
      return;
    }
    if (kind === 'copy') {
      N.copyText(withExportWatermark(noteToPlain(note))).then((ok) => N.toast(ok ? '노트를 클립보드에 복사했어요.' : '복사하지 못했어요.', ok ? 'success' : 'error'));
      return;
    }
    if (kind === 'print') {
      const pwm = $('#viewerPrintWatermark'); if (pwm) pwm.classList.add('always-print');
      try { window.print(); } catch (_) {}
    }
  }
  function copyAllLinks() {
    const note = curNote(); if (!note) return;
    const links = N.normalizeLinks(note.links).filter((l) => l.deleted !== true && N.validLinkUrl(l.url));
    if (!links.length) return;
    const text = links.map((l) => (l.label || l.url) + ': ' + l.url).join('\n');
    N.copyText(text).then((ok) => N.toast(ok ? '링크 ' + links.length + '개를 클립보드에 복사했어요.' : '복사하지 못했어요.', ok ? 'success' : 'error'));
  }
  function openAllLinks() {
    const note = curNote(); if (!note) return;
    const links = N.normalizeLinks(note.links).filter((l) => l.deleted !== true && N.validLinkUrl(l.url));
    if (!links.length) return;
    if (links.length >= 5 && typeof window.confirm === 'function' && !window.confirm('링크 ' + links.length + '개를 모두 새 탭에서 열까요?')) return;
    links.forEach((l) => { try { window.open(l.url, '_blank', 'noopener,noreferrer'); } catch (_) {} });
    N.toast('링크 ' + links.length + '개를 새 탭에서 열었어요.', 'success');
  }
  function setFocusMode(on) {
    S.focus = on === true;
    document.body.classList.toggle('focus-mode', S.focus);
    const b = $('#btnFocusMode'); if (b) b.textContent = S.focus ? '집중 읽기 종료' : '집중 읽기';
  }
  function toggleMdPreview() {
    S.mdPreview = !S.mdPreview;
    if (!S.editing && !S.rt) renderViewer();
  }
  function toggleEditorPreview() {
    S.editorPreview = !S.editorPreview;
    const b = $('#btnEditorPreview'); if (b) { b.textContent = S.editorPreview ? '미리보기 닫기' : '미리보기'; b.classList.toggle('on', S.editorPreview); }
    refreshEditorPreview();
  }
  async function restoreTrashSelected() {
    if (!isAdmin()) { N.toast('휴지통의 노트는 관리자만 복구할 수 있어요.', 'warn'); return; }
    if (isMaint() && !isAdmin()) { N.toast('긴급 점검 모드 중에는 복구할 수 없어요.', 'error'); return; }
    const ids = Object.keys(S.trashSel).filter((id) => S.trashSel[id] && S.notes[id] && S.notes[id].deleted === true && S.notes[id].ownerUid === S.uid);
    if (!ids.length) { N.toast('복구할 노트를 선택해 주세요.', 'warn'); return; }
    const lim = N.effectiveMaxNotes(S.settings, S.moderation, S.role);
    const count = ownedActiveCount();
    if (lim !== -1 && count + ids.length > lim) { N.toast('노트 한도(' + count + ' / ' + lim + ')를 초과해 복구할 수 없어요. (선택 ' + ids.length + '개)', 'error', 6000); return; }
    let ok = 0;
    for (const id of ids) {
      const caps = noteCaps(id);
      if (!caps.canDelete) { N.toast('복구 권한이 없는 노트가 있어 건너뛰었어요.', 'warn'); continue; }
      const note = await freshNoteBase(id, S.notes[id]); if (!note) continue;
      const newNote = N.assertNoteWritable(Object.assign({}, note, { revNumber: (note.revNumber || 0) + 1, updatedAt: N.SV(), updatedBy: S.uid, deleted: false }));
      delete newNote.deletedAt; delete newNote.deletedBy;
      try {
        await userRef('notes/' + id).set(newNote);
        await syncNoteCache(id);
        await userRef('noteHistory/' + id + '/' + revKey(newNote.revNumber)).set({
          revNumber: newNote.revNumber, editType: 'normal', editorUid: S.uid, editorEmail: S.email, editorRole: S.role, createdAt: N.SV(),
          summary: '복구', before: N.snapshotOfNote(note), after: N.snapshotOfNote(newNote)
        });
        N.logAdmin('note.restore', { noteId: id, detail: '휴지통 일괄 복구' });
        delete S.trashSel[id]; ok++;
      } catch (e) { N.toast('일부 노트를 복구하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
    }
    if (ok) N.toast(ok + '개의 노트를 복구했어요.', 'success');
    renderAll();
  }
  async function setNoteDeleted(deleted) {
    const id = S.currentNoteId; const note = S.notes[id]; if (!note) return;
    if (deleted === false && !isAdmin()) { N.toast('휴지통의 노트는 관리자만 복구할 수 있어요.', 'warn'); return; }
    const caps = noteCaps(id);
    if (!caps.canDelete) { N.toast('삭제 권한이 없어요.', 'error'); return; }
    if (deleted === false) {
      const lim = N.effectiveMaxNotes(S.settings, S.moderation, S.role);
      const count = ownedActiveCount();
      if (lim !== -1 && count >= lim) { N.toast('노트 한도(' + count + ' / ' + lim + ')를 초과해 복구할 수 없어요. 한도를 먼저 늘려 주세요.', 'error', 6000); return; }
    }
    const base = await freshNoteBase(id, note);
    const newNote = N.assertNoteWritable(Object.assign({}, base, { revNumber: (base.revNumber || 0) + 1, updatedAt: N.SV(), updatedBy: S.uid, deleted: deleted }));
    if (deleted) { newNote.deletedAt = N.SV(); newNote.deletedBy = S.uid; } else { delete newNote.deletedAt; delete newNote.deletedBy; }
    const before = N.snapshotOfNote(base);
    try {
      await userRef('notes/' + id).set(newNote);
      await syncNoteCache(id);
      const rev = newNote.revNumber;
      await userRef('noteHistory/' + id + '/' + revKey(rev)).set({
        revNumber: rev, editType: 'normal', editorUid: S.uid, editorEmail: S.email, editorRole: S.role, createdAt: N.SV(),
        summary: deleted ? '소프트 삭제' : '복구', before: before, after: N.snapshotOfNote(newNote)
      });
      N.logAdmin(deleted ? 'note.delete' : 'note.restore', { noteId: id, detail: deleted ? '노트 휴지통 이동' : '노트 복구' });
      N.toast(deleted ? '휴지통으로 보냈어요.' : '노트를 복구했어요.', 'success');
      S.editing = false; S.rt = null;
      renderAll();
    } catch (e) { N.toast('처리하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
  }

  /* ── 한도 상향 요청 ──────────────────────────────────────────────────── */
  function openLimitRequestModal() {
    const lim = N.effectiveMaxNotes(S.settings, S.moderation, S.role);
    N.openModal(
      '<div class="modal-head"><h3>노트 개수 상향 요청</h3><button class="btn-glass btn-xs" data-close>닫기</button></div>' +
      '<form id="limitReqForm" class="stack-form">' +
      '<p class="muted-note" style="margin-top:0">현재 한도: <b>' + esc(lim) + '개</b> · 관리자가 승인하면 새 한도가 바로 적용돼요.</p>' +
      '<div class="field-group"><label for="limitReqValue">희망 최대 개수 (현재보다 크게, 최대 500)</label>' +
      '<input type="number" id="limitReqValue" min="' + (lim + 1) + '" max="500" value="' + Math.min(500, lim + 5) + '"></div>' +
      '<div class="field-group"><label for="limitReqReason">사유</label><textarea id="limitReqReason" maxlength="300" placeholder="노트를 더 많이 만들어야 하는 이유를 적어 주세요."></textarea></div>' +
      '<div class="status-message error" id="lrMsg" hidden></div>' +
      '<div class="modal-actions"><button type="submit" class="btn-glass-primary" id="btnLimitReqSubmit">요청 보내기</button></div></form>'
    );
    const bd = $('#noteModal');
    bd.querySelector('[data-close]').addEventListener('click', N.closeModal);
    $('#limitReqForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const val = parseInt($('#limitReqValue').value, 10);
      const reason = $('#limitReqReason').value.trim();
      const msg = $('#lrMsg');
      const fail = (t) => { msg.hidden = false; msg.textContent = t; };
      if (!Number.isInteger(val) || val <= lim) return fail('현재 한도(' + lim + ')보다 큰 숫자를 입력해 주세요.');
      if (val > 500) return fail('최대 500까지 요청할 수 있어요.');
      if (!reason) return fail('사유를 입력해 주세요.');
      const reqId = N.pushKey('limitRequests');
      const now = N.SV();
      const rec = { uid: S.uid, email: S.email, currentLimit: lim, requestedLimit: val, reason: reason.slice(0, 300), status: 'pending', createdAt: now, updatedAt: now, deleted: false };
      const multi = {};
      multi['limitRequests/' + reqId] = rec;
      multi['userLimitReqIndex/' + S.uid + '/' + reqId] = true;
      const lk = N.pushKey('adminLogs');
      multi['adminLogs/' + lk] = { event: 'limit.request', actorUid: S.uid, actorEmail: S.email, actorRole: S.role, ts: now, detail: '노트 한도 상향 요청: ' + lim + ' → ' + val, deleted: false };
      try {
        await userRef().update(multi);
        N.closeModal();
        N.toast('상향 요청을 보냈어요. 관리자 승인을 기다려 주세요.', 'success');
        await loadPendingLimitRequest();
      } catch (err) { fail('요청을 보내지 못했어요. (' + (err && err.code || 'ERR') + ')'); }
    });
  }

  /* ── 공유: 요청 / 수락 / 거절 / 해제 / 권한 변경 ─────────────────────── */
  async function openShareInviteSubmit(e) {
    e.preventDefault();
    const id = S.currentNoteId; const note = S.notes[id]; if (!note) return;
    const caps = noteCaps(id);
    if (!(caps.isOwner || caps.isAdmin)) return;
    const email = $('#shareEmail').value.trim();
    if (!N.EMAIL_RE.test(email)) { N.toast('올바른 이메일을 입력해 주세요.', 'error'); return; }
    const targetUid = await N.lookupEmail(email);
    if (!targetUid) { N.toast('가입된 사용자를 찾을 수 없어요. (이메일을 확인해 주세요)', 'error'); return; }
    if (targetUid === (caps.isAdmin ? note.ownerUid : S.uid) || targetUid === S.uid) { N.toast('본인에게는 공유할 수 없어요.', 'error'); return; }
    const edit = $('#permEdit').checked, realtime = $('#permRealtime').checked, del = $('#permDelete').checked;
    const perms = { view: true, edit: edit || realtime, realtime: realtime && (edit || realtime), delete: del };
    if (realtime) perms.edit = true;
    await doInvite(id, targetUid, email, perms);
  }
  async function doInvite(id, targetUid, email, perms) {
    const note = S.notes[id];
    const auto = S.settings.autoApproveShare === true;
    const prev = (S.sharesByNote[id] || {})[targetUid];
    const now = N.SV();
    const rec = {
      targetUid: targetUid, status: auto ? 'pending_recipient' : 'pending_admin', adminApproved: auto ? true : false, forced: false,
      perms: perms, invitedBy: S.uid, invitedByEmail: S.email,
      createdAt: prev ? prev.createdAt : now, updatedAt: now, deleted: false
    };
    if (auto) { rec.approvedBy = S.uid; rec.approvedByEmail = S.email; rec.approvedAt = now; }
    const inbox = { noteId: id, ownerUid: note.ownerUid, ownerEmail: note.ownerEmail || '', status: rec.status, adminApproved: rec.adminApproved, forced: false, perms: perms, invitedBy: S.uid, createdAt: rec.createdAt, updatedAt: now, deleted: false };
    const multi = {};
    multi['noteShares/' + id + '/' + targetUid] = rec;
    multi['userShareInbox/' + targetUid + '/' + id] = inbox;
    try {
      await userRef().update(multi);
      N.toast(auto ? '공유 요청을 보냈어요. 상대가 수락하면 공유돼요.' : '공유 요청을 보냈어요. 관리자 승인 후 상대에게 전달돼요.', 'success');
      $('#shareEmail').value = '';
    } catch (e) { N.toast('공유 요청을 보내지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
  }
  async function revokeShare(id, targetUid) {
    const rec = (S.sharesByNote[id] || {})[targetUid]; if (!rec) return;
    const now = N.SV();
    const upd = Object.assign({}, rec, { status: 'revoked', deleted: true, deletedAt: now, deletedBy: S.uid, revokedBy: S.uid, revokedByEmail: S.email, revokedAt: now, updatedAt: now });
    delete upd.forcedRevoke;
    const inbox = inboxFromShare(id, S.notes[id], upd, now);
    const multi = {}; multi['noteShares/' + id + '/' + targetUid] = upd; multi['userShareInbox/' + targetUid + '/' + id] = inbox;
    try {
      await userRef().update(multi);
      N.logAdmin('share.revoke', { noteId: id, targetUid: targetUid, detail: '공유 해제(소프트)' });
      N.toast('공유를 해제했어요.', 'success');
    } catch (e) { N.toast('공유를 해제하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
  }
  function inboxFromShare(id, note, share, updatedAtOverride) {
    return { noteId: id, ownerUid: note.ownerUid, ownerEmail: note.ownerEmail || '', status: share.status, adminApproved: share.adminApproved, forced: share.forced, perms: share.perms, invitedBy: share.invitedBy, createdAt: share.createdAt, updatedAt: updatedAtOverride || share.updatedAt, deleted: share.deleted };
  }
  async function openPermChangeModal(id, targetUid) {
    const rec = (S.sharesByNote[id] || {})[targetUid]; if (!rec) return;
    const p = rec.perms || {};
    N.openModal(
      '<div class="modal-head"><h3>공유 권한 변경 · ' + esc(targetUid) + '</h3><button class="btn-glass btn-xs" data-close>닫기</button></div>' +
      '<form id="sharePermForm" class="stack-form">' +
      '<div class="share-perms">' +
      '<label class="check"><input type="checkbox" id="pcView" checked disabled> 보기 (항상 켜짐)</label>' +
      '<label class="check"><input type="checkbox" id="pcEdit"' + (p.edit ? ' checked' : '') + '> 편집</label>' +
      '<label class="check"><input type="checkbox" id="pcRealtime"' + (p.realtime ? ' checked' : '') + '> 실시간 편집</label>' +
      '<label class="check"><input type="checkbox" id="pcDelete"' + (p.delete ? ' checked' : '') + '> 삭제</label></div>' +
      '<p class="muted-note" style="margin-top:0">' + (S.settings.autoApproveShareChanges === true ? '변경 자동 승인이 켜져 있어 바로 적용돼요.' : '권한 변경은 관리자 재승인 후 적용돼요. (승인 전까지 기존 권한 유지)') + '</p>' +
      '<div class="status-message error" id="pcMsg" hidden></div>' +
      '<div class="modal-actions"><button type="submit" class="btn-glass-primary">변경 요청</button></div></form>'
    );
    const bd = $('#noteModal');
    const backToShare = () => { N.closeModal(); openShareModal(); };
    bd.querySelector('[data-close]').addEventListener('click', backToShare);
    const rt = $('#pcRealtime'), ed = $('#pcEdit');
    rt.addEventListener('change', () => { if (rt.checked) ed.checked = true; });
    $('#sharePermForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const edit = ed.checked || rt.checked, realtime = rt.checked, del = $('#pcDelete').checked;
      const perms = { view: true, edit: edit, realtime: realtime, delete: del };
      const auto = S.settings.autoApproveShareChanges === true;
      const now = N.SV();
      try {
        if (auto) {
          const upd = Object.assign({}, rec, { perms: perms, autoApprovedChange: true, updatedAt: now });
          const inbox = inboxFromShare(id, S.notes[id], upd, now);
          const multi = {}; multi['noteShares/' + id + '/' + targetUid] = upd; multi['userShareInbox/' + targetUid + '/' + id] = inbox;
          await userRef().update(multi);
          N.logAdmin('share.perm_change_auto', { noteId: id, targetUid: targetUid, detail: '권한 변경 자동 승인: ' + permShort(perms) });
          N.toast('권한이 바로 변경되었어요.', 'success');
        } else {
          const upd = Object.assign({}, rec, { pendingPerms: perms, changeStatus: 'pending_admin', changeRequestedBy: S.uid, changeRequestedAt: now, updatedAt: now });
          delete upd.changeDecidedBy; delete upd.changeDecidedAt; delete upd.autoApprovedChange;
          await userRef('noteShares/' + id + '/' + targetUid).set(upd);
          N.logAdmin('share.perm_change_request', { noteId: id, targetUid: targetUid, detail: '권한 변경 요청: ' + permShort(rec.perms) + ' → ' + permShort(perms) });
          N.toast('권한 변경 요청을 보냈어요. 관리자 승인 후 적용돼요.', 'success');
        }
        backToShare();
      } catch (err) { const m = $('#pcMsg'); m.hidden = false; m.textContent = '변경하지 못했어요. (' + (err && err.code || 'ERR') + ')'; }
    });
  }
  async function respondInbox(noteId, accept) {
    try {
      const sSnap = await userRef('noteShares/' + noteId + '/' + S.uid).once('value');
      if (!sSnap.exists()) { N.toast('공유 요청을 찾을 수 없어요.', 'error'); return; }
      const rec = sSnap.val();
      if (rec.status !== 'pending_recipient' || rec.adminApproved !== true || rec.deleted !== false) { N.toast('이미 처리된 공유 요청이에요.', 'warn'); return; }
      const now = N.SV();
      let upd, inbox;
      const note = S.notes[noteId] || { ownerUid: rec.ownerUid || S.inbox[noteId].ownerUid, ownerEmail: S.inbox[noteId].ownerEmail || '' };
      if (accept) {
        upd = Object.assign({}, rec, { status: 'accepted', respondedAt: now, updatedAt: now });
        inbox = inboxFromShare(noteId, note, upd, now);
      } else {
        upd = Object.assign({}, rec, { status: 'declined', deleted: true, deletedAt: now, deletedBy: S.uid, respondedAt: now, updatedAt: now });
        inbox = inboxFromShare(noteId, note, upd, now);
        inbox.ownerEmail = inbox.ownerEmail || S.inbox[noteId].ownerEmail || '';
      }
      const multi = {}; multi['noteShares/' + noteId + '/' + S.uid] = upd; multi['userShareInbox/' + S.uid + '/' + noteId] = inbox;
      await userRef().update(multi);
      N.logAdmin(accept ? 'share.accept' : 'share.decline', { noteId: noteId, targetUid: S.uid, detail: accept ? '공유 수락' : '공유 거절' });
      if (accept) {
        N.toast('공유를 수락했어요. 이제 노트를 함께 편집할 수 있어요.', 'success');
        subscribeNote(noteId); subscribeMyShare(noteId);
        S.tab = 'shared'; syncTabButtons();
      } else N.toast('공유 요청을 거절했어요.', 'success');
      renderAll();
    } catch (e) { N.toast('처리하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
  }

  /* ── 차단/타임아웃 오버레이 ──────────────────────────────────────────── */
  function updateModerationOverlay() {
    const ov = $('#modOverlay'); if (!ov) return;
    if (!S.user || S.status !== 'workspace') { ov.hidden = true; return; }
    if (isAdmin()) { ov.hidden = true; return; }
    const um = N.evalModeration(S.moderation);
    const ipb = S.ipBlock && S.ipBlock.blocked ? S.ipBlock : null;
    const blk = um.blocked ? Object.assign({ source: 'uid' }, um) : ipb;
    if (!blk) { ov.hidden = true; if (S.blockTimer) { clearInterval(S.blockTimer); S.blockTimer = null; } return; }
    ov.hidden = false;
    $('#modOverlayIcon').textContent = blk.type === 'ban' ? '🚫' : '⏳';
    $('#modOverlayTitle').textContent = blk.type === 'ban' ? '계정 이용이 차단되었습니다' : '이용이 일시 제한되었습니다';
    $('#modOverlayReason').textContent = blk.reason ? ('사유: ' + blk.reason) : (blk.source === 'uid' ? '관리자에 의해 이용이 제한되었어요.' : '이 네트워크(IP)에서의 이용이 제한되었어요.');
    if (!S.blockTimer) S.blockTimer = setInterval(updateModerationOverlay, 1000);
    const rem = $('#modOverlayRemaining');
    if (blk.type === 'ban') rem.textContent = blk.until ? ('남은 시간: ' + N.dur(blk.until - Date.now())) : '영구 차단';
    else rem.textContent = '남은 시간: ' + N.dur(blk.until - Date.now());
    if (Date.now() >= blk.until && blk.type !== 'ban') { ov.hidden = true; }
  }

  /* ── 이벤트 바인딩 ───────────────────────────────────────────────────── */
  let eventsBound = false;
  function syncTabButtons() {
    $$('.workspace-tabs .tab-glass').forEach((b) => b.classList.toggle('active', b.dataset.wstab === S.tab));
  }
  function bindDom() {
    if (eventsBound) return; eventsBound = true;
    // 모달이 닫힐 때(배경 클릭·Esc·data-close·다른 모달 열기) 공유 섹션을 원래 자리로 되돌린다
    N.beforeModalClose = restoreShareSection;
    // 탭 (data-wstab 속성 부여)
    $$('.workspace-tabs .tab-glass').forEach((b) => {
      if (!b.dataset.wstab) {
        const t = b.textContent.trim();
        b.dataset.wstab = t.indexOf('내 노트') === 0 ? 'mine' : t.indexOf('공유받은') === 0 ? 'shared' : t.indexOf('받은 공유') === 0 ? 'inbox' : 'trash';
      }
      b.addEventListener('click', () => { S.tab = b.dataset.wstab; if (S.tab !== 'trash') S.trashSel = {}; syncTabButtons(); renderAll(); });
    });
    $('#authTabLogin').addEventListener('click', () => setAuthMode('login'));
    $('#authTabSignup').addEventListener('click', () => setAuthMode('signup'));
    $('#authForm').addEventListener('submit', onAuthSubmit);
    $('#btnLogout').addEventListener('click', async () => {
      try { if (S.user) await N.logAccess('auth.logout', { role: S.role }); } catch (_) {}
      try { await auth.signOut(); } catch (_) {}
    });
    $('#btnModLogout').addEventListener('click', () => { try { auth.signOut(); } catch (_) {} });
    $('#btnAdminPanel').addEventListener('click', () => { location.href = 'admin/'; });
    $('#btnNewNote').addEventListener('click', openTemplatePicker);
    $('#noteSearch').addEventListener('input', () => renderNoteList());
    $('#noteSort').addEventListener('change', () => renderNoteList());
    $('#btnTrashBulkRestore').addEventListener('click', restoreTrashSelected);
    $('#trashSelectAll').addEventListener('change', (e) => {
      if (S.tab !== 'trash') return;
      const ids = (S.trashVisibleIds || []).filter((id) => S.notes[id] && S.notes[id].ownerUid === S.uid && S.notes[id].deleted === true && S.ownIndex[id] && S.ownIndex[id].active !== false);
      if (e.target.checked) ids.forEach((id) => { S.trashSel[id] = true; }); else S.trashSel = {};
      renderNoteList();
    });
    $('#btnPinNote').addEventListener('click', () => { if (S.currentNoteId) togglePin(S.currentNoteId); });
    $('#btnMdPreview').addEventListener('click', toggleMdPreview);
    $('#btnFocusMode').addEventListener('click', () => setFocusMode(!S.focus));
    $('#btnDuplicateNote').addEventListener('click', duplicateNote);
    $('#btnCopyLinks').addEventListener('click', copyAllLinks);
    $('#btnOpenAllLinks').addEventListener('click', openAllLinks);
    $('#btnEditorPreview').addEventListener('click', toggleEditorPreview);
    document.addEventListener('change', (e) => {
      const el = e.target; if (!el || !el.classList) return;
      if (el.classList.contains('chk-toggle')) { onChecklistToggle(el); return; }
      if (el.classList.contains('trash-chk')) {
        if (el.checked) S.trashSel[el.dataset.trashChk] = true; else delete S.trashSel[el.dataset.trashChk];
        renderTrashBulkBar();
        return;
      }
      if (el.id === 'editLabel') { const c = activeContent(); if (c) { c.label = el.value; touchLive(); } return; }
    });
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
        if (S.editing && !S.rt && !$('#noteEditor').hidden) { e.preventDefault(); saveEdit(); }
        else if (S.rt) { e.preventDefault(); N.toast('실시간 편집은 자동 저장돼요.', 'warn', 1800); }
        return;
      }
      if (e.key === 'Escape') {
        if (document.getElementById('noteModal')) { N.closeModal(); return; }
        if (S.focus) { setFocusMode(false); return; }
        const sec = $('#shareSection');
        if (sec && sec.dataset.open === '1') { sec.dataset.open = '0'; renderShareSection(); }
      }
    });
    $('#btnRequestLimit').addEventListener('click', openLimitRequestModal);
    $('#btnEditNote').addEventListener('click', enterEditMode);
    $('#btnRealtimeStart').addEventListener('click', startRealtime);
    $('#btnJoinRealtime').addEventListener('click', joinRealtime);
    $('#btnRealtimeStartInEditor').addEventListener('click', startRealtime);
    $('#btnDeleteNote').addEventListener('click', () => setNoteDeleted(true));
    $('#btnRestoreNote').addEventListener('click', () => setNoteDeleted(false));
    $('#btnShareMenu').addEventListener('click', openShareModal);
    $('#shareInviteForm').addEventListener('submit', openShareInviteSubmit);
    $('#shareInviteForm').addEventListener('change', (e) => {
      if (e.target && e.target.id === 'permRealtime' && e.target.checked) $('#permEdit').checked = true;
    });
    $('#btnAddSection').addEventListener('click', () => {
      const c = activeContent(); if (!c) return;
      c.sections.push({ id: N.newId('s'), heading: '', body: '', deleted: false });
      if (S.rt) { renderEditSections(c); touchLive(); } else renderEditSections(c);
    });
    $('#btnAddLink').addEventListener('click', () => {
      const c = activeContent(); if (!c) return;
      c.links.push({ id: N.newId('l'), label: '', url: 'https://', deleted: false });
      renderEditLinks(c); if (S.rt) touchLive();
    });
    $('#btnSaveNote').addEventListener('click', saveEdit);
    $('#btnCancelEdit').addEventListener('click', () => { S.editing = false; S.editContent = null; setEditMsg(''); renderViewer(); });
    $('#btnToggleSingleMode').addEventListener('click', toggleSingleMode);
    $('#btnLoadingRetry').addEventListener('click', retryLoading);
    $('#btnLoadingLogout').addEventListener('click', async () => { try { await auth.signOut(); } catch (_) {} });
    $('#btnRtEnd').addEventListener('click', () => endRealtime('normal_end'));
    $('#btnAdminHistory').addEventListener('click', openAdminHistory);

    // 문서 위임 이벤트
    document.addEventListener('click', (e) => {
      if (e.target.closest && e.target.closest('input[type="checkbox"], .trash-chk, label.check')) return;
      const t = e.target.closest ? e.target.closest('[data-pin-note],[data-note],[data-accept],[data-decline],[data-sec-up],[data-sec-down],[data-sec-del],[data-lnk-up],[data-lnk-down],[data-lnk-del],[data-share-perm],[data-share-revoke],[data-share-reinvite]') : null;
      if (!t) return;
      if (t.dataset.pinNote) { togglePin(t.dataset.pinNote); return; }
      if (t.dataset.note) { openNote(t.dataset.note); return; }
      if (t.dataset.accept) { respondInbox(t.dataset.accept, true); return; }
      if (t.dataset.decline) { respondInbox(t.dataset.decline, false); return; }
      // 공유 패널 버튼(편집 중이 아니어도 동작해야 함)
      if (t.dataset.sharePerm) { openPermChangeModal(S.currentNoteId, t.dataset.sharePerm); return; }
      if (t.dataset.shareRevoke) { revokeShare(S.currentNoteId, t.dataset.shareRevoke); return; }
      if (t.dataset.shareReinvite) {
        const tid = t.dataset.shareReinvite; const prev = (S.sharesByNote[S.currentNoteId] || {})[tid];
        if (prev) doInvite(S.currentNoteId, tid, prev.invitedByEmail || '', prev.perms || { view: true, edit: true, realtime: false, delete: false });
        return;
      }
      const c = activeContent(); if (!c) return;
      const move = (arr, id, dir) => { const i = arr.findIndex((x) => x.id === id); if (i < 0) return; const j = i + dir; if (j < 0 || j >= arr.length) return; const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp; };
      if (t.dataset.secUp) { move(c.sections, t.dataset.secUp, -1); renderEditSections(c); touchLive(); }
      else if (t.dataset.secDown) { move(c.sections, t.dataset.secDown, 1); renderEditSections(c); touchLive(); }
      else if (t.dataset.secDel) { const s = c.sections.find((x) => x.id === t.dataset.secDel); if (s) { if (s.deleted) { delete s.deletedAt; delete s.deletedBy; s.deleted = false; } else { s.deleted = true; s.deletedAt = N.SV(); s.deletedBy = S.uid; } renderEditSections(c); touchLive(); } }
      else if (t.dataset.lnkUp) { move(c.links, t.dataset.lnkUp, -1); renderEditLinks(c); touchLive(); }
      else if (t.dataset.lnkDown) { move(c.links, t.dataset.lnkDown, 1); renderEditLinks(c); touchLive(); }
      else if (t.dataset.lnkDel) { const l = c.links.find((x) => x.id === t.dataset.lnkDel); if (l) { if (l.deleted) { delete l.deletedAt; delete l.deletedBy; l.deleted = false; } else { l.deleted = true; l.deletedAt = N.SV(); l.deletedBy = S.uid; } renderEditLinks(c); touchLive(); } }
    });
    document.addEventListener('input', (e) => {
      const c = activeContent(); if (!c) return;
      const el = e.target;
      if (el.id === 'editSingleBody') { N.setSingleBodyText(c, el.value); updateEditorStats(); refreshEditorPreview(); touchLive(); return; }
      if (el.id === 'editTitle') { c.title = el.value; touchLive(); return; }
      if (el.id === 'editTag') { c.tag = String(el.value || '').replace(/[<>]/g, '').slice(0, 20); touchLive(); return; }
      if (el.classList.contains('sec-heading')) { const s = c.sections.find((x) => x.id === el.dataset.sid); if (s) { s.heading = el.value; updateEditorStats(); refreshEditorPreview(); touchLive(); } return; }
      if (el.classList.contains('sec-body')) { const s = c.sections.find((x) => x.id === el.dataset.sid); if (s) { s.body = el.value; updateEditorStats(); refreshEditorPreview(); touchLive(); } return; }
      if (el.classList.contains('lnk-label')) { const l = c.links.find((x) => x.id === el.dataset.lid); if (l) { l.label = el.value; touchLive(); } return; }
      if (el.classList.contains('lnk-url')) {
        const l = c.links.find((x) => x.id === el.dataset.lid); if (l) { l.url = el.value; touchLive(); }
        const pv = document.querySelector('[data-preview="' + el.dataset.lid + '"]');
        if (pv) { const bad = !N.validLinkUrl(el.value); pv.className = 'link-preview' + (bad ? ' invalid' : ''); pv.textContent = bad ? '⚠ http:// 또는 https:// 로 시작하는 주소만 저장할 수 있어요.' : el.value; }
      }
    });
  }
  function openNote(id) {
    if (!S.notes[id]) return;
    if (S.rt) { N.toast('실시간 편집 중에는 다른 노트로 이동할 수 없어요.', 'warn'); return; }
    S.currentNoteId = id; S.editing = false; S.editContent = null; S.mdPreview = false; S.editorPreview = false;
    closeShareModal();
    $('#shareSection').dataset.open = '0';
    subscribeDraft(id); subscribePresence(id);
    const note = S.notes[id];
    if (note && (note.ownerUid === S.uid || isAdmin())) subscribeSharesAll(id);
    if (note && note.ownerUid !== S.uid) subscribeMyShare(id);
    if (note && note.publicSlug) ensurePublicLink(String(note.publicSlug)).then(() => { if (S.currentNoteId === id) { if (!S.editing && !S.rt) renderViewer(); else updateRealtimeUi(); } });
    renderAll();
    N.logAccess('note.open', { noteId: id });
  }
  async function openAdminHistory() {
    const id = S.currentNoteId; if (!id || !isAdmin()) return;
    let hist = {};
    try { const s = await userRef('noteHistory/' + id).once('value'); hist = s.exists() ? (s.val() || {}) : {}; } catch (e) { N.toast('편집 기록을 불러오지 못했어요.', 'error'); return; }
    const list = Object.values(hist).sort((a, b) => (a.revNumber || 0) - (b.revNumber || 0));
    N.openModal('<div class="modal-head"><h3>편집 기록 (' + list.length + '개)</h3><button class="btn-glass btn-xs" data-close>닫기</button></div>' +
      '<div class="history-timeline">' + (list.map((h) =>
        '<div class="history-item"><div><b>#' + h.revNumber + '</b> ' + (h.editType === 'realtime' ? '<span class="badge badge-violet">실시간 편집</span>' : '<span class="badge badge-indigo">일반 편집</span>') + ' <span class="badge badge-slate">' + esc(h.summary || '') + '</span></div>' +
        '<div class="muted-note" style="margin:4px 0 0">' + esc(h.editorEmail || h.editorUid) + ' · ' + esc(N.fmt(h.createdAt)) + '</div></div>'
      ).join('') || '<p class="muted-note">기록이 없어요.</p>') + '</div>', { wide: true });
    $('#noteModal').querySelector('[data-close]').addEventListener('click', N.closeModal);
  }

  /* 읽기 전용 진단 훅 — UI 스모크 테스트가 캐시된 노트 상태를 검사한다 (쓰기·동작 변경 없음) */
  window.NoteState = Object.assign(window.NoteState || {}, {
    peek: function (id) { const n = S.notes[id]; return n ? JSON.parse(JSON.stringify(n)) : null; }
  });

  document.addEventListener('DOMContentLoaded', init);
  if (document.readyState !== 'loading') init();
})();
