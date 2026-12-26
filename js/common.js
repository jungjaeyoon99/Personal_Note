/* ==========================================================================
   Personal Note — js/common.js
   공용: Firebase 초기화 · 설정 감지 · 권한 계산 · 접속/운영 로그 · IP 조회 ·
         제재 확인 · 노트 스냅샷/정규화 · 토스트/모달 · KST 쿼터 키
   ========================================================================== */
(function () {
  'use strict';
  const N = {};

  /* ── 상수 ────────────────────────────────────────────────────────────── */
  N.PERMS = [
    { key: 'createNote', label: '노트 만들기', desc: '새 노트를 만들 수 있어요.' },
    { key: 'editOwnNote', label: '내 노트 편집', desc: '자기가 만든 노트를 편집할 수 있어요.' },
    { key: 'deleteOwnNote', label: '내 노트 삭제(휴지통)', desc: '자기 노트를 휴지통(soft delete)으로 보내거나 복구할 수 있어요.' },
    { key: 'shareNote', label: '노트 공유 요청', desc: '다른 사용자에게 노트 공유를 요청할 수 있어요 (관리자 승인 필요).' },
    { key: 'realtimeEdit', label: '실시간 편집', desc: '실시간 협업 편집 세션을 열 수 있어요.' },
    { key: 'approveSignup', label: '회원가입 승인', desc: '대기 중인 일반 사용자 가입을 승인/거부할 수 있어요. (일반 사용자에게는 위임 불가)' },
    { key: 'viewAccessLogs', label: '접속 기록 보기', desc: '접속 기록(accessLogs)을 볼 수 있어요. (일반 사용자에게는 위임 불가)' },
    { key: 'viewAuditLogs', label: '운영 로그 보기', desc: '운영 기록(adminLogs)을 볼 수 있어요. (일반 사용자에게는 위임 불가)' },
    { key: 'timeoutUser', label: '이용 제한 (타임아웃)', desc: '일반 사용자에게 일시 이용 제한을 적용·해제할 수 있어요. (일반 사용자에게는 위임 불가)' },
    { key: 'banUser', label: '계정 차단 / 해제', desc: '일반 사용자 계정을 차단·차단 해제할 수 있어요. (일반 사용자에게는 위임 불가)' }
  ];
  N.PERM_KEYS = N.PERMS.map((p) => p.key);
  N.PERM_USER_NEVER = ['approveSignup', 'viewAccessLogs', 'viewAuditLogs', 'timeoutUser', 'banUser'];
  N.defaultPerms = function () {
    const mk = (fn) => { const o = {}; N.PERM_KEYS.forEach((k) => { o[k] = !!fn(k); }); return o; };
    return {
      admin: mk(() => true),
      subadmin: mk((k) => ['createNote', 'editOwnNote', 'deleteOwnNote', 'shareNote', 'realtimeEdit'].indexOf(k) >= 0),
      user: mk((k) => ['createNote', 'editOwnNote', 'deleteOwnNote', 'shareNote', 'realtimeEdit'].indexOf(k) >= 0)
    };
  };
  N.ROLE_LABEL = { admin: '관리자', subadmin: '부관리자', user: '일반 사용자', guest: '게스트' };
  N.ACCESS_EVENTS = {
    'auth.login': '로그인', 'auth.signup': '회원가입', 'auth.logout': '로그아웃',
    'page.open': '페이지 열기', 'note.open': '노트 열기', 'realtime.start': '실시간 편집 시작',
    'realtime.end': '실시간 편집 종료', 'admin.open': '관리자 패널 열기'
  };
  N.AUDIT_EVENTS = {
    'note.create': '노트 생성', 'note.edit': '노트 편집', 'note.realtime_end': '실시간 편집 종료(저장)',
    'note.delete': '노트 휴지통 이동', 'note.restore': '노트 복구', 'note.force_open': '강제 공유 노트 개설',
    'note.transfer_ownership': '소유권 이전', 'note.lock': '노트 잠금', 'note.unlock': '노트 잠금 해제',
    'note.kill_switch': '노트 공유 전체 강제 해제',
    'share.request': '공유 요청', 'share.admin_approve': '공유 요청 승인', 'share.admin_reject': '공유 요청 거절',
    'share.accept': '공유 수락', 'share.decline': '공유 거절', 'share.revoke': '공유 해제',
    'share.force': '강제 공유', 'share.force_revoke': '강제 공유 해제', 'share.perms_update': '공유 권한 변경',
    'share.perm_change_request': '공유 권한 변경 요청', 'share.perm_change_approve': '공유 권한 변경 승인',
    'share.perm_change_reject': '공유 권한 변경 거절', 'share.perm_change_auto': '공유 권한 자동 승인 변경',
    'signup.approve': '회원가입 승인', 'signup.reject': '회원가입 거절', 'signup.pending': '승인 대기로 되돌림',
    'signup.autoapprove_toggle': '회원가입 자동 승인 설정', 'share.autoapprove_toggle': '공유 자동 승인 설정',
    'signup.admin_self_approve': '관리자 본인 승인',
    'permission.update': '권한 관리 변경', 'perm.reauth_fail': '권한 변경 재인증 실패', 'settings.update': '설정 변경',
    'realtime.join': '실시간 편집 참여', 'realtime.force_stop': '실시간 편집 강제 중지',
    'moderation.timeout_set': 'UID 타임아웃 적용', 'moderation.timeout_clear': 'UID 타임아웃 해제',
    'moderation.ban_set': 'UID 차단', 'moderation.ban_clear': 'UID 차단 해제',
    'ipban.ban_set': 'IP 차단', 'ipban.ban_clear': 'IP 차단 해제',
    'ipban.timeout_set': 'IP 타임아웃', 'ipban.timeout_clear': 'IP 타임아웃 해제',
    'user.limit_override': '개별 노트 한도 변경', 'user.memo_update': '관리자 메모 변경',
    'maintenance.toggle': '점검 모드 전환', 'admin.export_accounts_csv': '전체 계정 CSV 내보내기',
    'limit.request': '노트 한도 상향 요청', 'limit.approve': '노트 한도 상향 승인', 'limit.reject': '노트 한도 상향 거절',
    'admin.bulk_limit_update': '노트 한도 일괄 편집', 'admin.bulk_rt_limit_update': '실시간 한도 일괄 편집',
    'publiclink.create': '외부 공개 링크 생성', 'publiclink.update': '외부 공개 링크 변경', 'publiclink.revoke': '외부 공개 링크 해제',
    'admin.reauth_fail': '관리자 재인증 실패', 'admin.export_json': '전체 JSON 백업 내보내기',
    'admin.export_access_csv': '접속 기록 CSV 내보내기', 'admin.export_logs_csv': '운영 로그 CSV 내보내기',
    'admin.bulk_lock': '노트 일괄 잠금', 'admin.bulk_unlock': '노트 일괄 잠금 해제',
    'admin.bulk_trash': '노트 일괄 휴지통 이동', 'admin.bulk_restore': '노트 일괄 복구'
  };
  N.LABELS = [
    { key: 'none', name: '없음' }, { key: 'indigo', name: '인디고' }, { key: 'emerald', name: '에메랄드' },
    { key: 'amber', name: '앰버' }, { key: 'rose', name: '로즈' }, { key: 'sky', name: '스카이' }
  ];
  N.LABEL_KEYS = N.LABELS.map((l) => l.key);
  N.labelName = function (key) { const f = N.LABELS.find((l) => l.key === key); return f ? f.name : '없음'; };
  N.labelChipHtml = function (note) {
    if (!note) return '';
    const lb = (note.label && note.label !== 'none' && N.LABEL_KEYS.indexOf(note.label) >= 0) ? note.label : '';
    const tag = String(note.tag || '').trim();
    if (!lb && !tag) return '';
    return '<span class="label-chip label-' + N.esc(lb || 'none') + '">' + (lb ? '<span class="label-dot"></span>' : '') + N.esc(tag || N.labelName(lb)) + '</span>';
  };
  N.STOP_REASON = { normal_end: '정상 종료', admin_save_stop: '관리자 저장 후 중지', admin_discard_stop: '관리자 저장 없이 중지', time_limit: '제한 시간 만료' };
  N.SHARE_STATUS = {
    pending_admin: '관리자 승인 대기', pending_recipient: '상대 수락 대기', accepted: '수락됨',
    declined: '상대 거절', admin_rejected: '관리자 거절', revoked: '해제됨'
  };
  N.SUGGESTED_SLUG_RE = /^[a-zA-Z0-9_-]{3,40}$/;
  N.EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

  /* ── 작은 유틸 ───────────────────────────────────────────────────────── */
  N.$ = (sel, root) => (root || document).querySelector(sel);
  N.$$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  N.esc = function (s) {
    return String(s === undefined || s === null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  };
  N.newId = function (prefix) {
    return (prefix || 'x') + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  };
  N.pushKey = function (path) {
    try { return firebase.database().ref(path).push().key; } catch (_) { return N.newId('k'); }
  };
  N.fmt = function (ts, withTime) {
    if (!ts) return '-';
    try {
      const d = new Date(ts);
      const p = (n) => String(n).padStart(2, '0');
      return d.getFullYear() + '.' + p(d.getMonth() + 1) + '.' + p(d.getDate()) + (withTime === false ? '' : ' ' + p(d.getHours()) + ':' + p(d.getMinutes()));
    } catch (_) { return '-'; }
  };
  N.fmtClock = function (ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(s / 60), r = s % 60;
    return String(m).padStart(2, '0') + ':' + String(r).padStart(2, '0');
  };
  N.dur = function (ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return s + '초';
    const m = Math.floor(s / 60);
    if (m < 60) return m + '분' + (s % 60 ? ' ' + (s % 60) + '초' : '');
    const h = Math.floor(m / 60);
    if (h < 24) return h + '시간' + (m % 60 ? ' ' + (m % 60) + '분' : '');
    return Math.floor(h / 24) + '일' + (h % 24 ? ' ' + (h % 24) + '시간' : '');
  };
  N.encodeEmailKey = function (email) {
    return String(email || '').trim().toLowerCase().replace(/\./g, ',');
  };
  N.encodeIpKey = function (ip) {
    const s = String(ip || '').trim().toLowerCase();
    if (!s) return '';
    if (s.indexOf(':') >= 0) {
      const key = 'ip6_' + s.replace(/:/g, '_').replace(/[^a-z0-9_-]/g, '_');
      return key.slice(0, 60);
    }
    const key = 'ip4_' + s.replace(/\./g, '_').replace(/[^a-z0-9_-]/g, '_');
    return key.slice(0, 60);
  };

  /* ── Firebase 설정 감지 + 초기화 ─────────────────────────────────────── */
  N.detectConfig = function () {
    let cfg = null;
    if (window.NOTE_FIREBASE_CONFIG && typeof window.NOTE_FIREBASE_CONFIG === 'object') cfg = window.NOTE_FIREBASE_CONFIG;
    else if (window.FIREBASE_CONFIG && typeof window.FIREBASE_CONFIG === 'object') cfg = window.FIREBASE_CONFIG;
    else {
      try { if (typeof firebaseConfig !== 'undefined' && firebaseConfig && typeof firebaseConfig === 'object') cfg = firebaseConfig; } catch (_) {}
    }
    if (!cfg) return null;
    if (typeof cfg.databaseURL !== 'string' || !cfg.databaseURL) return null;
    const apiKey = String(cfg.apiKey || '');
    if (!apiKey || /YOUR_/.test(apiKey) || /YOUR_PROJECT/.test(String(cfg.databaseURL || ''))) return null;
    return cfg;
  };
  N.initFirebase = function () {
    const cfg = N.detectConfig();
    if (!cfg) return false;
    if (typeof firebase === 'undefined') return false;
    try {
      if (!firebase.apps || !firebase.apps.length) firebase.initializeApp(cfg);
    } catch (e) { console.warn('[note] init error', e && e.message); return false; }
    return true;
  };
  N.db = function () { return firebase.database(); };
  N.SV = function () { return firebase.database.ServerValue.TIMESTAMP; };
  N.escapeDbKey = function (s) { return String(s).replace(/[.#$\[\]\/]/g, '_'); };

  /* ── 텔레메트리 / IP ─────────────────────────────────────────────────── */
  N.screenInfo = function () {
    const sw = (window.screen && screen.width) || 0, sh = (window.screen && screen.height) || 0;
    const dpr = window.devicePixelRatio || 1;
    return {
      screenW: Math.round(sw), screenH: Math.round(sh),
      aspect: sh ? (sw / sh).toFixed(2) : '0.00',
      dpr: Math.round(dpr * 100) / 100,
      ua: String(navigator.userAgent || '').slice(0, 500)
    };
  };
  let ipPromise = null;
  N.getIp = function () {
    if (ipPromise) return ipPromise;
    ipPromise = new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (!done) { done = true; resolve(v || ''); } };
      const timer = setTimeout(() => finish(''), 2500);
      try {
        fetch('https://api.ipify.org?format=json', { cache: 'no-store' })
          .then((r) => r.json())
          .then((j) => { clearTimeout(timer); finish((j && j.ip) || ''); })
          .catch(() => { clearTimeout(timer); finish(''); });
      } catch (_) { clearTimeout(timer); finish(''); }
    });
    return ipPromise;
  };

  /* ── 접속 기록 / 운영 로그 ───────────────────────────────────────────── */
  N.logAccess = async function (event, extra) {
    try {
      const user = firebase.auth().currentUser;
      if (!user) return;
      const role = (extra && extra.role) || N.ctx.role || 'user';
      const ip = await N.getIp();
      const si = N.screenInfo();
      const key = N.pushKey('accessLogs');
      const rec = {
        event: event, uid: user.uid, email: user.email || '', role: role,
        path: String((extra && extra.path) || (location.pathname + location.search)).slice(0, 200),
        ts: N.SV(), screenW: si.screenW, screenH: si.screenH, aspect: si.aspect, dpr: si.dpr,
        ua: si.ua, ip: ip || '', deleted: false
      };
      if (extra && extra.noteId) rec.noteId = String(extra.noteId).slice(0, 64);
      await N.db().ref('accessLogs/' + key).set(rec);
    } catch (e) { console.warn('[note] access log skipped:', e && e.code ? e.code : (e && e.message)); }
  };
  N.logAdmin = async function (event, opts) {
    try {
      const user = firebase.auth().currentUser;
      if (!user) return;
      const o = opts || {};
      const key = N.pushKey('adminLogs');
      const rec = {
        event: event, actorUid: user.uid, actorEmail: user.email || '',
        actorRole: N.ctx.role || 'user', ts: N.SV(), detail: String(o.detail || '').slice(0, 500), deleted: false
      };
      if (o.targetUid) rec.targetUid = String(o.targetUid).slice(0, 64);
      if (o.targetEmail) rec.targetEmail = String(o.targetEmail).slice(0, 160);
      if (o.noteId) rec.noteId = String(o.noteId).slice(0, 64);
      if (o.reauthenticated !== undefined) rec.reauthenticated = !!o.reauthenticated;
      if (o.selfApproved === true) rec.selfApproved = true;
      await N.db().ref('adminLogs/' + key).set(rec);
    } catch (e) { console.warn('[note] admin log skipped:', e && e.code ? e.code : (e && e.message)); }
  };

  /* ── 컨텍스트 / 권한 ─────────────────────────────────────────────────── */
  N.ctx = { uid: '', email: '', role: 'user', perms: null, profile: null, settings: {}, moderation: {} };
  N.hasPerm = function (perms, role, key) {
    if (role === 'admin') return true;
    const r = role === 'subadmin' ? 'subadmin' : 'user';
    if (!perms || !perms[r]) return false;
    return perms[r][key] === true;
  };
  N.myCap = function (key) { return N.hasPerm(N.ctx.perms, N.ctx.role, key); };
  N.effectiveMaxNotes = function (settings, moderation, role) {
    if (role === 'admin') return -1; // 무제한
    const ov = moderation && typeof moderation.maxNotesOverride === 'number' ? moderation.maxNotesOverride : -1;
    if (ov >= 0) return ov;
    const g = settings && typeof settings.maxNotesPerUser === 'number' ? settings.maxNotesPerUser : 10;
    return g;
  };
  N.effectiveRealtimeLimits = function (settings, moderation, role) {
    if (role === 'admin') return { daily: -1, weekly: -1, monthly: -1, sessionMinutes: -1 };
    const g = (settings && settings.realtimeLimits) || {};
    const o = (moderation && moderation.realtimeLimitsOverride) || {};
    const pick = (k, def) => {
      if (typeof o[k] === 'number' && o[k] !== -1) return o[k];
      if (typeof g[k] === 'number') return g[k];
      return def;
    };
    return { daily: pick('daily', -1), weekly: pick('weekly', -1), monthly: pick('monthly', -1), sessionMinutes: pick('sessionMinutes', 30) };
  };
  N.kstNow = function (d) {
    const t = d ? new Date(d) : new Date();
    return new Date(t.getTime() + 9 * 3600 * 1000); // UTC+9 shifted UTC fields
  };
  N.kstDayKey = function (d) {
    const k = N.kstNow(d);
    const p = (n) => String(n).padStart(2, '0');
    return k.getUTCFullYear() + '-' + p(k.getUTCMonth() + 1) + '-' + p(k.getUTCDate());
  };
  N.periodKeys = function (d) {
    const k = N.kstNow(d);
    const y = k.getUTCFullYear(), m = k.getUTCMonth() + 1, day = k.getUTCDate();
    const p = (n) => String(n).padStart(2, '0');
    // ISO week (UTC-shifted KST date)
    const tmp = new Date(Date.UTC(y, m - 1, day));
    const dow = tmp.getUTCDay() || 7;
    tmp.setUTCDate(tmp.getUTCDate() + 4 - dow);
    const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
    const week = Math.ceil((((tmp - yearStart) / 86400000) + 1) / 7);
    return {
      daily: 'd_' + y + p(m) + p(day),
      weekly: 'w_' + tmp.getUTCFullYear() + 'W' + p(week),
      monthly: 'm_' + y + p(m)
    };
  };

  /* ── 제재 확인 ───────────────────────────────────────────────────────── */
  N.readModeration = async function (uid) {
    const out = { banned: false, banReason: '', banUntil: 0, timeoutUntil: 0, timeoutReason: '', maxNotesOverride: null, realtimeLimitsOverride: null };
    const fields = ['banned', 'banReason', 'banUntil', 'timeoutUntil', 'timeoutReason', 'maxNotesOverride', 'realtimeLimitsOverride'];
    await Promise.all(fields.map(async (f) => {
      try {
        const s = await N.db().ref('userModeration/' + uid + '/' + f).once('value');
        if (s.exists()) out[f] = s.val();
      } catch (_) {}
    }));
    return out;
  };
  N.evalModeration = function (mod, now) {
    const t = now || Date.now();
    const m = mod || {};
    if (m.banned === true) {
      const until = typeof m.banUntil === 'number' ? m.banUntil : 0;
      if (until === 0 || until > t) return { blocked: true, type: 'ban', reason: m.banReason || '', until: until || 0 };
    }
    if (typeof m.timeoutUntil === 'number' && m.timeoutUntil > t) {
      return { blocked: true, type: 'timeout', reason: m.timeoutReason || '', until: m.timeoutUntil };
    }
    return { blocked: false };
  };
  N.evalIpBan = function (rec, now) {
    const t = now || Date.now();
    if (!rec) return { blocked: false };
    const active = rec.deleted !== true;
    if (!active) return { blocked: false };
    if (rec.banned === true) {
      const until = typeof rec.banUntil === 'number' ? rec.banUntil : 0;
      if (until === 0 || until > t) return { blocked: true, type: 'ban', reason: rec.banReason || '', until: until || 0 };
    }
    if (typeof rec.timeoutUntil === 'number' && rec.timeoutUntil > t) {
      return { blocked: true, type: 'timeout', reason: rec.timeoutReason || '', until: rec.timeoutUntil };
    }
    return { blocked: false };
  };
  N.checkIpBan = async function () {
    try {
      const ip = await N.getIp();
      if (!ip) return { blocked: false };
      const key = N.encodeIpKey(ip);
      if (!key) return { blocked: false };
      const snap = await N.db().ref('ipBans/' + key).once('value');
      if (!snap.exists()) return { blocked: false };
      return N.evalIpBan(snap.val());
    } catch (_) { return { blocked: false }; }
  };

  /* ── 노트 스냅샷 / 콘텐츠 정규화 ─────────────────────────────────────── */
  N.normalizeSections = function (map) {
    const out = [];
    Object.keys(map || {}).forEach((k) => {
      const s = map[k];
      if (!s || typeof s !== 'object') return;
      out.push(Object.assign({ id: s.id || k }, s, { order: typeof s.order === 'number' ? s.order : 0 }));
    });
    out.sort((a, b) => (a.order - b.order) || String(a.id).localeCompare(String(b.id)));
    return out;
  };
  N.normalizeLinks = function (map) {
    const out = [];
    Object.keys(map || {}).forEach((k) => {
      const l = map[k];
      if (!l || typeof l !== 'object') return;
      out.push(Object.assign({ id: l.id || k }, l, { order: typeof l.order === 'number' ? l.order : 0 }));
    });
    out.sort((a, b) => (a.order - b.order) || String(a.id).localeCompare(String(b.id)));
    return out;
  };
  N.contentFromNote = function (note) {
    const out = {
      title: (note && note.title) || '',
      singleMode: !!(note && note.singleMode === true),
      sections: N.normalizeSections(note && note.sections).map((s) => Object.assign({}, s)),
      links: N.normalizeLinks(note && note.links).map((l) => Object.assign({}, l)),
      label: (note && typeof note.label === 'string') ? note.label : 'none',
      tag: (note && typeof note.tag === 'string') ? note.tag : ''
    };
    return out;
  };
  // 노트에 라벨/태그를 반영한다 (없으면 필드를 지워 규칙의 선택 필드 계약을 지킨다)
  N.applyLabelTag = function (newNote, content) {
    const lb = content && content.label;
    if (lb && lb !== 'none' && N.LABEL_KEYS.indexOf(lb) >= 0) newNote.label = lb; else delete newNote.label;
    const tg = String((content && content.tag) || '').replace(/[<>]/g, '').trim().slice(0, 20);
    if (tg) newNote.tag = tg; else delete newNote.tag;
    return newNote;
  };
  N.contentFromSnapshot = function (snap) {
    return { title: (snap && snap.title) || '', singleMode: !!(snap && snap.singleMode === true), sections: N.normalizeSections(snap && snap.sections).map((s) => Object.assign({}, s)), links: N.normalizeLinks(snap && snap.links).map((l) => Object.assign({}, l)) };
  };

  /* ── 통노트(단일 본문) 모드 헬퍼 ─────────────────────────────────────── */
  N.activeSectionsOf = function (content) {
    return ((content && content.sections) || []).filter((s) => s && s.deleted !== true);
  };
  N.singleBodyText = function (content) {
    const act = N.activeSectionsOf(content);
    return act.length ? String(act[0].body || '') : '';
  };
  N.setSingleBodyText = function (content, body) {
    const act = N.activeSectionsOf(content);
    const text = String(body == null ? '' : body);
    if (act.length) { act[0].body = text; return act[0]; }
    const sec = { id: N.newId('s'), heading: '', body: text, deleted: false };
    content.sections.push(sec);
    return sec;
  };
  // 여러 섹션의 본문을 첫 번째 활성 섹션으로 합치고 나머지 활성 섹션은 소프트 삭제한다 (텍스트 유실 없음).
  N.mergeSectionsToSingle = function (content, deletedBy) {
    const act = N.activeSectionsOf(content);
    const merged = act.map((s) => String(s.body || '').trim()).filter((t) => t !== '').join('\n\n');
    if (!act.length) {
      content.sections.push({ id: N.newId('s'), heading: '', body: merged, deleted: false });
    } else {
      act[0].body = merged;
      for (let i = 1; i < act.length; i++) {
        act[i].deleted = true;
        act[i].deletedAt = N.SV();
        act[i].deletedBy = deletedBy || '';
      }
    }
    content.singleMode = true;
    return content;
  };
  // 단일 본문을 Section 1 로 그대로 옮긴다.
  N.splitSingleToSections = function (content) {
    const act = N.activeSectionsOf(content);
    if (!act.length) {
      content.sections.push({ id: N.newId('s'), heading: '본문', body: '', deleted: false });
    } else if (!String(act[0].heading || '').trim()) {
      act[0].heading = '본문';
    }
    content.singleMode = false;
    return content;
  };
  N.sectionsMap = function (arr) {
    const out = {};
    (arr || []).forEach((s, i) => {
      const rec = { id: s.id, heading: String(s.heading || '').slice(0, 200), body: String(s.body || '').slice(0, 20000), order: i, deleted: !!s.deleted };
      if (s.deleted) { rec.deletedAt = s.deletedAt; rec.deletedBy = s.deletedBy; }
      out[s.id] = rec;
    });
    return out;
  };
  N.linksMap = function (arr) {
    const out = {};
    (arr || []).forEach((l, i) => {
      const rec = { id: l.id, label: String(l.label || '').slice(0, 120), url: String(l.url || '').slice(0, 2048), order: i, deleted: !!l.deleted };
      if (l.deleted) { rec.deletedAt = l.deletedAt; rec.deletedBy = l.deletedBy; }
      out[l.id] = rec;
    });
    return out;
  };
  // 노트 커밋(실시간 세션 종료·관리자 저장 등)용 맵: 세션 중 다른 참여자가 소프트 삭제한 섹션/링크는
  // 규칙(section_validate / link_validate: 새 소프트 삭제는 deletedAt === now && deletedBy === auth.uid)을
  // 만족하도록 커밋하는 사람 기준으로 정규화한다. 이미 삭제돼 있던 항목은 손대지 않는다.
  N.sectionsMapForWrite = function (arr, prevNote, actorUid) {
    const prev = (prevNote && prevNote.sections) || {};
    const out = N.sectionsMap(arr);
    Object.keys(out).forEach((id) => {
      const rec = out[id]; const old = prev[id];
      if (rec.deleted === true && !(old && old.deleted === true)) { rec.deletedAt = N.SV(); rec.deletedBy = actorUid; }
    });
    return out;
  };
  N.linksMapForWrite = function (arr, prevNote, actorUid) {
    const prev = (prevNote && prevNote.links) || {};
    const out = N.linksMap(arr);
    Object.keys(out).forEach((id) => {
      const rec = out[id]; const old = prev[id];
      if (rec.deleted === true && !(old && old.deleted === true)) { rec.deletedAt = N.SV(); rec.deletedBy = actorUid; }
    });
    return out;
  };
  N.snapshotFromContent = function (content, meta) {
    const c = content || { title: '', sections: [], links: [] };
    const snap = { title: String(c.title || '').slice(0, 200), deleted: !!(meta && meta.deleted), singleMode: !!(c.singleMode === true), sections: N.sectionsMap(c.sections), links: N.linksMap(c.links) };
    if (Object.keys(snap.links).length === 0) delete snap.links;
    if (meta && typeof meta.revNumber === 'number') snap.revNumber = meta.revNumber;
    if (meta && meta.ownerUid) snap.ownerUid = meta.ownerUid;
    if (meta && meta.ownerEmail) snap.ownerEmail = meta.ownerEmail;
    return snap;
  };
  N.snapshotOfNote = function (note) {
    const snap = { title: note.title || '', deleted: note.deleted === true, singleMode: note.singleMode === true, sections: JSON.parse(JSON.stringify(note.sections || {})), revNumber: note.revNumber || 0 };
    if (note.links && Object.keys(note.links).length) snap.links = JSON.parse(JSON.stringify(note.links));
    if (note.ownerUid) snap.ownerUid = note.ownerUid;
    if (note.ownerEmail) snap.ownerEmail = note.ownerEmail;
    return snap;
  };
  N.emptySnapshot = function () { return { empty: true, title: '', deleted: false }; };
  N.validLinkUrl = function (url) { return /^https?:\/\/[^\s]+$/i.test(String(url || '').trim()); };

  /* ── ServerValue.TIMESTAMP 센티널 가드 ─────────────────────────────────
     firebase.database.ServerValue.TIMESTAMP = { ".sv": "timestamp" } 는 쓰기 시 서버가
     '그 순간의 시각'으로 해석한다. createdAt 은 규칙상 불변(newData.createdAt === data.createdAt)
     이므로, 캐시된 노트에 해석 전 센티널이 남은 채 다시 쓰면 첫 저장이 PERMISSION_DENIED 로
     거부된다(2026-12-26: 노트 생성·복제 직후 첫 저장 실패 버그). 캐시에는 항상 서버가 해석한
     숫자 값을 넣고, 쓰기 직전에도 createdAt 센티널이 남아 있으면 조용히 보내지 않고 거부한다.
     (updatedAt·deletedAt·lockedAt·transferredAt 은 쓰면서 N.SV() 로 새로 찍는 값이라 센티널이 정상) */
  N.isTsSentinel = function (v) { return !!(v && typeof v === 'object' && !Array.isArray(v) && v['.sv'] === 'timestamp'); };
  N.hasCreatedAtSentinel = function (note) { return !!(note && typeof note === 'object' && N.isTsSentinel(note.createdAt)); };
  // 노트 전체 쓰기 직전 가드: createdAt 이 서버 해석된 숫자가 아니면 쓰지 않는다.
  N.assertNoteWritable = function (note) {
    if (!note || N.hasCreatedAtSentinel(note) || !Number.isFinite(note.createdAt)) {
      const e = new Error('NOTE_TS_SENTINEL: ServerValue.TIMESTAMP 센티널이 남아 있는 노트는 저장할 수 없어요 (createdAt)');
      e.code = 'NOTE_TS_SENTINEL';
      throw e;
    }
    return note;
  };

  /* ── 토스트 / 모달 ───────────────────────────────────────────────────── */
  N.toast = function (msg, type, ms) {
    let host = document.getElementById('toastHost');
    if (!host) { host = document.createElement('div'); host.id = 'toastHost'; host.className = 'toast-host'; document.body.appendChild(host); }
    const el = document.createElement('div');
    el.className = 'toast ' + (type || '');
    el.textContent = msg;
    host.appendChild(el);
    setTimeout(() => { try { el.remove(); } catch (_) {} }, ms || 4200);
  };
  N.openModal = function (html, opts) {
    N.closeModal();
    const bd = document.createElement('div');
    bd.className = 'modal-backdrop';
    bd.id = 'noteModal';
    bd.innerHTML = '<div class="modal-panel ' + ((opts && opts.wide) ? 'wide' : '') + ((opts && opts.className) ? ' ' + opts.className : '') + '" role="dialog" aria-modal="true">' + html + '</div>';
    document.body.appendChild(bd);
    bd.addEventListener('mousedown', (e) => { if (e.target === bd) N.closeModal(); });
    return bd;
  };
  N.closeModal = function () {
    const m = document.getElementById('noteModal');
    if (!m) return;
    if (typeof N.beforeModalClose === 'function') { try { N.beforeModalClose(); } catch (_) {} }
    m.remove();
  };

  /* ── 노트 텍스트 통계 / 파일 내보내기 / 클립보드 / 체크리스트 / 마크다운 라이트 ── */
  N.textStats = function (text) {
    const s = String(text == null ? '' : text);
    const chars = s.length;
    const words = s.trim() ? s.trim().split(/\s+/).length : 0;
    const lines = s === '' ? 0 : s.split('\n').length;
    return { chars: chars, words: words, lines: lines };
  };
  N.statsLine = function (text) {
    const st = N.textStats(text);
    return st.chars + '자 · ' + st.words + '단어 · ' + st.lines + '줄';
  };
  N.bodyTextOf = function (content) {
    return N.activeSectionsOf(content).map((s) => String(s.body || '')).join('\n');
  };
  N.safeFilename = function (name, fallback) {
    let s = String(name == null ? '' : name).trim().replace(/[\\/:*?"<>|\r\n\t]+/g, '_').replace(/\s+/g, ' ').trim();
    if (s.length > 60) s = s.slice(0, 60).trim();
    return s || (fallback || 'note');
  };
  N.downloadText = function (filename, text, mime) {
    try {
      const blob = new Blob([text], { type: (mime || 'text/plain') + ';charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = filename;
      document.body.appendChild(a); a.click();
      setTimeout(() => { try { a.remove(); URL.revokeObjectURL(url); } catch (_) {} }, 1500);
      return true;
    } catch (_) { return false; }
  };
  N.copyText = function (text) {
    const t = String(text == null ? '' : text);
    const fallback = function () {
      try {
        const ta = document.createElement('textarea');
        ta.value = t; ta.setAttribute('readonly', '');
        ta.style.position = 'fixed'; ta.style.top = '-1000px'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        const ok = document.execCommand ? document.execCommand('copy') : false;
        ta.remove();
        return !!ok;
      } catch (_) { return false; }
    };
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        return navigator.clipboard.writeText(t).then(() => true).catch(fallback);
      }
    } catch (_) {}
    return Promise.resolve(fallback());
  };
  // 본문 한 줄의 체크박스 상태를 토글한다: '- [ ]' ↔ '- [x]' (그 외 줄은 그대로)
  N.toggleChecklistLine = function (body, lineIdx, checked) {
    const lines = String(body == null ? '' : body).split('\n');
    if (lineIdx < 0 || lineIdx >= lines.length) return String(body == null ? '' : body);
    lines[lineIdx] = lines[lineIdx].replace(/^(\s*[-*]\s+\[)([ xX])(\])/, (m, a, b, c) => a + (checked ? 'x' : ' ') + c);
    return lines.join('\n');
  };
  const CHK_LINE_RE = /^\s*[-*]\s+\[([ xX])\]\s?(.*)$/;
  function chkItemHtml(lineIdx, checked, restHtml, opts) {
    const o = opts || {};
    const attrs = 'class="chk-toggle" data-line="' + lineIdx + '"' + (o.sid ? ' data-sid="' + N.esc(o.sid) + '"' : '') + (checked ? ' checked' : '') + (o.interactive === false ? ' disabled' : '');
    return '<div class="chk-item' + (checked ? ' done' : '') + '"><input type="checkbox" ' + attrs + '><span class="chk-text">' + restHtml + '</span></div>';
  }
  // 일반 보기: 줄바꿈 유지(pre-wrap) + 체크박스 줄만 인터랙티브 체크박스로 렌더한다.
  N.renderPlainBody = function (text, opts) {
    const o = opts || {};
    const lines = String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
    let out = []; let buf = [];
    const flush = () => { if (buf.length) { out.push('<div class="body-plain">' + N.esc(buf.join('\n')) + '</div>'); buf = []; } };
    lines.forEach((ln, i) => {
      const m = ln.match(CHK_LINE_RE);
      if (m) { flush(); out.push(chkItemHtml(i, m[1].toLowerCase() === 'x', N.esc(m[2]), o)); }
      else buf.push(ln);
    });
    flush();
    return out.join('') || '<div class="body-plain"></div>';
  };
  // XSS-안전 마크다운 라이트: HTML 이스케이프를 '먼저' 하고 나서 정해진 규칙만 적용한다.
  N.markdownLite = function (text, opts) {
    const o = opts || {};
    const src = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
    const inline = (escaped) => escaped
      .replace(/`([^`]+)`/g, '<code class="md-code">$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');
    const lines = src.split('\n');
    const out = [];
    let list = null; // 'ul' | 'ol'
    const closeList = () => { if (list) { out.push(list === 'ul' ? '</ul>' : '</ol>'); list = null; } };
    let inQuote = false;
    const closeQuote = () => { if (inQuote) { out.push('</blockquote>'); inQuote = false; } };
    lines.forEach((raw, i) => {
      const escLine = N.esc(raw);
      const chk = escLine.match(CHK_LINE_RE);
      if (chk) {
        closeList(); closeQuote();
        out.push(chkItemHtml(i, chk[1].toLowerCase() === 'x', inline(chk[2]), o));
        return;
      }
      const hm = escLine.match(/^(#{1,3})\s+(.*)$/);
      if (hm) { closeList(); closeQuote(); const lv = hm[1].length; out.push('<h' + lv + ' class="md-h md-h' + lv + '">' + inline(hm[2]) + '</h' + lv + '>'); return; }
      const bq = escLine.match(/^&gt;\s?(.*)$/);
      if (bq) { closeList(); if (!inQuote) { out.push('<blockquote class="md-quote">'); inQuote = true; } out.push('<p>' + inline(bq[1]) + '</p>'); return; }
      closeQuote();
      const ul = escLine.match(/^\s*[-*]\s+(.*)$/);
      if (ul) { if (list !== 'ul') { closeList(); out.push('<ul class="md-list">'); list = 'ul'; } out.push('<li>' + inline(ul[1]) + '</li>'); return; }
      const ol = escLine.match(/^\s*\d+\.\s+(.*)$/);
      if (ol) { if (list !== 'ol') { closeList(); out.push('<ol class="md-list">'); list = 'ol'; } out.push('<li>' + inline(ol[1]) + '</li>'); return; }
      closeList();
      if (escLine.trim() === '') { out.push('<div class="md-gap"></div>'); return; }
      out.push('<p class="md-p">' + inline(escLine) + '</p>');
    });
    closeList(); closeQuote();
    return '<div class="md-body">' + out.join('') + '</div>';
  };
  N.NOTE_TEMPLATES = [
    {
      key: 'blank', label: '빈 노트', desc: '제목 없는 섹션 1개로 시작하는 기본 노트',
      title: '새 노트', singleMode: false,
      sections: [{ heading: '제목 없는 섹션', body: '' }]
    },
    {
      key: 'single', label: '통노트', desc: '섹션 구분 없이 통으로 쓰는 자유 메모',
      title: '통노트', singleMode: true,
      sections: [{ heading: '', body: '통으로 자유롭게 적어 주세요.\n\n- [ ] 할 일을 적어 보세요\n> 메모' }]
    },
    {
      key: 'meeting', label: '회의록', desc: '회의 정보 · 논의 내용 · 결정 사항 · 할 일',
      title: '회의록', singleMode: false,
      sections: [
        { heading: '회의 정보', body: '일시: \n참석자: \n주제: ' },
        { heading: '논의 내용', body: '- ' },
        { heading: '결정 사항', body: '- ' },
        { heading: '할 일', body: '- [ ] 담당자 / 마감일' }
      ]
    },
    {
      key: 'study', label: '스터디 정리', desc: '오늘의 주제 · 핵심 개념 · 예제 · 복습',
      title: '스터디 정리', singleMode: false,
      sections: [
        { heading: '오늘의 주제', body: '' },
        { heading: '핵심 개념', body: '- ' },
        { heading: '예제 / 문제', body: '- [ ] ' },
        { heading: '복습할 것', body: '- ' }
      ]
    },
    {
      key: 'checklist', label: '체크리스트', desc: '클릭해서 체크할 수 있는 할 일 목록',
      title: '체크리스트', singleMode: false,
      sections: [
        { heading: '할 일', body: '- [ ] 첫 번째 할 일\n- [ ] 두 번째 할 일\n- [ ] 세 번째 할 일' },
        { heading: '메모', body: '' }
      ]
    },
    {
      key: 'idea', label: '아이디어 메모', desc: '한 줄 요약 · 왜 좋을까 · 다음 행동',
      title: '아이디어 메모', singleMode: false,
      sections: [
        { heading: '한 줄 요약', body: '' },
        { heading: '왜 좋을까?', body: '- ' },
        { heading: '다음 행동', body: '- [ ] ' }
      ]
    }
  ];

  /* ── 이메일 → uid 조회 ──────────────────────────────────────────────── */
  N.lookupEmail = async function (email) {
    const key = N.encodeEmailKey(email);
    if (!key || !N.EMAIL_RE.test(String(email || '').trim())) return null;
    try {
      const snap = await N.db().ref('emailIndex/' + key).once('value');
      if (!snap.exists()) return null;
      const v = snap.val() || {};
      return v.uid || null;
    } catch (_) { return null; }
  };

  /* ── 공유 레코드 헬퍼 ────────────────────────────────────────────────── */
  N.shareBadge = function (rec) {
    if (!rec) return '<span class="badge">-</span>';
    const s = rec.status;
    if (rec.deleted === true || s === 'revoked') return '<span class="badge badge-red">해제됨</span>';
    if (rec.forced === true) return '<span class="badge badge-violet">강제 공유</span>';
    if (s === 'accepted') return '<span class="badge badge-green">수락됨</span>';
    if (s === 'pending_recipient') return '<span class="badge badge-amber">상대 수락 대기</span>';
    if (s === 'pending_admin') return '<span class="badge badge-amber">관리자 승인 대기</span>';
    if (s === 'declined') return '<span class="badge badge-red">상대 거절</span>';
    if (s === 'admin_rejected') return '<span class="badge badge-red">관리자 거절</span>';
    return '<span class="badge">' + N.esc(s || '-') + '</span>';
  };
  N.permBadges = function (perms) {
    const p = perms || {};
    const out = ['<span class="badge badge-indigo">보기</span>'];
    if (p.edit === true) out.push('<span class="badge badge-green">편집</span>');
    if (p.realtime === true) out.push('<span class="badge badge-violet">실시간</span>');
    if (p.delete === true) out.push('<span class="badge badge-red">삭제</span>');
    return out.join(' ');
  };
  N.shareActiveAccepted = function (rec) {
    return !!(rec && rec.deleted === false && rec.status === 'accepted' && rec.adminApproved === true && (rec.forced === true || rec.adminApproved === true));
  };

  window.Note = N;
})();
