/* ==========================================================================
   Personal Note — admin/admin.js
   관리자 패널 (admin 역할 전용): 개요 · 전체 노트/편집기록 · 실시간 세션 ·
   공유 승인/강제 공유/외부 공개 링크 · 회원/한도 요청/전체 계정 표/권한 관리 ·
   UID·IP 제재 · 접속 기록 · 운영 로그 · 시스템 설정
   ========================================================================== */
(function () {
  'use strict';
  const N = window.Note;
  if (!N) return;
  const $ = N.$, $$ = N.$$, esc = N.esc;

  const A = {
    uid: '', email: '', role: '', perms: null,
    d: {}, // 각 노드 데이터
    tab: 'overview',
    group: 'overview',
    groupLastTab: { overview: 'overview' },
    selNoteId: null,
    editNote: null,        // { noteId, content }
    histOpen: {},
    shareOpen: false,
    watch: null,           // { noteId, cb, pcb }
    join: null,            // { noteId, content, draft, cb, pcb, timer, localEnding, saving }
    permDraft: null,
    accSort: { key: 'createdAt', dir: -1 },
    accSel: {},            // uid -> true
    accRows: [],
    notesSel: {},          // noteId -> true (전체 노트 일괄 작업)
    notesFilteredIds: [],
    filters: {},
    pendingTimer: null
  };
  let db, auth;

  /* ── 2단 중첩 탭 구조: Level 1 그룹(6) → Level 2 하위 탭(15) ── */
  const TAB_GROUPS = [
    { id: 'overview', label: '현황', tabs: ['overview'] },
    { id: 'notes', label: '노트', tabs: ['notes', 'sessions'] },
    { id: 'share', label: '공유', tabs: ['shareApprovals', 'shares', 'publicLinks'] },
    { id: 'users', label: '사용자', tabs: ['users', 'limitRequests', 'accounts', 'perms'] },
    { id: 'mod', label: '제재', tabs: ['uidMod', 'ipMod'] },
    { id: 'logs', label: '기록 · 설정', tabs: ['access', 'logs', 'settings'] },
  ];
  const GROUP_BY_ID = {};
  const GROUP_OF_TAB = {};
  TAB_GROUPS.forEach((g) => { GROUP_BY_ID[g.id] = g; g.tabs.forEach((t) => { GROUP_OF_TAB[t] = g.id; }); });

  function sv() { return N.SV(); }
  function isMaint() { return A.d.settings && A.d.settings.maintenanceMode === true; }
  function notes() { return A.d.notes || {}; }
  function noteTitle(id) { const n = notes()[id]; return n ? (n.title || '제목 없는 노트') : '(삭제된 노트 ' + id + ')'; }
  function emailOfUid(uid) {
    const u = (A.d.users || {})[uid]; if (u && u.email) return u.email;
    const dir = (A.d.userDirectory || {})[uid]; if (dir && dir.email) return dir.email;
    return '';
  }
  function roleOf(uid) { return (A.d.roles || {})[uid] || 'user'; }
  function uidFromInput(input) {
    const s = String(input || '').trim();
    if (!s) return null;
    if (s.indexOf('@') >= 0) return s;
    return s; // uid 그대로
  }
  async function resolveTarget(text) {
    const s = String(text || '').trim();
    if (!s) return null;
    if (s.indexOf('@') >= 0) {
      const uid = await N.lookupEmail(s);
      if (!uid) return null;
      return { uid: uid, email: s };
    }
    let email = emailOfUid(s);
    try { const snap = await db.ref('users/' + s).once('value'); if (snap.exists()) email = snap.val().email || email; } catch (_) {}
    return { uid: s, email: email || '' };
  }

  /* ════════════════════════════ INIT ════════════════════════════════════ */
  let adminBootTimer = null;
  const ADMIN_BOOT_TIMEOUT_MS = 6000;
  function clearAdminBootTimer() { if (adminBootTimer) { clearTimeout(adminBootTimer); adminBootTimer = null; } }
  function setAdminLoadingNormal() {
    const sp = $('#adminLoadingSpinner'), tx = $('#adminLoadingText'), box = $('#adminLoadingError');
    if (sp) sp.hidden = false; if (tx) tx.hidden = false; if (box) box.hidden = true;
  }
  function adminLoadingErrorInfo(err) {
    const code = err && err.code ? String(err.code) : 'UNKNOWN';
    const map = {
      'PERMISSION_DENIED': '관리자 권한을 확인하지 못했어요. Firebase Realtime Database 규칙에 최신 database.rules.json 이 게시되어 있는지 확인해 주세요.',
      'auth/network-request-failed': '네트워크 연결이 원활하지 않아요. 연결을 확인한 뒤 다시 시도해 주세요.',
      'TIMEOUT': '관리자 정보를 불러오는 데 6초 이상 걸리고 있어요. 네트워크 연결과 Firebase 규칙 설정을 확인해 주세요.'
    };
    const msg = map[code] || ('관리자 패널을 불러오는 중 문제가 생겼어요. 다시 시도하거나 로그아웃해 주세요.' + (err && err.message ? ' (' + String(err.message).slice(0, 120) + ')' : ''));
    return { code: code, msg: msg };
  }
  function showAdminLoadingError(err) {
    clearAdminBootTimer();
    const info = adminLoadingErrorInfo(err);
    $('#viewLoading').hidden = false; $('#adminMain').hidden = true; $('#adminDenied').hidden = true;
    const sp = $('#adminLoadingSpinner'), tx = $('#adminLoadingText'), box = $('#adminLoadingError');
    if (sp) sp.hidden = true; if (tx) tx.hidden = true;
    if (!box) return;
    $('#adminLoadingErrorMsg').textContent = info.msg;
    $('#adminLoadingErrorCode').textContent = '오류 코드: ' + info.code;
    box.hidden = false;
  }
  function init() {
    bindStatic();
    if (!N.initFirebase()) { $('#viewLoading').hidden = true; $('#viewConfig').hidden = false; return; }
    db = N.db(); auth = firebase.auth();
    auth.onAuthStateChanged(onAuth);
  }
  async function retryAdminBoot() {
    const user = auth.currentUser;
    if (!user) { showDenied('로그인 필요'); return; }
    setAdminLoadingNormal();
    await onAuth(user);
  }
  async function onAuth(user) {
    clearAdminBootTimer();
    if (!user) { $('#viewLoading').hidden = true; $('#userBar').hidden = true; showDenied('로그인 필요'); return; }
    A.uid = user.uid; A.email = user.email || '';
    N.ctx.uid = A.uid; N.ctx.email = A.email;
    $('#userBar').hidden = false; $('#userEmail').textContent = A.email;
    setAdminLoadingNormal();
    $('#viewLoading').hidden = false; $('#adminMain').hidden = true; $('#adminDenied').hidden = true;
    adminBootTimer = setTimeout(() => {
      adminBootTimer = null;
      if ($('#viewLoading').hidden === false && $('#adminMain').hidden === true && $('#adminLoadingError').hidden === true) showAdminLoadingError({ code: 'TIMEOUT' });
    }, ADMIN_BOOT_TIMEOUT_MS);
    let role = 'user';
    try { const s = await db.ref('roles/' + user.uid).once('value'); role = s.exists() ? s.val() : 'user'; }
    catch (e) {
      console.warn('[admin] role read failed', e && e.code);
      showAdminLoadingError(e && e.code ? e : { code: 'PERMISSION_DENIED', message: e && e.message });
      return;
    }
    A.role = role; N.ctx.role = role;
    if (role !== 'admin') { clearAdminBootTimer(); showDenied(role); return; }
    clearAdminBootTimer();
    $('#viewLoading').hidden = true;
    $('#adminMain').hidden = false;
    // 전체 데이터 구독 (전부 ADMIN 전용 읽기) — 첫 읽기가 규칙 오류로 거부되면 멈추지 않고 오류/재시도 화면을 보여 준다
    const nodes = ['roles', 'users', 'signupPending', 'signupQueue', 'userDirectory', 'settings', 'notes', 'noteHistory', 'noteShares', 'userShareInbox', 'realtimeDrafts', 'realtimePresence', 'adminLogs', 'accessLogs', 'userModeration', 'limitRequests', 'ipBans', 'userNotes', 'publicLinks'];
    let firstReadFailed = false;
    nodes.forEach((name) => {
      db.ref(name).on('value', (s) => { A.d[name] = s.exists() ? (s.val() || {}) : {}; scheduleRender(); }, (err) => {
        console.warn('[admin] read denied ' + name, err && err.code);
        if (err && err.code === 'PERMISSION_DENIED' && !firstReadFailed && Object.keys(A.d).length === 0) {
          firstReadFailed = true;
          showAdminLoadingError(err);
        }
      });
    });
    db.ref('permissions').on('value', (s) => { A.perms = s.exists() ? s.val() : null; N.ctx.perms = A.perms; scheduleRender(); }, () => {});
    N.logAccess('admin.open', { path: '/admin/', role: 'admin' });
    switchTab(initialTabFromLocation());
  }
  function showDenied(role) {
    clearAdminBootTimer();
    $('#viewLoading').hidden = true; $('#adminMain').hidden = true; $('#adminDenied').hidden = false;
    $('#deniedRole').textContent = role === '로그인 필요' ? '로그인되지 않음' : (N.ROLE_LABEL[role] || role) + ' (' + role + ')';
    $('#userBar').hidden = false;
  }
  function scheduleRender() {
    if (A.pendingTimer) return;
    A.pendingTimer = setTimeout(() => { A.pendingTimer = null; renderAll(); }, 25);
  }
  function renderAll() {
    updateBadges();
    renderTab(A.tab);
  }
  function switchTab(tab) {
    if (!GROUP_OF_TAB[tab]) tab = 'overview';
    const gid = GROUP_OF_TAB[tab];
    const group = GROUP_BY_ID[gid];
    A.tab = tab;
    A.group = gid;
    A.groupLastTab[gid] = tab;
    // Level 1 — 활성 그룹 pill (aria-selected + active 스타일)
    $$('.admin-group-tab').forEach((b) => {
      const on = b.dataset.group === gid;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    });
    // Level 2 — 활성 그룹의 하위 탭만 표시 (하위 탭이 1개인 그룹은 행 자체를 숨김)
    const subbar = $('#adminSubtabbar');
    if (subbar) subbar.hidden = group.tabs.length <= 1;
    $$('.admin-tab').forEach((b) => {
      const inGroup = b.dataset.group === gid;
      b.hidden = !inGroup;
      const on = b.dataset.tab === tab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    });
    $$('.admin-panel').forEach((p) => { p.hidden = (p.id !== 'tab-' + tab); });
    // 딥링크 동기화 (#tab=<tabId>) — 다른 버튼/외부 JS 에서 switchTab(tabId) 호출해도 두 단계가 함께 갱신된다
    try { if (location.hash !== '#tab=' + tab) history.replaceState(null, '', location.pathname + location.search + '#tab=' + tab); } catch (_) {}
    renderTab(tab);
  }
  function switchGroup(gid) {
    const group = GROUP_BY_ID[gid];
    if (!group) return;
    // 그룹별 마지막으로 보던 하위 탭을 기억해 열고, 없으면 첫 탭
    switchTab(A.groupLastTab[gid] || group.tabs[0]);
  }
  function tabFromHash() {
    try {
      const h = String(location.hash || '').replace(/^#/, '');
      const m = h.match(/^(?:tab[=-])?(.+)$/);
      return (m && GROUP_OF_TAB[m[1]]) ? m[1] : null;
    } catch (_) { return null; }
  }
  function initialTabFromLocation() {
    try {
      const q = new URLSearchParams(location.search).get('tab');
      if (q && GROUP_OF_TAB[q]) return q;
    } catch (_) {}
    return tabFromHash() || 'overview';
  }
  function setCountPill(sel, n) {
    const el = $(sel); if (!el) return;
    el.textContent = n;
    el.classList.toggle('has-count', n > 0);
  }
  function updateBadges() {
    const drafts = A.d.realtimeDrafts || {};
    const activeRt = Object.values(drafts).filter((d) => d && d.active === true).length;
    const shares = A.d.noteShares || {};
    let pendingAppr = 0, pendingChange = 0;
    let pendingLimit = 0;
    Object.keys(shares).forEach((nid) => {
      const by = shares[nid] || {};
      Object.keys(by).forEach((t) => { const r = by[t] || {}; if (r.deleted === false && r.status === 'pending_admin') pendingAppr++; if (r.deleted === false && r.changeStatus === 'pending_admin') pendingChange++; });
    });
    Object.values(A.d.limitRequests || {}).forEach((r) => { if (r && r.status === 'pending') pendingLimit++; });
    const users = A.d.users || {};
    const pendingSignups = new Set(
      Object.keys(A.d.signupQueue || {}).concat(Object.keys(users).filter((u) => users[u] && users[u].status === 'pending'))
    ).size;
    const pendingShare = pendingAppr + pendingChange;
    // Level 2 하위 탭 배지
    setCountPill('#tabSessionsCount', activeRt);
    setCountPill('#tabApprovalsCount', pendingShare);
    setCountPill('#tabLimitReqCount', pendingLimit);
    setCountPill('#tabUsersPendingCount', pendingSignups);
    // Level 1 그룹 탭 롤업 배지 (노트=활성 세션 / 공유=승인 대기 / 사용자=한도 요청+가입 대기)
    setCountPill('#groupCountNotes', activeRt);
    setCountPill('#groupCountShare', pendingShare);
    setCountPill('#groupCountUsers', pendingLimit + pendingSignups);
  }

  function renderTab(tab) {
    try {
      if (tab === 'overview') renderOverview();
      else if (tab === 'notes') renderNotesTab();
      else if (tab === 'sessions') renderSessionsTab();
      else if (tab === 'shareApprovals') renderShareApprovals();
      else if (tab === 'shares') renderSharesTab();
      else if (tab === 'publicLinks') renderPublicLinksTab();
      else if (tab === 'users') renderUsersTab();
      else if (tab === 'limitRequests') renderLimitRequestsTab();
      else if (tab === 'accounts') renderAccountsTab();
      else if (tab === 'perms') renderPermsTab();
      else if (tab === 'uidMod') renderUidModTab();
      else if (tab === 'ipMod') renderIpModTab();
      else if (tab === 'access') renderAccessTab();
      else if (tab === 'logs') renderLogsTab();
      else if (tab === 'settings') renderSettingsTab();
    } catch (e) { console.warn('[admin] render error ' + tab, e && e.message); }
  }

  /* ════════════════════════════ 개요 ═════════════════════════════════════ */
  function renderOverview() {
    const users = A.d.users || {}, notesD = notes(), hist = A.d.noteHistory || {}, drafts = A.d.realtimeDrafts || {}, shares = A.d.noteShares || {};
    const uKeys = Object.keys(users);
    $('#stUsers').textContent = uKeys.length;
    $('#stPending').textContent = '대기 ' + uKeys.filter((u) => users[u].status === 'pending').length;
    const nKeys = Object.keys(notesD);
    $('#stNotesActive').textContent = nKeys.filter((id) => notesD[id].deleted !== true).length;
    $('#stNotesDeleted').textContent = '휴지통 ' + nKeys.filter((id) => notesD[id].deleted === true).length;
    let revCount = 0;
    Object.values(hist).forEach((by) => { revCount += Object.keys(by || {}).length; });
    $('#stRevisions').textContent = revCount;
    const activeDrafts = Object.keys(drafts).filter((id) => drafts[id] && drafts[id].active === true);
    $('#stRtActive').textContent = activeDrafts.length;
    let activeShares = 0, forced = 0, pending = 0;
    Object.keys(shares).forEach((nid) => Object.values(shares[nid] || {}).forEach((r) => {
      if (r.deleted === false && (r.status === 'accepted' || r.status === 'pending_recipient')) { activeShares++; if (r.forced === true) forced++; }
      if (r.deleted === false && r.status === 'pending_admin') pending++;
    }));
    $('#stShares').textContent = activeShares;
    $('#stSharesPending').textContent = '승인 대기 ' + pending + ' · 강제 ' + forced;
    const st = A.d.settings || {};
    $('#stMaxNotes').textContent = typeof st.maxNotesPerUser === 'number' ? st.maxNotesPerUser : 10;
    const rl = st.realtimeLimits || {};
    $('#stRevLimit').textContent = (rl.daily === undefined ? '-' : rl.daily) + ' / ' + (rl.weekly === undefined ? '-' : rl.weekly) + ' / ' + (rl.monthly === undefined ? '-' : rl.monthly) + ' / ' + (rl.sessionMinutes === undefined ? '-' : rl.sessionMinutes) + '분';
    $('#stAutoApprove').textContent = (st.autoApproveSignup === true ? '가입 자동' : '가입 수동') + ' · ' + (st.autoApproveShare === true ? '공유 자동' : '공유 승인제');
    $('#stMaint').textContent = '점검 ' + (st.maintenanceMode === true ? 'ON' : 'OFF');
    $('#ovSessions').innerHTML = activeDrafts.length
      ? activeDrafts.map((id) => sessionCard(drafts[id], id, true)).join('')
      : '<p class="muted-note">지금 실시간 편집 중인 세션이 없어요.</p>';
    const chartHost = $('#ovChart');
    if (chartHost) chartHost.innerHTML = activityChartSvg(activitySeries());
  }

  /* ── 개요: 최근 7일 활동 차트 (Inline SVG · Asia/Seoul 날짜 · 외부 라이브러리 0) ── */
  function last7KstDays() {
    const out = [];
    const nowMs = Date.now();
    for (let i = 6; i >= 0; i--) {
      const key = N.kstDayKey(nowMs - i * 86400000);
      const p = key.split('-');
      out.push({ key: key, label: parseInt(p[1], 10) + '/' + parseInt(p[2], 10), logins: 0, edits: 0 });
    }
    return out;
  }
  function activitySeries() {
    const days = last7KstDays();
    const byKey = {}; days.forEach((d) => { byKey[d.key] = d; });
    Object.values(A.d.accessLogs || {}).forEach((l) => {
      if (!l || l.event !== 'auth.login' || !l.ts) return;
      const k = N.kstDayKey(l.ts); if (byKey[k]) byKey[k].logins++;
    });
    const EDIT_EVENTS = { 'note.edit': 1, 'note.create': 1, 'note.realtime_end': 1 };
    Object.values(A.d.adminLogs || {}).forEach((l) => {
      if (!l || !EDIT_EVENTS[l.event] || !l.ts) return;
      const k = N.kstDayKey(l.ts); if (byKey[k]) byKey[k].edits++;
    });
    return days;
  }
  function activityChartSvg(days) {
    const W = 680, H = 190, padL = 30, padR = 12, padT = 14, padB = 30;
    const plotW = W - padL - padR, plotH = H - padT - padB;
    let max = 0; days.forEach((d) => { max = Math.max(max, d.logins, d.edits); });
    const niceMax = max <= 5 ? 5 : Math.ceil(max / 5) * 5;
    const groupW = plotW / days.length;
    const barW = Math.min(16, Math.max(6, groupW / 3.2));
    const y = (v) => padT + plotH - Math.round((v / niceMax) * plotH);
    let grid = '';
    [0, 0.5, 1].forEach((f) => {
      const gv = Math.round(niceMax * f); const gy = y(gv);
      grid += '<line x1="' + padL + '" y1="' + gy + '" x2="' + (W - padR) + '" y2="' + gy + '" stroke="#e7ebf4" stroke-width="1"/>' +
        '<text x="' + (padL - 6) + '" y="' + (gy + 3) + '" text-anchor="end" class="chart-axis">' + gv + '</text>';
    });
    let bars = '';
    days.forEach((d, i) => {
      const gx = padL + groupW * i; const cx = gx + groupW / 2;
      const lh = Math.max(0, Math.round((d.logins / niceMax) * plotH));
      const eh = Math.max(0, Math.round((d.edits / niceMax) * plotH));
      const x1 = cx - barW - 1, x2 = cx + 1;
      bars += '<g class="chart-day" data-day="' + d.key + '" data-logins="' + d.logins + '" data-edits="' + d.edits + '">' +
        '<rect class="bar-login" x="' + x1 + '" y="' + (padT + plotH - lh) + '" width="' + barW + '" height="' + lh + '" rx="4"><title>' + d.key + ' 로그인 ' + d.logins + '건</title></rect>' +
        '<rect class="bar-edit" x="' + x2 + '" y="' + (padT + plotH - eh) + '" width="' + barW + '" height="' + eh + '" rx="4"><title>' + d.key + ' 노트 편집 ' + d.edits + '건</title></rect>' +
        '<text x="' + cx + '" y="' + (H - 10) + '" text-anchor="middle" class="chart-axis">' + d.label + '</text>' +
        '</g>';
    });
    const totalL = days.reduce((s, d) => s + d.logins, 0), totalE = days.reduce((s, d) => s + d.edits, 0);
    return '<div class="chart-summary"><span class="chart-legend"><i class="sw-login"></i>로그인 <b>' + totalL + '</b>건</span>' +
      '<span class="chart-legend"><i class="sw-edit"></i>노트 편집 <b>' + totalE + '</b>건</span></div>' +
      '<svg id="ovActivityChart" class="activity-chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="최근 7일 로그인 및 노트 편집 활동 차트">' + grid + bars + '</svg>';
  }

  /* ════════════════════════════ 전체 노트 ═══════════════════════════════ */
  function noteFlags(id, note) {
    const out = [];
    if (note.deleted === true) out.push('<span class="badge badge-red">휴지통</span>');
    if (note.locked === true) out.push('<span class="badge badge-red">🔒 잠김</span>');
    if (note.forcedOpen === true) out.push('<span class="badge badge-violet">강제 개설</span>');
    if (note.publicSlug) out.push('<span class="badge badge-indigo">🌍 외부 공개</span>');
    const d = (A.d.realtimeDrafts || {})[id]; if (d && d.active === true) out.push('<span class="badge badge-amber">실시간 편집 중</span>');
    return out.join(' ');
  }
  function noteShareCount(id) {
    let n = 0; const by = (A.d.noteShares || {})[id] || {};
    Object.values(by).forEach((r) => { if (r && r.deleted === false && (r.status === 'accepted' || r.status === 'pending_recipient' || r.status === 'pending_admin')) n++; });
    return n;
  }
  function renderNotesTab() {
    const q = ($('#notesSearch').value || '').trim().toLowerCase();
    const statusF = $('#notesStatus').value;
    const flagF = $('#notesFlag').value;
    const modeF = $('#notesMode') ? $('#notesMode').value : 'all';
    const notesD = notes(); const drafts = A.d.realtimeDrafts || {};
    const ids = Object.keys(notesD).filter((id) => {
      const n = notesD[id];
      if (statusF === 'active' && n.deleted === true) return false;
      if (statusF === 'deleted' && n.deleted !== true) return false;
      if (flagF === 'shared' && noteShareCount(id) === 0) return false;
      if (flagF === 'realtime' && !(drafts[id] && drafts[id].active === true)) return false;
      if (flagF === 'forcedOpen' && n.forcedOpen !== true) return false;
      if (flagF === 'locked' && n.locked !== true) return false;
      if (flagF === 'public' && !n.publicSlug) return false;
      if (modeF === 'single' && n.singleMode !== true) return false;
      if (modeF === 'multi' && n.singleMode === true) return false;
      if (q) {
        const hay = ((n.title || '') + ' ' + (n.ownerEmail || '') + ' ' + (n.ownerUid || '') + ' ' + (n.tag || '') + ' ' + (n.label || '') + ' ' + id).toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    }).sort((a, b) => ((notesD[b].updatedAt || 0) - (notesD[a].updatedAt || 0)));
    A.notesFilteredIds = ids;
    // 존재하지 않는 선택 정리
    Object.keys(A.notesSel).forEach((id) => { if (!notesD[id]) delete A.notesSel[id]; });
    $('#notesAdminList').innerHTML = ids.length ? ids.map((id) => {
      const n = notesD[id];
      const active = A.selNoteId === id;
      const chk = !!A.notesSel[id];
      return '<div class="an-note' + (active ? ' active' : '') + '" data-sel-note="' + esc(id) + '">' +
        '<div class="an-top"><input type="checkbox" class="note-admin-chk" data-note-chk="' + esc(id) + '"' + (chk ? ' checked' : '') + ' aria-label="노트 선택">' +
        '<span class="an-title">' + esc(n.title || '제목 없는 노트') + '</span>' +
        '<button type="button" class="copy-pill" data-copy="' + esc(id) + '" title="노트 ID 복사">ID</button></div>' +
        '<span class="an-sub">' + esc(n.ownerEmail || n.ownerUid) + ' · rev ' + esc(n.revNumber) + ' · ' + esc(N.fmt(n.updatedAt)) + '</span>' +
        '<span class="an-badges">' + N.labelChipHtml(n) + noteFlags(id, n) + '</span></div>';
    }).join('') : '<p class="muted-note">조건에 맞는 노트가 없어요.</p>';
    renderNotesBulkBar();
    if (!A.editNote) renderNoteDetail();
  }
  function renderNotesBulkBar() {
    const countEl = $('#notesSelCount'); if (!countEl) return;
    const sel = Object.keys(A.notesSel).filter((id) => notes()[id]);
    countEl.textContent = sel.length + '개 선택';
    const ids = A.notesFilteredIds || [];
    $('#notesSelectAll').checked = ids.length > 0 && ids.every((id) => A.notesSel[id]);
  }
  function renderNoteDetail() {
    const id = A.selNoteId; const note = id ? notes()[id] : null;
    $('#dEmpty').hidden = !!note; $('#dBody').hidden = !note;
    if (!note) return;
    const drafts = A.d.realtimeDrafts || {};
    const d = drafts[id];
    $('#dBadges').innerHTML = (note.ownerUid && note.ownerUid !== A.uid ? '<span class="badge badge-slate">소유자 ' + esc(note.ownerEmail || note.ownerUid) + '</span>' : '') + N.labelChipHtml(note) + noteFlags(id, note) + ' <button type="button" class="copy-pill" data-copy="' + esc(id) + '" title="노트 ID 복사">노트 ID 복사</button>';
    $('#dTitle').textContent = note.title || '제목 없는 노트';
    $('#dMeta').textContent = 'noteId ' + id + ' · rev ' + note.revNumber + ' · 생성 ' + N.fmt(note.createdAt) + ' · 수정 ' + N.fmt(note.updatedAt) + (note.locked ? ' · 잠금 사유: ' + (note.lockReason || '') : '') + (note.previousOwnerUid ? ' · 이전 소유자 ' + note.previousOwnerUid : '');
    $('#btnAdminDeleteToggle').textContent = note.deleted === true ? '복구' : '휴지통으로';
    $('#btnAdminLockToggle').textContent = note.locked === true ? '잠금 해제' : '노트 잠금';
    $('#btnWatchLiveDetail').hidden = !(d && d.active === true);
    // 내용
    const c = N.contentFromNote(note);
    let secs;
    if (note.singleMode === true) {
      const act = N.activeSectionsOf(c);
      secs = '<div class="viewer-single-body"><p class="body">' + esc(act.length ? (act[0].body || '') : '') + '</p></div>';
    } else {
      secs = c.sections.map((s) => '<div class="viewer-section' + (s.deleted ? ' deleted' : '') + '"><h3>' + esc(s.heading || '제목 없음') + (s.deleted ? ' <span class="badge badge-red">삭제됨</span>' : '') + '</h3><p class="body">' + esc(s.body || '') + '</p></div>').join('');
    }
    const links = c.links.map((l) => {
      const safe = N.validLinkUrl(l.url);
      return '<div class="viewer-link">' + (safe ? '<a href="' + esc(l.url) + '" target="_blank" rel="noopener noreferrer"><span class="link-label">' + esc(l.label || l.url) + '</span></a>' : '<span class="link-label">' + esc(l.label || '') + '</span>') + '<span class="link-url">' + esc(l.url) + (l.deleted ? ' (삭제됨)' : '') + '</span></div>';
    }).join('');
    $('#dContent').innerHTML = (secs || '<p class="muted-note">섹션 없음</p>') + (links ? '<div class="viewer-links-wrap"><h3>🔗 링크</h3><div class="viewer-links">' + links + '</div></div>' : '');
    $('#dAdminEditor').hidden = true;
    // 공유 목록(상세)
    renderDetailShares(id, note);
    // 편집 기록
    renderHistoryTimeline(id);
  }
  function renderDetailShares(id, note) {
    const panel = $('#dSharePanel'); panel.hidden = !A.shareOpen;
    if (!A.shareOpen) return;
    const by = (A.d.noteShares || {})[id] || {};
    const rows = Object.keys(by).map((tuid) => {
      const r = by[tuid] || {};
      const active = r.deleted === false && r.status !== 'revoked';
      let chg = '';
      if (r.changeStatus === 'pending_admin' && r.pendingPerms) chg = ' <span class="change-req">권한 변경 요청: ' + esc(permShort(r.perms)) + ' → ' + esc(permShort(r.pendingPerms)) + '</span>';
      const btns = [];
      if (active) { btns.push('<button class="btn-glass btn-xs" data-share-edit-perms="' + esc(id + '|' + tuid) + '">권한 편집</button>'); btns.push('<button class="btn-glass-danger btn-xs" data-force-revoke="' + esc(id + '|' + tuid) + '">강제 해제</button>'); }
      return '<div class="share-row"><div><div class="share-who">' + esc(emailOfUid(tuid) || tuid) + ' <span class="mono" style="font-size:10px;color:#8a93a3">' + esc(tuid) + '</span></div><div class="share-badges">' + N.shareBadge(r) + ' ' + N.permBadges(r.perms) + chg + '</div></div><div class="share-actions">' + btns.join('') + '</div></div>';
    }).join('');
    $('#dShares').innerHTML = rows || '<p class="muted-note">공유된 사용자가 없어요.</p>';
  }
  function permShort(p) { const x = p || {}; const o = ['보기']; if (x.edit) o.push('편집'); if (x.realtime) o.push('실시간'); if (x.delete) o.push('삭제'); return o.join('·'); }

  function snapDiffHtml(before, after) {
    return '<div class="watch-compare">' + snapCol('편집 전 (Before)', before, after) + snapCol('편집 후 (After)', after, before) + '</div>';
  }
  function snapCol(title, s, other) {
    const a = s || {}; const o = other || {};
    const secs = a.sections || {}; const osecs = o.sections || {};
    const links = a.links || {}; const olinks = o.links || {};
    const singleCol = a.singleMode === true;
    const otherSingle = o.singleMode === true;
    const modeChanged = singleCol !== otherSingle;
    const sectionIds = Object.keys(secs).sort((x, y) => ((secs[x].order || 0) - (secs[y].order || 0)));
    const linkIds = Object.keys(links).sort((x, y) => ((links[x].order || 0) - (links[y].order || 0)));
    let allSecIds = Array.from(new Set(sectionIds.concat(Object.keys(osecs))));
    // 통노트(단일 본문) 스냅샷 열은 합쳐져 소프트 삭제된 섹션을 숨기고 본문만 깔끔하게 보여 준다
    if (singleCol) allSecIds = allSecIds.filter((sid) => secs[sid] && secs[sid].deleted !== true);
    const allLinkIds = Array.from(new Set(linkIds.concat(Object.keys(olinks))));
    const secHtml = allSecIds.map((sid) => {
      const cur = secs[sid]; const prev = osecs[sid];
      const changed = JSON.stringify(cur || null) !== JSON.stringify(prev || null);
      const label = singleCol ? '본문 (통으로 쓰기)' : (cur ? (cur.heading || '제목 없음') : ((prev && prev.heading) || sid));
      const body = cur ? (cur.body || '') : '—';
      return '<div class="snap-section' + (changed ? ' diff-changed' : '') + '"><h5>' + esc(label) + (cur && cur.deleted && !singleCol ? ' (삭제됨)' : '') + '</h5><p>' + esc(body) + '</p></div>';
    }).join('');
    const linkHtml = allLinkIds.map((lid) => {
      const cur = links[lid]; const prev = olinks[lid];
      const changed = JSON.stringify(cur || null) !== JSON.stringify(prev || null);
      return '<div class="snap-section' + (changed ? ' diff-changed' : '') + '"><h5>🔗 ' + esc(cur ? (cur.label || cur.url) : ((prev && prev.label) || lid)) + '</h5><p>' + esc(cur ? cur.url : '—') + '</p></div>';
    }).join('');
    const titleChanged = (a.title || '') !== (o.title || '');
    const delChanged = !!a.deleted !== !!o.deleted;
    const ownerChanged = (a.ownerUid || '') !== (o.ownerUid || '');
    return '<div class="watch-col"><h4>' + esc(title) + '</h4>' +
      (a.empty ? '<p class="muted-note">(생성 전 — 빈 노트)</p>' : (
        '<div class="snap-section' + (titleChanged ? ' diff-changed' : '') + '"><h5>제목</h5><p>' + esc(a.title || '') + '</p></div>' +
        (modeChanged ? '<div class="snap-section diff-changed"><h5>형식</h5><p>' + (singleCol ? '통으로 쓰기 (단일 본문)' : '섹션으로 구분') + '</p></div>' : '') +
        (delChanged ? '<div class="snap-section diff-changed"><h5>상태</h5><p>' + (a.deleted ? '삭제됨' : '활성') + '</p></div>' : '') +
        (ownerChanged ? '<div class="snap-section diff-changed"><h5>소유자</h5><p>' + esc((a.ownerEmail || a.ownerUid || '-')) + '</p></div>' : '') +
        secHtml + linkHtml
      )) + '</div>';
  }
  function renderHistoryTimeline(id) {
    const hist = (A.d.noteHistory || {})[id] || {};
    const list = Object.keys(hist).map((k) => Object.assign({ _id: k }, hist[k])).sort((a, b) => (a.revNumber - b.revNumber) || ((a.createdAt || 0) - (b.createdAt || 0)));
    $('#dHistCount').textContent = list.length;
    $('#historyTimeline').innerHTML = list.length ? list.map((h) => {
      const isRt = h.editType === 'realtime';
      const revType = h.revNumber === 1 && String(h.summary || '').indexOf('생성') >= 0 && h.before && h.before.empty ? '생성' : /삭제/.test(h.summary || '') ? '삭제' : /복구/.test(h.summary || '') ? '복구' : '';
      const parts = h.participants ? Object.keys(h.participants).map((u) => esc(h.participants[u].email || u) + ' (' + esc(N.ROLE_LABEL[h.participants[u].role] || h.participants[u].role) + ')').join(', ') : '';
      const open = !!A.histOpen[id + '|' + h._id];
      return '<div class="history-item' + (open ? ' open' : '') + '" data-hist="' + esc(id + '|' + h._id) + '" data-rev="' + esc(h.revNumber) + '">' +
        '<div class="history-line"><b>#' + esc(h.revNumber) + '</b> ' +
        (isRt ? '<span class="badge badge-violet">실시간 편집</span>' : '<span class="badge badge-indigo">일반 편집</span>') +
        (revType ? ' <span class="badge badge-slate">' + esc(revType) + '</span>' : '') +
        ' <span class="badge badge-slate">' + esc(h.summary || '') + '</span>' +
        (h.stoppedByAdmin === true ? ' <span class="badge badge-red">관리자 중지</span>' : '') +
        (h.stopReason ? ' <span class="badge badge-amber">' + esc(N.STOP_REASON[h.stopReason] || h.stopReason) + '</span>' : '') +
        '</div>' +
        '<div class="history-meta">' + esc(h.editorEmail || h.editorUid) + ' (' + esc(N.ROLE_LABEL[h.editorRole] || h.editorRole) + ') · ' + esc(N.fmt(h.createdAt)) +
        (isRt ? ' · 시작 ' + esc(h.startedByEmail || h.startedBy) + ' · 참여자: ' + (parts || '-') : '') + '</div>' +
        '<div class="history-diff">' + snapDiffHtml(h.before, h.after) + '</div></div>';
    }).join('') : '<p class="muted-note">편집 기록이 없어요.</p>';
  }

  /* 노트 전체 쓰기 공통 커밋 — createdAt 에 미해석 ServerValue.TIMESTAMP 센티널이 남아 있으면
     쓰지 않고 거부하고(불변 createdAt 규칙), 쓰기 직후 서버가 해석한 스냅샷을 캐시에 반영한다. */
  async function commitAdminNote(id, newNote) {
    N.assertNoteWritable(newNote);
    await db.ref('notes/' + id).set(newNote);
    try {
      const s = await db.ref('notes/' + id).once('value');
      if (s.exists() && A.d) { A.d.notes = A.d.notes || {}; A.d.notes[id] = s.val(); }
    } catch (_) {}
    return newNote;
  }

  async function adminNoteWrite(id, newContent, opts) {
    const note = notes()[id]; if (!note) return false;
    const o = opts || {};
    const c = newContent || N.contentFromNote(note);
    const newNote = Object.assign({}, note, {
      title: String(c.title || '').slice(0, 200) || '제목 없는 노트',
      singleMode: c.singleMode === true,
      sections: N.sectionsMapForWrite(c.sections, note, A.uid),
      revNumber: (note.revNumber || 0) + 1, updatedAt: sv(), updatedBy: A.uid
    });
    const lm = N.linksMapForWrite(c.links, note, A.uid);
    if (Object.keys(lm).length) newNote.links = lm; else delete newNote.links;
    delete newNote.deletedAt; delete newNote.deletedBy;
    const before = N.snapshotOfNote(note);
    await commitAdminNote(id, newNote);
    const rev = newNote.revNumber;
    await db.ref('noteHistory/' + id + '/' + revKey(rev)).set({
      revNumber: rev, editType: 'normal', editorUid: A.uid, editorEmail: A.email, editorRole: 'admin', createdAt: sv(),
      summary: o.summary || '관리자 수정', before: before, after: N.snapshotOfNote(newNote)
    });
    await N.logAdmin(o.logEvent || 'note.edit', { noteId: id, detail: o.detail || ('관리자 노트 편집 (rev ' + rev + ')') });
    return true;
  }
  function revKey(rev) { return 'r' + rev + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); }

  function enterAdminEdit() {
    const id = A.selNoteId; const note = notes()[id]; if (!note) return;
    A.editNote = { noteId: id, content: N.contentFromNote(note) };
    renderAdminEditor();
  }
  function renderAdminEditor() {
    const ed = A.editNote; if (!ed) return;
    $('#dContent').hidden = true; $('#dAdminEditor').hidden = false;
    $('#aeTitle').value = ed.content.title || '';
    renderAdminEditSections(); renderAdminEditLinks();
  }
  function renderAdminEditSections() {
    const ed = A.editNote; if (!ed) return;
    $('#aeSections').innerHTML = ed.content.sections.map((s, i) =>
      '<div class="edit-section' + (s.deleted ? ' deleted' : '') + '" data-sid="' + esc(s.id) + '">' +
      '<div class="row-top"><input type="text" class="ae-sec-heading" data-sid="' + esc(s.id) + '" value="' + esc(s.heading || '') + '" maxlength="200"' + (s.deleted ? ' disabled' : '') + '>' +
      '<div class="edit-row-actions"><button type="button" class="btn-glass btn-xs" data-ae-sec-up="' + esc(s.id) + '"' + (i === 0 ? ' disabled' : '') + '>↑</button><button type="button" class="btn-glass btn-xs" data-ae-sec-down="' + esc(s.id) + '"' + (i === ed.content.sections.length - 1 ? ' disabled' : '') + '>↓</button>' +
      '<button type="button" class="btn-glass' + (s.deleted ? '-success' : '-danger') + ' btn-xs" data-ae-sec-del="' + esc(s.id) + '">' + (s.deleted ? '복구' : '삭제') + '</button></div></div>' +
      '<textarea class="ae-sec-body" data-sid="' + esc(s.id) + '" maxlength="20000"' + (s.deleted ? ' disabled' : '') + '>' + esc(s.body || '') + '</textarea></div>'
    ).join('') || '<p class="muted-note">섹션이 없어요.</p>';
  }
  function renderAdminEditLinks() {
    const ed = A.editNote; if (!ed) return;
    $('#aeLinks').innerHTML = ed.content.links.map((l, i) =>
      '<div class="edit-link' + (l.deleted ? ' deleted' : '') + '" data-lid="' + esc(l.id) + '">' +
      '<div class="row-top"><input type="text" class="ae-lnk-label" data-lid="' + esc(l.id) + '" value="' + esc(l.label || '') + '" maxlength="120"' + (l.deleted ? ' disabled' : '') + '>' +
      '<div class="edit-row-actions"><button type="button" class="btn-glass btn-xs" data-ae-lnk-up="' + esc(l.id) + '"' + (i === 0 ? ' disabled' : '') + '>↑</button><button type="button" class="btn-glass btn-xs" data-ae-lnk-down="' + esc(l.id) + '"' + (i === ed.content.links.length - 1 ? ' disabled' : '') + '>↓</button>' +
      '<button type="button" class="btn-glass' + (l.deleted ? '-success' : '-danger') + ' btn-xs" data-ae-lnk-del="' + esc(l.id) + '">' + (l.deleted ? '복구' : '삭제') + '</button></div></div>' +
      '<input type="url" class="ae-lnk-url" data-lid="' + esc(l.id) + '" value="' + esc(l.url || '') + '" maxlength="2048"' + (l.deleted ? ' disabled' : '') + '></div>'
    ).join('') || '<p class="muted-note">링크가 없어요.</p>';
  }
  async function saveAdminEdit() {
    const ed = A.editNote; if (!ed) return;
    const msg = $('#aeMsg'); msg.hidden = true;
    const active = ed.content.sections.filter((s) => s.deleted !== true);
    if (!active.length) { msg.hidden = false; msg.textContent = '최소 1개의 섹션이 필요해요.'; return; }
    for (const l of ed.content.links) { if (l.deleted !== true && !N.validLinkUrl(l.url)) { msg.hidden = false; msg.textContent = '링크 주소는 http:// 또는 https:// 로 시작해야 해요.'; return; } }
    try {
      const ok = await adminNoteWrite(ed.noteId, ed.content, { summary: '관리자 수정' });
      if (ok) { A.editNote = null; N.toast('관리자 수정을 저장했어요.', 'success'); renderNotesTab(); renderNoteDetail(); }
    } catch (e) { msg.hidden = false; msg.textContent = '저장하지 못했어요. (' + (e && e.code || 'ERR') + ')'; }
  }
  async function adminToggleDelete() {
    const id = A.selNoteId; const note = notes()[id]; if (!note) return;
    const del = note.deleted !== true;
    try {
      const c = N.contentFromNote(note);
      const newNote = Object.assign({}, note, { revNumber: (note.revNumber || 0) + 1, updatedAt: sv(), updatedBy: A.uid, deleted: del });
      if (del) { newNote.deletedAt = sv(); newNote.deletedBy = A.uid; } else { delete newNote.deletedAt; delete newNote.deletedBy; }
      await commitAdminNote(id, newNote);
      const rev = newNote.revNumber;
      await db.ref('noteHistory/' + id + '/' + revKey(rev)).set({ revNumber: rev, editType: 'normal', editorUid: A.uid, editorEmail: A.email, editorRole: 'admin', createdAt: sv(), summary: del ? '소프트 삭제' : '복구', before: N.snapshotOfNote(note), after: N.snapshotOfNote(newNote) });
      await N.logAdmin(del ? 'note.delete' : 'note.restore', { noteId: id, detail: del ? '관리자 휴지통 이동' : '관리자 복구' });
      N.toast(del ? '휴지통으로 보냈어요.' : '복구했어요.', 'success');
    } catch (e) { N.toast('처리하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
  }
  async function adminToggleLock() {
    const id = A.selNoteId; const note = notes()[id]; if (!note) return;
    const lock = note.locked !== true;
    try {
      const newNote = Object.assign({}, note, { revNumber: (note.revNumber || 0) + 1, updatedAt: sv(), updatedBy: A.uid });
      if (lock) { newNote.locked = true; newNote.lockReason = '관리자 잠금'; newNote.lockedBy = A.uid; newNote.lockedAt = sv(); }
      else { delete newNote.locked; delete newNote.lockReason; delete newNote.lockedBy; delete newNote.lockedAt; }
      await commitAdminNote(id, newNote);
      const rev = newNote.revNumber;
      await db.ref('noteHistory/' + id + '/' + revKey(rev)).set({ revNumber: rev, editType: 'normal', editorUid: A.uid, editorEmail: A.email, editorRole: 'admin', createdAt: sv(), summary: lock ? '노트 잠금' : '노트 잠금 해제', before: N.snapshotOfNote(note), after: N.snapshotOfNote(newNote) });
      await N.logAdmin(lock ? 'note.lock' : 'note.unlock', { noteId: id, detail: lock ? '노트 잠금' : '노트 잠금 해제' });
      N.toast(lock ? '노트를 잠갔어요. (관리자만 편집 가능)' : '노트 잠금을 해제했어요.', 'success');
    } catch (e) { N.toast('처리하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
  }

  /* ══════════════════════ 전체 노트 일괄 작업 (재인증 필수) ═══════════════════ */
  function selectedNoteIds() { return Object.keys(A.notesSel).filter((id) => notes()[id]); }
  function openBulkLockFlow(lock) {
    const ids = selectedNoteIds();
    if (!ids.length) { N.toast('노트를 먼저 선택해 주세요.', 'warn'); return; }
    openReauthModal({
      action: lock ? '일괄 노트 잠금' : '일괄 노트 잠금 해제',
      desc: '선택한 노트 ' + ids.length + '개를 ' + (lock ? '잠급니다 (관리자만 편집).' : '잠금 해제합니다.'),
      confirmLabel: '재인증 후 ' + (lock ? '일괄 잠금' : '일괄 잠금 해제'),
      onVerified: () => doBulkLock(ids, lock)
    });
  }
  async function doBulkLock(ids, lock) {
    let done = 0;
    for (const id of ids) {
      const note = notes()[id]; if (!note) continue;
      if ((note.locked === true) === lock) continue;
      try {
        const newNote = Object.assign({}, note, { revNumber: (note.revNumber || 0) + 1, updatedAt: sv(), updatedBy: A.uid });
        if (lock) { newNote.locked = true; newNote.lockReason = '관리자 일괄 잠금'; newNote.lockedBy = A.uid; newNote.lockedAt = sv(); }
        else { delete newNote.locked; delete newNote.lockReason; delete newNote.lockedBy; delete newNote.lockedAt; }
        await commitAdminNote(id, newNote);
        const rev = newNote.revNumber;
        await db.ref('noteHistory/' + id + '/' + revKey(rev)).set({ revNumber: rev, editType: 'normal', editorUid: A.uid, editorEmail: A.email, editorRole: 'admin', createdAt: sv(), summary: lock ? '관리자 일괄 잠금' : '관리자 일괄 잠금 해제', before: N.snapshotOfNote(note), after: N.snapshotOfNote(newNote) });
        done++;
      } catch (e) { N.toast('일부 노트를 처리하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
    }
    if (done > 0) await N.logAdmin(lock ? 'admin.bulk_lock' : 'admin.bulk_unlock', { detail: '노트 ' + done + '개 일괄 ' + (lock ? '잠금' : '잠금 해제') + ' · ' + ids.join(',').slice(0, 300) });
    N.toast(done + '개 노트를 ' + (lock ? '잠갔어요.' : '잠금 해제했어요.'), 'success');
    A.notesSel = {};
    renderNotesTab();
    renderNoteDetail();
  }
  function openBulkTrashFlow(del) {
    const ids = selectedNoteIds();
    if (!ids.length) { N.toast('노트를 먼저 선택해 주세요.', 'warn'); return; }
    openReauthModal({
      action: del ? '노트 일괄 휴지통 이동' : '휴지통 노트 일괄 복구',
      desc: '선택한 노트 ' + ids.length + '개를 ' + (del ? '휴지통으로 이동합니다. (소프트 삭제 — 하드 삭제 없음)' : '복구합니다.'),
      confirmLabel: del ? '재인증 후 일괄 휴지통 이동' : '재인증 후 일괄 복구',
      onVerified: () => doBulkTrash(ids, del)
    });
  }
  async function doBulkTrash(ids, del) {
    let done = 0;
    for (const id of ids) {
      const note = notes()[id]; if (!note) continue;
      if ((note.deleted === true) === del) continue;
      try {
        const newNote = Object.assign({}, note, { revNumber: (note.revNumber || 0) + 1, updatedAt: sv(), updatedBy: A.uid, deleted: del });
        if (del) { newNote.deletedAt = sv(); newNote.deletedBy = A.uid; } else { delete newNote.deletedAt; delete newNote.deletedBy; }
        await commitAdminNote(id, newNote);
        const rev = newNote.revNumber;
        await db.ref('noteHistory/' + id + '/' + revKey(rev)).set({ revNumber: rev, editType: 'normal', editorUid: A.uid, editorEmail: A.email, editorRole: 'admin', createdAt: sv(), summary: del ? '소프트 삭제' : '복구', before: N.snapshotOfNote(note), after: N.snapshotOfNote(newNote) });
        done++;
      } catch (e) { N.toast('일부 노트를 처리하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
    }
    if (done > 0) await N.logAdmin(del ? 'admin.bulk_trash' : 'admin.bulk_restore', { detail: '노트 ' + done + '개 일괄 ' + (del ? '휴지통 이동' : '복구') + ' · ' + ids.join(',').slice(0, 300) });
    N.toast(done + '개 노트를 ' + (del ? '휴지통으로 보냈어요.' : '복구했어요.'), 'success');
    A.notesSel = {};
    renderNotesTab();
    renderNoteDetail();
  }

  /* ══════════════════════ 전체 JSON 백업 내보내기 (재인증 필수) ═════════════════ */
  function sanitizeBackup(v) {
    if (Array.isArray(v)) return v.map(sanitizeBackup);
    if (v && typeof v === 'object') {
      const out = {};
      Object.keys(v).forEach((k) => {
        if (/password|passwd|secret|token|api[_-]?key|credential|private/i.test(k)) return;
        out[k] = sanitizeBackup(v[k]);
      });
      return out;
    }
    return v;
  }
  function buildBackupPayload() {
    return sanitizeBackup({
      meta: { app: 'Personal Note', format: 'sanitized-read-only-snapshot', exportedAt: new Date().toISOString(), exportedBy: A.email, exportedByUid: A.uid },
      settings: A.d.settings || {},
      users: A.d.users || {},
      userDirectory: A.d.userDirectory || {},
      roles: A.d.roles || {},
      notes: notes(),
      noteHistory: A.d.noteHistory || {},
      noteShares: A.d.noteShares || {},
      userShareInbox: A.d.userShareInbox || {},
      userNotes: A.d.userNotes || {},
      publicLinks: A.d.publicLinks || {},
      limitRequests: A.d.limitRequests || {}
    });
  }
  function exportBackupJson() {
    openReauthModal({
      action: '전체 JSON 백업 내보내기',
      desc: '노트·설정·공유·회원 데이터를 읽기 전용 JSON 스냅샷으로 내려받아요. (비밀번호·비밀값은 제외)',
      confirmLabel: '재인증 후 JSON 내보내기',
      onVerified: async () => {
        const payload = buildBackupPayload();
        const d = new Date(); const p = (n) => String(n).padStart(2, '0');
        const fname = 'personal-note-backup-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + '.json';
        N.downloadText(fname, JSON.stringify(payload, null, 2), 'application/json');
        try { await N.logAdmin('admin.export_json', { detail: '전체 JSON 백업 내보내기 · 노트 ' + Object.keys(notes()).length + '개 · 읽기 전용(비밀값 제외)' }); } catch (_) {}
        N.toast('전체 JSON 백업을 내보냈어요.', 'success');
      }
    });
  }

  /* ── 소유권 이전 ── */
  function openTransferModal() {
    const id = A.selNoteId; const note = notes()[id]; if (!note) return;
    N.openModal(
      '<div class="modal-head"><h3>소유권 이전 · ' + esc(note.title || id) + '</h3><button class="btn-glass btn-xs" data-close>닫기</button></div>' +
      '<form id="transferForm" class="stack-form">' +
      '<p class="muted-note" style="margin-top:0">현재 소유자: ' + esc(note.ownerEmail || note.ownerUid) + ' (관리자 전용 기능)</p>' +
      '<div class="field-group"><label for="toTarget">새 소유자 이메일 또는 UID</label><input type="text" id="toTarget" placeholder="newowner@example.com 또는 uid"></div>' +
      '<label class="check"><input type="checkbox" id="toKeepOld" checked> 이전 소유자를 공유 편집자로 유지 (강제 공유)</label>' +
      '<div class="status-message error" id="toMsg" hidden></div>' +
      '<div class="modal-actions"><button type="submit" class="btn-glass-primary" id="btnToSubmit">소유권 이전</button></div></form>'
    );
    const bd = $('#noteModal'); bd.querySelector('[data-close]').addEventListener('click', N.closeModal);
    $('#transferForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const msg = $('#toMsg'); msg.hidden = true;
      const t = await resolveTarget($('#toTarget').value);
      if (!t || !t.uid) { msg.hidden = false; msg.textContent = '대상 사용자를 찾을 수 없어요.'; return; }
      if (t.uid === note.ownerUid) { msg.hidden = false; msg.textContent = '이미 같은 소유자예요.'; return; }
      const keepOld = $('#toKeepOld').checked;
      N.closeModal();
      openReauthModal({
        action: '소유권 이전',
        desc: '노트 「' + (note.title || id) + '」의 소유권을 ' + (t.email || t.uid) + ' 에게 이전합니다.' + (keepOld ? ' (이전 소유자는 공유 편집자로 유지)' : ' (이전 소유자 접근 제거)'),
        confirmLabel: '재인증 후 소유권 이전',
        onVerified: async () => {
          try {
            await doTransferOwnership(id, t.uid, t.email, keepOld);
          } catch (err) { N.toast('소유권을 이전하지 못했어요. (' + (err && err.code || 'ERR') + ')', 'error'); }
        }
      });
    });
  }
  async function doTransferOwnership(id, newUid, newEmail, keepOld) {
    const note = notes()[id]; if (!note) return;
    const oldUid = note.ownerUid;
    let nuEmail = newEmail;
    if (!nuEmail) { try { const s = await db.ref('users/' + newUid + '/email').once('value'); nuEmail = s.val() || ''; } catch (_) {} }
    const newNote = N.assertNoteWritable(Object.assign({}, note, { ownerUid: newUid, ownerEmail: nuEmail || '', previousOwnerUid: oldUid, transferredAt: sv(), revNumber: (note.revNumber || 0) + 1, updatedAt: sv(), updatedBy: A.uid }));
    await commitAdminNote(id, newNote);
    await db.ref('userNotes/' + oldUid + '/' + id).set({ active: false, deleted: true, transferred: true, transferredTo: newUid, updatedAt: sv() });
    await db.ref('userNotes/' + newUid + '/' + id).set({ active: true, deleted: false, transferredFrom: oldUid, updatedAt: sv() });
    // 새 소유자에게 가 있던 공유 행은 소프트 해제
    const by = (A.d.noteShares || {})[id] || {};
    const prevNew = by[newUid];
    if (prevNew && prevNew.deleted === false) {
      const now = sv();
      const upd = Object.assign({}, prevNew, { status: 'revoked', deleted: true, deletedAt: now, deletedBy: A.uid, revokedBy: A.uid, revokedByEmail: A.email, revokedAt: now, updatedAt: now });
      if (prevNew.forced === true) upd.forcedRevoke = true;
      const inbox = inboxFromShare(id, newNote, upd, now);
      await writeShareAndInbox(id, newUid, upd, inbox);
    }
    if (keepOld && oldUid !== newUid) {
      const now = sv();
      const oldShare = {
        targetUid: oldUid, status: 'accepted', adminApproved: true, forced: true,
        perms: { view: true, edit: true, realtime: true, delete: false },
        invitedBy: A.uid, invitedByEmail: A.email, createdAt: now, updatedAt: now, deleted: false,
        approvedBy: A.uid, approvedByEmail: A.email, approvedAt: now, grantedBy: A.uid, grantedByEmail: A.email, grantedAt: now
      };
      const prevOld = by[oldUid];
      if (prevOld) oldShare.createdAt = prevOld.createdAt;
      const inbox = { noteId: id, ownerUid: newUid, ownerEmail: nuEmail || '', status: 'accepted', adminApproved: true, forced: true, perms: oldShare.perms, invitedBy: A.uid, createdAt: oldShare.createdAt, updatedAt: now, deleted: false };
      await writeShareAndInbox(id, oldUid, oldShare, inbox);
    }
    const rev = newNote.revNumber;
    await db.ref('noteHistory/' + id + '/' + revKey(rev)).set({ revNumber: rev, editType: 'normal', editorUid: A.uid, editorEmail: A.email, editorRole: 'admin', createdAt: sv(), summary: '소유권 이전', before: N.snapshotOfNote(note), after: N.snapshotOfNote(newNote) });
    await N.logAdmin('note.transfer_ownership', { noteId: id, targetUid: newUid, targetEmail: nuEmail, detail: '소유권 이전: ' + (note.ownerEmail || oldUid) + ' → ' + (nuEmail || newUid) + (keepOld ? ' (이전 소유자 공유 편집자 유지)' : ' (이전 소유자 접근 제거)') });
    N.toast('소유권을 이전했어요.', 'success');
  }

  /* ── Kill switch ── */
  async function killSwitchNote(id) {
    const note = notes()[id]; if (!note) return;
    const by = (A.d.noteShares || {})[id] || {};
    const now = sv();
    let revoked = 0;
    for (const tuid of Object.keys(by)) {
      const r = by[tuid]; if (!r || r.deleted !== false) continue;
      const upd = Object.assign({}, r, { status: 'revoked', deleted: true, deletedAt: now, deletedBy: A.uid, revokedBy: A.uid, revokedByEmail: A.email, revokedAt: now, updatedAt: now });
      if (r.forced === true) upd.forcedRevoke = true;
      const inbox = inboxFromShare(id, note, upd, now);
      await writeShareAndInbox(id, tuid, upd, inbox);
      revoked++;
    }
    let stopped = false;
    const draft = (A.d.realtimeDrafts || {})[id];
    if (draft && draft.active === true) {
      await db.ref('realtimeDrafts/' + id).update({ active: false, stopReason: 'admin_discard_stop', stoppedBy: A.uid, stoppedAt: sv(), stoppedByAdmin: true, endedBy: A.uid, endedByEmail: A.email, endedAt: sv() });
      stopped = true;
    }
    await N.logAdmin('note.kill_switch', { noteId: id, detail: '공유 ' + revoked + '건 전체 강제 해제' + (stopped ? ' + 진행 중 실시간 편집 강제 중지(저장 안 함)' : '') });
    N.toast('공유 ' + revoked + '건을 모두 해제했어요.' + (stopped ? ' 진행 중이던 실시간 편집도 중지했어요.' : ''), 'success');
  }

  /* ════════════════════════════ 실시간 세션 ════════════════════════════ */
  function sessionCard(d, noteId, compact) {
    const parts = d.participants || {};
    const pills = Object.keys(parts).map((u) => '<span class="presence-pill role-' + esc(parts[u].role || 'user') + '"><span class="dot"></span>' + esc(parts[u].email || u) + ' · ' + esc(N.ROLE_LABEL[parts[u].role] || parts[u].role) + '</span>').join(' ');
    const exp = d.expiresAt ? (' · 남은 시간 ' + Math.max(0, d.expiresAt - Date.now()) + 'ms') : '';
    const ended = d.active !== true;
    const stopTxt = d.stopReason ? (' · ' + (N.STOP_REASON[d.stopReason] || d.stopReason)) : '';
    let timerHtml = '';
    if (!ended && d.expiresAt) timerHtml = ' <span class="rt-chip" data-session-countdown="' + esc(noteId) + '">⏱ --:--</span>';
    const actions = ended ? '' : (
      '<div class="ss-actions">' +
      '<button class="btn-glass-primary btn-sm" data-join-session="' + esc(noteId) + '">직접 참여 (공동 편집)</button>' +
      '<button class="btn-glass-success btn-sm" data-watch-live="' + esc(noteId) + '">실시간 보기 (관찰)</button>' +
      '<button class="btn-glass-danger btn-sm" data-stop-session="' + esc(noteId) + '">실시간 편집 중지</button>' +
      '</div>');
    return '<div class="session-card' + (ended ? '' : ' live') + '" data-session="' + esc(noteId) + '">' +
      '<div class="ss-head"><div><div class="ss-title">' + (ended ? '' : '<span class="rt-live-dot"></span>') + esc(noteTitle(noteId)) + ' <span class="badge badge-slate mono" style="font-size:10px">' + esc(noteId) + '</span></div>' +
      '<div class="ss-meta">시작자 ' + esc(d.startedByEmail || d.startedBy) + ' · ' + esc(N.fmt(d.startedAt, true)) + ' · rev ' + esc(d.baseRevNumber) + ' 기준' + (d.stoppedByAdmin ? ' · 관리자 중지' : '') + stopTxt + '</div>' +
      '<div class="ss-meta">' + (ended ? '종료 ' + esc(N.fmt(d.endedAt, true)) : '마지막 편집 ' + esc(N.fmt(d.liveUpdatedAt, true)) + ' · ' + esc(d.liveUpdatedBy)) + timerHtml + '</div></div>' +
      '<span class="badge ' + (ended ? 'badge-slate' : 'badge-amber') + '">' + (ended ? '종료됨' : '실시간 편집 중') + '</span></div>' +
      '<div class="presence-row" style="margin-top:8px">' + (pills || '<span class="muted-note">참여자 없음</span>') + '</div>' + actions + '</div>';
  }
  function renderSessionsTab() {
    const drafts = A.d.realtimeDrafts || {};
    const rl = (A.d.settings || {}).realtimeLimits || {};
    $('#rtSummary').textContent = '실시간 한도 기본값: 일 ' + (rl.daily === undefined ? '-' : rl.daily) + ' · 주 ' + (rl.weekly === undefined ? '-' : rl.weekly) + ' · 월 ' + (rl.monthly === undefined ? '-' : rl.monthly) + ' · 세션 최대 ' + (rl.sessionMinutes === undefined ? '-' : (rl.sessionMinutes === -1 ? '무제한' : rl.sessionMinutes + '분')) + ' (사용자별 재정의는 전체 계정 표에서)';
    const active = [], ended = [];
    Object.keys(drafts).forEach((id) => { const d = drafts[id]; if (!d) return; if (d.active === true) active.push([id, d]); else ended.push([id, d]); });
    ended.sort((a, b) => (b[1].endedAt || b[1].liveUpdatedAt || 0) - (a[1].endedAt || a[1].liveUpdatedAt || 0));
    $('#sessionsActiveCount').textContent = active.length;
    $('#sessionsActiveList').innerHTML = active.length ? active.map(([id, d]) => sessionCard(d, id)).join('') : '<p class="muted-note">활성 실시간 편집 세션이 없어요.</p>';
    $('#sessionsEndedList').innerHTML = ended.length ? ended.slice(0, 15).map(([id, d]) => sessionCard(d, id)).join('') : '<p class="muted-note">최근 종료된 세션이 없어요.</p>';
    tickCountdowns();
  }
  function tickCountdowns() {
    $$('[data-session-countdown]').forEach((el) => {
      const d = (A.d.realtimeDrafts || {})[el.dataset.sessionCountdown];
      if (d && d.expiresAt) { const r = d.expiresAt - Date.now(); el.textContent = '⏱ ' + N.fmtClock(Math.max(0, r)); el.className = 'rt-chip' + (r <= 60000 ? ' warn' : ''); }
    });
    const jc = $('#joinCountdown');
    if (jc && A.join && A.join.draft && A.join.draft.expiresAt) {
      const r = A.join.draft.expiresAt - Date.now(); jc.textContent = '⏱ 남은 시간 ' + N.fmtClock(Math.max(0, r)); jc.hidden = false;
      if (r <= 0 && !A.join.localEnding) { endJoinSession(); }
    }
  }
  setInterval(tickCountdowns, 1000);

  /* ── 실시간 보기 (관찰) ── */
  function openWatch(noteId) {
    cleanupWatch();
    const note = notes()[noteId] || { title: noteTitle(noteId) };
    N.openModal(
      '<div class="modal-head"><h3>🟢 실시간 보기 (관찰) · ' + esc(noteTitle(noteId)) + '</h3><button class="btn-glass btn-xs" id="btnWatchClose">닫기</button></div>' +
      '<div class="rt-summary" id="watchMeta"></div>' +
      '<div class="presence-row" id="watchParticipants" style="margin-bottom:10px"></div>' +
      '<div id="watchCompare"></div>' +
      '<div class="modal-actions"><button class="btn-glass-primary" id="btnWatchJoin">직접 참여 편집 (같이 편집)</button></div>', { wide: true });
    const bd = $('#noteModal');
    $('#btnWatchClose').addEventListener('click', () => { cleanupWatch(); N.closeModal(); });
    bd.addEventListener('mousedown', (e) => { if (e.target === bd) cleanupWatch(); });
    $('#btnWatchJoin').addEventListener('click', () => { const id = noteId; cleanupWatch(); N.closeModal(); openJoin(id); });
    A.watch = { noteId: noteId };
    const dcb = (s) => { if (!A.watch || A.watch.noteId !== noteId) return; const d = s.exists() ? s.val() : null; renderWatch(d); };
    const pcb = (s) => { if (!A.watch || A.watch.noteId !== noteId) return; renderWatchPresence(s.exists() ? s.val() : {}); };
    A.watch.dcb = dcb; A.watch.pcb = pcb;
    db.ref('realtimeDrafts/' + noteId).on('value', dcb);
    db.ref('realtimePresence/' + noteId).on('value', pcb);
  }
  function cleanupWatch() {
    if (!A.watch) return;
    try { db.ref('realtimeDrafts/' + A.watch.noteId).off('value', A.watch.dcb); } catch (_) {}
    try { db.ref('realtimePresence/' + A.watch.noteId).off('value', A.watch.pcb); } catch (_) {}
    A.watch = null;
  }
  function renderWatch(d) {
    if (!A.watch) return;
    const meta = $('#watchMeta'); if (!meta) return;
    if (!d) { meta.textContent = '세션 정보를 불러오는 중…'; return; }
    const activeNow = d.active === true;
    meta.textContent = (activeNow ? '🟢 실시간 편집 진행 중' : '🔴 세션 종료됨') + ' · 시작자 ' + (d.startedByEmail || d.startedBy) + ' · 시작 ' + N.fmt(d.startedAt, true) + ' · 마지막 편집 ' + N.fmt(d.liveUpdatedAt, true) + ' · ' + (d.liveUpdatedBy || '') + (d.expiresAt ? ' · 만료 ' + N.fmt(d.expiresAt, true) : '');
    $('#watchCompare').innerHTML = '<div class="watch-compare">' + snapColHtml('편집 시작 전 (baseSnapshot)', d.baseSnapshot) + snapColHtml('현재 실시간 화면 (live)', d.live, true) + '</div>';
  }
  function snapColHtml(title, s, isLive) {
    const a = s || {};
    const secs = N.normalizeSections(a.sections || {});
    const links = N.normalizeLinks(a.links || {});
    return '<div class="watch-col' + (isLive ? ' live-col' : '') + '" data-watch-col="' + (isLive ? 'live' : 'base') + '"><h4>' + esc(title) + '</h4>' +
      '<div class="snap-section"><h5>제목</h5><p class="watch-title">' + esc(a.title || '') + '</p></div>' +
      (secs.map((sec) => '<div class="snap-section" data-watch-sec="' + esc(sec.id) + '"><h5>' + esc(sec.heading || '제목 없음') + '</h5><p>' + esc(sec.body || '') + '</p></div>').join('') || '<p class="muted-note">섹션 없음</p>') +
      (links.map((l) => '<div class="snap-section"><h5>🔗 ' + esc(l.label || l.url) + '</h5><p>' + esc(l.url) + '</p></div>').join('')) +
      '</div>';
  }
  function renderWatchPresence(map) {
    const host = $('#watchParticipants'); if (!host) return;
    const list = Object.keys(map || {}).filter((k) => map[k] && map[k].online === true);
    host.innerHTML = list.map((u) => '<span class="presence-pill role-' + esc(map[u].role || 'user') + '"><span class="dot"></span>' + esc(map[u].email || u) + ' · ' + esc(N.ROLE_LABEL[map[u].role] || map[u].role) + ' · ' + esc(N.fmt(map[u].lastSeen, true)) + '</span>').join('') || '<span class="muted-note">접속 중인 참여자가 없어요.</span>';
  }

  /* ── 직접 참여 (공동 편집) ── */
  async function openJoin(noteId) {
    const snap = await db.ref('realtimeDrafts/' + noteId).once('value');
    if (!snap.exists() || snap.val().active !== true) { N.toast('진행 중인 실시간 편집 세션이 없어요.', 'warn'); return; }
    const draft = snap.val();
    const content = N.contentFromSnapshot(draft.live);
    N.openModal(
      '<div class="modal-head"><h3>✏️ 실시간 편집 직접 참여 · ' + esc(noteTitle(noteId)) + '</h3><span><span class="rt-chip" id="joinCountdown" hidden>⏱ --</span> <button class="btn-glass btn-xs" id="btnJoinLeave">나가기</button></span></div>' +
      '<div class="presence-row" id="joinPresence" style="margin-bottom:10px"></div>' +
      '<div class="editor-head"><label for="jeTitle">제목</label><input type="text" id="jeTitle" maxlength="200"></div>' +
      '<div class="editor-block"><div class="editor-block-head"><h3>섹션</h3><button class="btn-glass btn-sm" id="btnJeAddSection">＋ 섹션 추가</button></div><div id="jeSections" class="edit-sections"></div></div>' +
      '<div class="editor-block"><div class="editor-block-head"><h3>링크</h3><button class="btn-glass btn-sm" id="btnJeAddLink">＋ 링크 추가</button></div><div id="jeLinks" class="edit-links"></div></div>' +
      '<div class="modal-actions"><button class="btn-glass-danger" id="btnJoinEnd">실시간 편집 종료 및 기록 저장</button></div>', { wide: true });
    A.join = { noteId: noteId, content: content, draft: draft, localEnding: false, saving: false, pending: false };
    const bd = $('#noteModal');
    bd.addEventListener('mousedown', (e) => { if (e.target === bd) leaveJoin(true); });
    $('#btnJoinLeave').addEventListener('click', () => leaveJoin(true));
    $('#btnJoinEnd').addEventListener('click', endJoinSession);
    $('#btnJeAddSection').addEventListener('click', () => { const c = A.join.content; c.sections.push({ id: N.newId('s'), heading: '', body: '', deleted: false }); renderJoinSections(); pushJoinLive(); });
    $('#btnJeAddLink').addEventListener('click', () => { const c = A.join.content; c.links.push({ id: N.newId('l'), label: '', url: 'https://', deleted: false }); renderJoinLinks(); pushJoinLive(); });
    const j = A.join;
    // 참여자 등록 + presence
    const parts = Object.assign({}, draft.participants || {});
    if (!parts[A.uid]) parts[A.uid] = { email: A.email, role: 'admin', joinedAt: sv() };
    else parts[A.uid] = Object.assign({}, parts[A.uid], { email: A.email, role: 'admin' });
    try {
      await db.ref('realtimeDrafts/' + noteId).update({ liveUpdatedAt: sv(), liveUpdatedBy: A.uid, participants: parts });
      await db.ref('realtimePresence/' + noteId + '/' + A.uid).set({ online: true, email: A.email, role: 'admin', displayName: '관리자', lastSeen: sv() });
      try { db.ref('realtimePresence/' + noteId + '/' + A.uid).onDisconnect().set({ online: false, email: A.email, role: 'admin', displayName: '관리자', lastSeen: sv() }); } catch (_) {}
    } catch (e) { N.toast('세션에 참여하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); cleanupJoin(); N.closeModal(); return; }
    N.logAdmin('realtime.join', { noteId: noteId, detail: '관리자가 실시간 편집에 직접 참여(공동 편집)' });
    // 리스너
    j.dcb = (s) => {
      if (!A.join || A.join.noteId !== noteId) return;
      const d = s.exists() ? s.val() : null;
      if (!d || d.active !== true) {
        if (A.join.localEnding) return;
        N.toast('실시간 편집 세션이 종료되었어요.', 'warn');
        cleanupJoin(); N.closeModal(); renderAll(); return;
      }
      A.join.draft = d;
      if (d.liveUpdatedBy && d.liveUpdatedBy !== A.uid && !A.join.pending) {
        A.join.content = N.contentFromSnapshot(d.live);
        renderJoinEditor();
      }
    };
    j.pcb = (s) => {
      if (!A.join) return;
      const map = s.exists() ? s.val() : {};
      const host = $('#joinPresence'); if (!host) return;
      host.innerHTML = Object.keys(map).filter((k) => map[k] && map[k].online === true).map((u) => '<span class="presence-pill role-' + esc(map[u].role || 'user') + '"><span class="dot"></span>' + esc(map[u].email || u) + ' · ' + esc(N.ROLE_LABEL[map[u].role] || map[u].role) + '</span>').join('');
    };
    db.ref('realtimeDrafts/' + noteId).on('value', j.dcb);
    db.ref('realtimePresence/' + noteId).on('value', j.pcb);
    renderJoinEditor();
  }
  function renderJoinEditor() {
    const j = A.join; if (!j) return;
    const t = $('#jeTitle'); if (!t) return;
    t.value = j.content.title || '';
    renderJoinSections(); renderJoinLinks();
  }
  function renderJoinSections() {
    const j = A.join; if (!j) return;
    const host = $('#jeSections'); if (!host) return;
    host.innerHTML = j.content.sections.map((s, i) =>
      '<div class="edit-section" data-sid="' + esc(s.id) + '"><div class="row-top"><input type="text" class="je-sec-heading" data-sid="' + esc(s.id) + '" value="' + esc(s.heading || '') + '" maxlength="200">' +
      '<div class="edit-row-actions"><button type="button" class="btn-glass btn-xs" data-je-sec-up="' + esc(s.id) + '"' + (i === 0 ? ' disabled' : '') + '>↑</button><button type="button" class="btn-glass btn-xs" data-je-sec-down="' + esc(s.id) + '"' + (i === j.content.sections.length - 1 ? ' disabled' : '') + '>↓</button><button type="button" class="btn-glass-danger btn-xs" data-je-sec-del="' + esc(s.id) + '">삭제</button></div></div>' +
      '<textarea class="je-sec-body" data-sid="' + esc(s.id) + '" maxlength="20000">' + esc(s.body || '') + '</textarea></div>'
    ).join('') || '<p class="muted-note">섹션 없음</p>';
  }
  function renderJoinLinks() {
    const j = A.join; if (!j) return;
    const host = $('#jeLinks'); if (!host) return;
    host.innerHTML = j.content.links.map((l) => '<div class="edit-link" data-lid="' + esc(l.id) + '"><div class="row-top"><input type="text" class="je-lnk-label" data-lid="' + esc(l.id) + '" value="' + esc(l.label || '') + '" maxlength="120"><button type="button" class="btn-glass-danger btn-xs" data-je-lnk-del="' + esc(l.id) + '">삭제</button></div><input type="url" class="je-lnk-url" data-lid="' + esc(l.id) + '" value="' + esc(l.url || '') + '" maxlength="2048"></div>').join('') || '<p class="muted-note">링크 없음</p>';
  }
  let joinTimer = null;
  function pushJoinLive() {
    const j = A.join; if (!j || j.localEnding) return;
    j.pending = true;
    if (joinTimer) clearTimeout(joinTimer);
    joinTimer = setTimeout(async () => {
      joinTimer = null;
      if (!A.join || A.join.localEnding) { return; }
      const jj = A.join;
      const snap = N.snapshotFromContent(jj.content);
      const parts = Object.assign({}, (jj.draft && jj.draft.participants) || {});
      const prev = parts[A.uid] || {};
      parts[A.uid] = { email: A.email, role: 'admin', joinedAt: prev.joinedAt || Date.now() };
      try { await db.ref('realtimeDrafts/' + jj.noteId).update({ live: snap, liveUpdatedAt: sv(), liveUpdatedBy: A.uid, participants: parts }); } catch (e) { console.warn('[admin] join live', e && e.code); }
      jj.pending = false;
    }, 320);
  }
  function cleanupJoin() {
    if (!A.join) return;
    const j = A.join;
    try { db.ref('realtimeDrafts/' + j.noteId).off('value', j.dcb); } catch (_) {}
    try { db.ref('realtimePresence/' + j.noteId).off('value', j.pcb); } catch (_) {}
    try { db.ref('realtimePresence/' + j.noteId + '/' + A.uid).set({ online: false, email: A.email, role: 'admin', displayName: '관리자', lastSeen: sv() }); } catch (_) {}
    if (joinTimer) { clearTimeout(joinTimer); joinTimer = null; }
    A.join = null;
  }
  async function leaveJoin(closeModal) {
    const j = A.join; if (!j) return;
    if (joinTimer) { clearTimeout(joinTimer); joinTimer = null; }
    try { await db.ref('realtimePresence/' + j.noteId + '/' + A.uid).set({ online: false, email: A.email, role: 'admin', displayName: '관리자', lastSeen: sv() }); } catch (_) {}
    cleanupJoin();
    if (closeModal) N.closeModal();
    N.toast('실시간 편집에서 나왔어요. 세션은 계속 진행돼요.', 'warn');
  }
  async function endJoinSession() {
    const j = A.join; if (!j || j.saving || j.localEnding) return;
    j.saving = true; j.localEnding = true;
    if (joinTimer) { clearTimeout(joinTimer); joinTimer = null; }
    try {
      const id = j.noteId; const note = Object.assign({}, notes()[id] || {});
      const draftNow = Object.assign({}, j.draft || (A.d.realtimeDrafts || {})[id] || {});
      const content = j.content;
      const newNote = Object.assign({}, note, {
        title: String(content.title || '').slice(0, 200) || '제목 없는 노트',
        singleMode: content.singleMode === true,
        sections: N.sectionsMapForWrite(content.sections, note, A.uid), revNumber: (note.revNumber || draftNow.baseRevNumber || 0) + 1, updatedAt: sv(), updatedBy: A.uid
      });
      const lm = N.linksMapForWrite(content.links, note, A.uid);
      if (Object.keys(lm).length) newNote.links = lm; else delete newNote.links;
      delete newNote.deletedAt; delete newNote.deletedBy;
      await commitAdminNote(id, newNote);
      const rev = newNote.revNumber;
      const parts = Object.assign({}, draftNow.participants || {});
      parts[A.uid] = { email: A.email, role: 'admin', joinedAt: (parts[A.uid] && parts[A.uid].joinedAt) || Date.now() };
      await db.ref('noteHistory/' + id + '/' + revKey(rev)).set({
        revNumber: rev, editType: 'realtime', editorUid: A.uid, editorEmail: A.email, editorRole: 'admin', createdAt: sv(), summary: '실시간 편집',
        before: draftNow.baseSnapshot || N.snapshotOfNote(note), after: N.snapshotFromContent(content, { revNumber: rev }),
        startedBy: draftNow.startedBy || A.uid, startedByEmail: draftNow.startedByEmail || '', startedAt: draftNow.startedAt || Date.now(),
        endedBy: A.uid, endedByEmail: A.email, endedAt: sv(), participants: parts, stopReason: 'normal_end'
      });
      await db.ref('realtimeDrafts/' + id).update({ active: false, stopReason: 'normal_end', stoppedBy: A.uid, stoppedAt: sv(), endedBy: A.uid, endedByEmail: A.email, endedAt: sv() });
      await N.logAdmin('note.realtime_end', { noteId: id, detail: '실시간 편집 종료(관리자 참여 저장)' });
      cleanupJoin(); N.closeModal();
      N.toast('실시간 편집을 종료하고 기록을 저장했어요.', 'success');
    } catch (e) { N.toast('종료하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); if (A.join) { A.join.localEnding = false; A.join.saving = false; } }
  }

  /* ── 강제 중지 모달 ── */
  function openStopModal(noteId) {
    N.openModal(
      '<div class="modal-head"><h3>실시간 편집 중지 · ' + esc(noteTitle(noteId)) + '</h3><button class="btn-glass btn-xs" data-close>닫기</button></div>' +
      '<p class="hero-description">이 세션을 <b>관리자 권한으로 즉시 중지</b>합니다. 어떻게 처리할지 선택해 주세요.</p>' +
      '<div class="modal-actions" style="justify-content:flex-start">' +
      '<button class="btn-glass-success" id="btnStopSave">현재 내용 저장 후 중지</button>' +
      '<button class="btn-glass-danger" id="btnStopDiscard">저장하지 않고 강제 중지</button>' +
      '<button class="btn-glass" data-close>취소</button></div>'
    );
    const bd = $('#noteModal');
    bd.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', N.closeModal));
    $('#btnStopSave').addEventListener('click', async () => { await stopSession(noteId, true); N.closeModal(); });
    $('#btnStopDiscard').addEventListener('click', async () => { await stopSession(noteId, false); N.closeModal(); });
  }
  async function stopSession(noteId, saveFirst) {
    try {
      const snap = await db.ref('realtimeDrafts/' + noteId).once('value');
      if (!snap.exists() || snap.val().active !== true) { N.toast('이미 종료된 세션이에요.', 'warn'); return; }
      const draft = snap.val();
      if (saveFirst) {
        const note = Object.assign({}, notes()[noteId] || {});
        const content = N.contentFromSnapshot(draft.live);
        const newNote = Object.assign({}, note, {
          title: String(content.title || '').slice(0, 200) || '제목 없는 노트', singleMode: content.singleMode === true,
          sections: N.sectionsMapForWrite(content.sections, note, A.uid),
          revNumber: (note.revNumber || draft.baseRevNumber || 0) + 1, updatedAt: sv(), updatedBy: A.uid
        });
        const lm = N.linksMapForWrite(content.links, note, A.uid);
        if (Object.keys(lm).length) newNote.links = lm; else delete newNote.links;
        delete newNote.deletedAt; delete newNote.deletedBy;
        await commitAdminNote(noteId, newNote);
        const rev = newNote.revNumber;
        await db.ref('noteHistory/' + noteId + '/' + revKey(rev)).set({
          revNumber: rev, editType: 'realtime', editorUid: A.uid, editorEmail: A.email, editorRole: 'admin', createdAt: sv(),
          summary: '실시간 편집 (관리자 저장 후 중지)', before: draft.baseSnapshot,
          after: N.snapshotFromContent(content, { revNumber: rev }),
          startedBy: draft.startedBy, startedByEmail: draft.startedByEmail || '', startedAt: draft.startedAt,
          endedBy: A.uid, endedByEmail: A.email, endedAt: sv(), participants: draft.participants || {},
          stoppedByAdmin: true, stopReason: 'admin_save_stop', stoppedBy: A.uid, stoppedAt: sv()
        });
        await db.ref('realtimeDrafts/' + noteId).update({ active: false, stopReason: 'admin_save_stop', stoppedBy: A.uid, stoppedAt: sv(), stoppedByAdmin: true, endedBy: A.uid, endedByEmail: A.email, endedAt: sv() });
        await N.logAdmin('realtime.force_stop', { noteId: noteId, detail: '관리자 실시간 편집 중지: 현재 내용 저장 후 중지 (rev ' + rev + ')' });
        N.toast('현재 내용을 저장하고 실시간 편집을 중지했어요.', 'success');
      } else {
        await db.ref('realtimeDrafts/' + noteId).update({ active: false, stopReason: 'admin_discard_stop', stoppedBy: A.uid, stoppedAt: sv(), stoppedByAdmin: true, endedBy: A.uid, endedByEmail: A.email, endedAt: sv() });
        await N.logAdmin('realtime.force_stop', { noteId: noteId, detail: '관리자 실시간 편집 강제 중지: 저장하지 않고 중지' });
        N.toast('저장하지 않고 실시간 편집을 강제 중지했어요.', 'success');
      }
    } catch (e) { N.toast('중지하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
  }

  /* ════════════════════════════ 공유 승인 대기 ══════════════════════════ */
  function renderShareApprovals() {
    const st = A.d.settings || {};
    $('#qaAutoApproveShare').checked = st.autoApproveShare === true;
    $('#qaAutoApproveShareChanges').checked = st.autoApproveShareChanges === true;
    const shares = A.d.noteShares || {};
    const reqs = [], changes = [];
    Object.keys(shares).forEach((nid) => {
      Object.keys(shares[nid] || {}).forEach((tuid) => {
        const r = shares[nid][tuid]; if (!r || r.deleted !== false) return;
        if (r.status === 'pending_admin') reqs.push({ nid, tuid, r });
        if (r.changeStatus === 'pending_admin' && r.pendingPerms) changes.push({ nid, tuid, r });
      });
    });
    $('#shareApprovalQueue').innerHTML = reqs.length ? reqs.map(({ nid, tuid, r }) => {
      const note = notes()[nid] || {};
      const p = r.perms || {};
      const idp = esc(nid + '|' + tuid);
      return '<div class="approval-card" data-approval="' + idp + '">' +
        '<div class="ac-head"><div><div class="ac-title">' + esc(note.title || noteTitle(nid)) + ' — ' + esc(emailOfUid(tuid) || tuid) + '</div>' +
        '<div class="ac-meta">요청자 ' + esc(r.invitedByEmail || r.invitedBy) + ' · ' + esc(N.fmt(r.updatedAt || r.createdAt)) + ' · noteId ' + esc(nid) + '</div></div><span class="badge badge-amber">관리자 승인 대기</span></div>' +
        '<div class="share-perms" style="margin-top:8px;padding-bottom:0">' +
        '<label class="check"><input type="checkbox" checked disabled> 보기</label>' +
        '<label class="check"><input type="checkbox" class="ap-edit" data-ap="' + idp + '"' + (p.edit ? ' checked' : '') + '> 편집</label>' +
        '<label class="check"><input type="checkbox" class="ap-realtime" data-ap="' + idp + '"' + (p.realtime ? ' checked' : '') + '> 실시간</label>' +
        '<label class="check"><input type="checkbox" class="ap-delete" data-ap="' + idp + '"' + (p.delete ? ' checked' : '') + '> 삭제</label></div>' +
        '<div class="ac-actions"><button class="btn-glass-success btn-sm" data-approve-share="' + idp + '">승인</button>' +
        '<button class="btn-glass-danger btn-sm" data-reject-share="' + idp + '">거절</button></div></div>';
    }).join('') : '<p class="muted-note">승인 대기 중인 공유 요청이 없어요.</p>';
    $('#permChangeQueue').innerHTML = changes.length ? changes.map(({ nid, tuid, r }) => {
      const note = notes()[nid] || {};
      const idp = esc(nid + '|' + tuid);
      return '<div class="approval-card change" data-change="' + idp + '">' +
        '<div class="ac-head"><div><div class="ac-title">' + esc(note.title || noteTitle(nid)) + ' — ' + esc(emailOfUid(tuid) || tuid) + '</div>' +
        '<div class="ac-meta">요청자 ' + esc(emailOfUid(r.changeRequestedBy) || r.changeRequestedBy) + ' · ' + esc(N.fmt(r.changeRequestedAt)) + '</div></div><span class="change-req">권한 변경 요청</span></div>' +
        '<div class="ac-meta"><b>이전 권한</b> ' + esc(permShort(r.perms)) + ' → <b>요청 권한</b> ' + esc(permShort(r.pendingPerms)) + '</div>' +
        '<div class="ac-actions"><button class="btn-glass-success btn-sm" data-approve-change="' + idp + '">변경 승인</button>' +
        '<button class="btn-glass-danger btn-sm" data-reject-change="' + idp + '">변경 거절</button></div></div>';
    }).join('') : '<p class="muted-note">대기 중인 권한 변경 요청이 없어요.</p>';
  }
  // 공유 레코드 + 받은함 미러를 한 번의 원자적 멀티패스 업데이트로 쓴다
  // (updatedAt 등 ServerValue.TIMESTAMP 가 같은 now 로 해석되어 미러 일치 검증을 통과)
  async function writeShareAndInbox(noteId, tuid, share, inbox) {
    const multi = {};
    multi['noteShares/' + noteId + '/' + tuid] = share;
    multi['userShareInbox/' + tuid + '/' + noteId] = inbox;
    await db.ref().update(multi);
  }
  function inboxFromShare(noteId, note, share, updatedAtOverride) {
    return { noteId: noteId, ownerUid: note.ownerUid, ownerEmail: note.ownerEmail || '', status: share.status, adminApproved: share.adminApproved, forced: share.forced, perms: share.perms, invitedBy: share.invitedBy, createdAt: share.createdAt, updatedAt: updatedAtOverride || share.updatedAt, deleted: share.deleted };
  }
  function parsePair(str) { const i = str.indexOf('|'); return [str.slice(0, i), str.slice(i + 1)]; }
  function apPerm(idp) {
    const ed = document.querySelector('.ap-edit[data-ap="' + idp + '"]');
    const rt = document.querySelector('.ap-realtime[data-ap="' + idp + '"]');
    const dl = document.querySelector('.ap-delete[data-ap="' + idp + '"]');
    const edit = ed ? (ed.checked || (rt && rt.checked)) : false, realtime = rt ? rt.checked : false, del = dl ? dl.checked : false;
    return { view: true, edit: edit, realtime: realtime, delete: del };
  }
  async function approveShare(idp) {
    const [nid, tuid] = parsePair(idp);
    const r = ((A.d.noteShares || {})[nid] || {})[tuid]; if (!r) return;
    const note = notes()[nid] || {};
    const perms = apPerm(idp);
    const now = sv();
    const upd = Object.assign({}, r, { status: 'pending_recipient', adminApproved: true, approvedBy: A.uid, approvedByEmail: A.email, approvedAt: now, perms: perms, updatedAt: now });
    const inbox = inboxFromShare(nid, note, upd, now);
    try {
      await writeShareAndInbox(nid, tuid, upd, inbox);
      await N.logAdmin('share.admin_approve', { noteId: nid, targetUid: tuid, targetEmail: emailOfUid(tuid), detail: '공유 요청 승인 · 권한: ' + permShort(perms) });
      N.toast('공유 요청을 승인했어요. 이제 상대가 수락하면 공유돼요.', 'success');
    } catch (e) { N.toast('승인하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
  }
  async function rejectShare(idp) {
    const [nid, tuid] = parsePair(idp);
    const r = ((A.d.noteShares || {})[nid] || {})[tuid]; if (!r) return;
    const note = notes()[nid] || {};
    const now = sv();
    const upd = Object.assign({}, r, { status: 'admin_rejected', deleted: true, deletedAt: now, deletedBy: A.uid, rejectedBy: A.uid, rejectedByEmail: A.email, rejectedAt: now, updatedAt: now });
    const inbox = inboxFromShare(nid, note, upd, now);
    try {
      await writeShareAndInbox(nid, tuid, upd, inbox);
      await N.logAdmin('share.admin_reject', { noteId: nid, targetUid: tuid, targetEmail: emailOfUid(tuid), detail: '공유 요청 거절' });
      N.toast('공유 요청을 거절했어요.', 'success');
    } catch (e) { N.toast('거절하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
  }
  async function decideChange(idp, approve) {
    const [nid, tuid] = parsePair(idp);
    const r = ((A.d.noteShares || {})[nid] || {})[tuid]; if (!r) return;
    const note = notes()[nid] || {};
    const now = sv();
    let upd;
    if (approve) upd = Object.assign({}, r, { perms: r.pendingPerms, changeStatus: 'approved', changeDecidedBy: A.uid, changeDecidedAt: now, updatedAt: now });
    else upd = Object.assign({}, r, { changeStatus: 'rejected', changeDecidedBy: A.uid, changeDecidedAt: now, updatedAt: now });
    const inbox = inboxFromShare(nid, note, upd, now);
    try {
      await writeShareAndInbox(nid, tuid, upd, inbox);
      await N.logAdmin(approve ? 'share.perm_change_approve' : 'share.perm_change_reject', { noteId: nid, targetUid: tuid, detail: approve ? ('권한 변경 승인: ' + permShort(r.perms) + ' → ' + permShort(r.pendingPerms)) : '권한 변경 거절' });
      N.toast(approve ? '권한 변경을 승인했어요.' : '권한 변경을 거절했어요.', 'success');
    } catch (e) { N.toast('처리하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
  }
  async function forceShare(noteId, targetText, perms) {
    const t = await resolveTarget(targetText);
    if (!t || !t.uid) { N.toast('대상 사용자를 찾을 수 없어요.', 'error'); return false; }
    const note = notes()[noteId]; if (!note) { N.toast('노트를 찾을 수 없어요.', 'error'); return false; }
    if (t.uid === note.ownerUid) { N.toast('소유자 본인에게는 강제 공유할 수 없어요.', 'error'); return false; }
    const prev = ((A.d.noteShares || {})[noteId] || {})[t.uid];
    const now = sv();
    const rec = {
      targetUid: t.uid, status: 'accepted', adminApproved: true, forced: true, perms: perms,
      invitedBy: A.uid, invitedByEmail: A.email, createdAt: prev ? prev.createdAt : now, updatedAt: now, deleted: false,
      approvedBy: A.uid, approvedByEmail: A.email, approvedAt: now, grantedBy: A.uid, grantedByEmail: A.email, grantedAt: now
    };
    if (prev && prev.respondedAt) rec.respondedAt = prev.respondedAt;
    const inbox = inboxFromShare(noteId, note, rec, now);
    try {
      await writeShareAndInbox(noteId, t.uid, rec, inbox);
      await N.logAdmin('share.force', { noteId: noteId, targetUid: t.uid, targetEmail: t.email, detail: '강제 공유 (즉시 수락) · 권한: ' + permShort(perms) });
      N.toast('강제 공유했어요. 상대가 즉시 접근할 수 있어요.', 'success');
      return true;
    } catch (e) { N.toast('강제 공유하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); return false; }
  }
  async function forceUnshare(noteId, tuid) {
    const r = ((A.d.noteShares || {})[noteId] || {})[tuid]; if (!r) return;
    const note = notes()[noteId] || {};
    const now = sv();
    const upd = Object.assign({}, r, { status: 'revoked', deleted: true, deletedAt: now, deletedBy: A.uid, revokedBy: A.uid, revokedByEmail: A.email, revokedAt: now, forcedRevoke: true, updatedAt: now });
    const inbox = inboxFromShare(noteId, note, upd, now);
    try {
      await writeShareAndInbox(noteId, tuid, upd, inbox);
      await N.logAdmin('share.force_revoke', { noteId: noteId, targetUid: tuid, targetEmail: emailOfUid(tuid), detail: '강제 공유 해제(소프트)' });
      N.toast('강제 해제했어요.', 'success');
    } catch (e) { N.toast('해제하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
  }
  function openSharePermsModal(idp) {
    const [nid, tuid] = parsePair(idp);
    const r = ((A.d.noteShares || {})[nid] || {})[tuid]; if (!r) return;
    const p = r.perms || {};
    N.openModal(
      '<div class="modal-head"><h3>공유 권한 편집 · ' + esc(emailOfUid(tuid) || tuid) + '</h3><button class="btn-glass btn-xs" data-close>닫기</button></div>' +
      '<form id="asharePermForm" class="stack-form"><div class="share-perms">' +
      '<label class="check"><input type="checkbox" checked disabled> 보기 (고정 ON)</label>' +
      '<label class="check"><input type="checkbox" id="aspEdit"' + (p.edit ? ' checked' : '') + '> 편집</label>' +
      '<label class="check"><input type="checkbox" id="aspRealtime"' + (p.realtime ? ' checked' : '') + '> 실시간 편집</label>' +
      '<label class="check"><input type="checkbox" id="aspDelete"' + (p.delete ? ' checked' : '') + '> 삭제</label></div>' +
      '<div class="status-message error" id="aspMsg" hidden></div>' +
      '<div class="modal-actions"><button type="submit" class="btn-glass-primary">권한 저장</button></div></form>'
    );
    const bd = $('#noteModal'); bd.querySelector('[data-close]').addEventListener('click', N.closeModal);
    $('#aspRealtime').addEventListener('change', () => { if ($('#aspRealtime').checked) $('#aspEdit').checked = true; });
    $('#asharePermForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const rt = $('#aspRealtime').checked; const edit = $('#aspEdit').checked || rt; const del = $('#aspDelete').checked;
      const perms = { view: true, edit: edit, realtime: rt, delete: del };
      const now = sv();
      const upd = Object.assign({}, r, { perms: perms, updatedAt: now });
      const inbox = inboxFromShare(nid, notes()[nid] || {}, upd, now);
      try {
        await writeShareAndInbox(nid, tuid, upd, inbox);
        await N.logAdmin('share.perms_update', { noteId: nid, targetUid: tuid, detail: '관리자 공유 권한 편집: ' + permShort(perms) });
        N.closeModal(); N.toast('공유 권한을 변경했어요.', 'success');
      } catch (err) { const m = $('#aspMsg'); m.hidden = false; m.textContent = '변경하지 못했어요. (' + (err && err.code || 'ERR') + ')'; }
    });
  }

  /* ════════════════════════════ 공유 목록 · 강제 공유 ════════════════════ */
  function fillNoteSelect(sel) {
    const cur = sel.value;
    const ids = Object.keys(notes()).sort((a, b) => ((notes()[b].updatedAt || 0) - (notes()[a].updatedAt || 0)));
    sel.innerHTML = ids.map((id) => '<option value="' + esc(id) + '">' + esc(notes()[id].title || '제목 없음') + ' — ' + esc(notes()[id].ownerEmail || notes()[id].ownerUid) + ' (' + esc(id) + ')</option>').join('');
    if (cur && ids.indexOf(cur) >= 0) sel.value = cur;
  }
  function renderSharesTab() {
    fillNoteSelect($('#fsNote'));
    const q = ($('#shareFilter').value || '').trim().toLowerCase();
    const sf = $('#shareStatusFilter').value;
    const rows = [];
    const shares = A.d.noteShares || {};
    Object.keys(shares).forEach((nid) => Object.keys(shares[nid] || {}).forEach((tuid) => {
      const r = shares[nid][tuid]; if (!r) return;
      const stKey = r.status;
      if (sf !== 'all' && stKey !== sf) return;
      const hay = [noteTitle(nid), nid, tuid, emailOfUid(tuid), r.invitedByEmail, r.grantedByEmail].join(' ').toLowerCase();
      if (q && hay.indexOf(q) < 0) return;
      rows.push({ nid, tuid, r });
    }));
    rows.sort((a, b) => (b.r.updatedAt || 0) - (a.r.updatedAt || 0));
    $('#sharesTbody').innerHTML = rows.length ? rows.map(({ nid, tuid, r }) => {
      const note = notes()[nid] || {};
      const active = r.deleted === false && r.status !== 'revoked';
      const idp = esc(nid + '|' + tuid);
      let chg = '';
      if (r.changeStatus === 'pending_admin' && r.pendingPerms) chg = '<span class="change-req">요청: ' + esc(permShort(r.perms)) + ' → ' + esc(permShort(r.pendingPerms)) + '</span>';
      else if (r.changeStatus === 'approved') chg = '<span class="badge badge-green">변경 승인됨</span>';
      else if (r.changeStatus === 'rejected') chg = '<span class="badge badge-red">변경 거절됨</span>';
      return '<tr data-share-row="' + idp + '"><td><b>' + esc(note.title || noteTitle(nid)) + '</b> <button type="button" class="copy-pill" data-copy="' + esc(nid) + '" title="노트 ID 복사">ID</button><div class="mono" style="font-size:10px;color:#8a93a3">' + esc(nid) + '</div></td>' +
        '<td>' + esc(note.ownerEmail || note.ownerUid || '-') + '</td>' +
        '<td>' + esc(emailOfUid(tuid) || tuid) + ' <button type="button" class="copy-pill" data-copy="' + esc(tuid) + '" title="UID 복사">복사</button><div class="mono" style="font-size:10px;color:#8a93a3">' + esc(tuid) + '</div></td>' +
        '<td>' + N.shareBadge(r) + '</td><td>' + N.permBadges(r.perms) + '</td><td>' + chg + '</td>' +
        '<td>' + esc(N.fmt(r.updatedAt)) + '</td>' +
        '<td><div class="share-actions">' + (active ? '<button class="btn-glass btn-xs" data-share-edit-perms="' + idp + '">권한 편집</button><button class="btn-glass-danger btn-xs" data-force-revoke="' + idp + '">강제 해제</button>' : '—') + '</div></td></tr>';
    }).join('') : '<tr><td colspan="8" class="muted-note">조건에 맞는 공유가 없어요.</td></tr>';
  }
  async function submitForceShareTop(e) {
    e.preventDefault();
    const nid = $('#fsNote').value;
    const target = $('#fsTarget').value.trim();
    const rt = $('#fsPermRealtime').checked; const edit = $('#fsPermEdit').checked || rt; const del = $('#fsPermDelete').checked;
    if (!nid || !target) { N.toast('노트와 대상을 선택해 주세요.', 'error'); return; }
    const perms = { view: true, edit: edit, realtime: rt, delete: del };
    const ok = await forceShare(nid, target, perms);
    if (ok) $('#fsTarget').value = '';
  }
  async function submitForceOpen(e) {
    e.preventDefault();
    const title = $('#foTitle').value.trim() || '강제 공유 노트';
    const ownerText = $('#foOwner').value.trim();
    const collabText = $('#foCollabs').value.trim();
    const body = $('#foBody').value;
    const rt = $('#foPermRealtime').checked; const edit = $('#foPermEdit').checked || rt; const del = $('#foPermDelete').checked;
    const perms = { view: true, edit: edit, realtime: rt, delete: del };
    let ownerUid = A.uid, ownerEmail = A.email;
    if (ownerText) {
      const t = await resolveTarget(ownerText);
      if (!t || !t.uid) { N.toast('소유자를 찾을 수 없어요.', 'error'); return; }
      ownerUid = t.uid; ownerEmail = t.email || emailOfUid(ownerUid);
    }
    const collabs = [];
    for (const part of collabText.split(',').map((x) => x.trim()).filter(Boolean)) {
      const t = await resolveTarget(part);
      if (!t || !t.uid) { N.toast('공동 편집자를 찾을 수 없어요: ' + part, 'error'); return; }
      if (t.uid !== ownerUid && !collabs.some((c) => c.uid === t.uid)) collabs.push(t);
    }
    if (!ownerText) { const selfCollab = collabs.find((c) => c.uid === A.uid); if (selfCollab) { /* admin is owner and collaborator – skip self share */ collabs.splice(collabs.indexOf(selfCollab), 1); } }
    try {
      const id = N.newId('n'); const secId = N.newId('s');
      const now = sv();
      const note = {
        ownerUid: ownerUid, ownerEmail: ownerEmail || '', title: title.slice(0, 200),
        sections: { [secId]: { id: secId, heading: '내용', body: body.slice(0, 20000), order: 0, deleted: false } },
        revNumber: 1, createdAt: now, updatedAt: now, createdBy: A.uid, createdByAdmin: A.uid, updatedBy: A.uid, deleted: false, forcedOpen: true
      };
      await db.ref('notes/' + id).set(note);
      await db.ref('userNotes/' + ownerUid + '/' + id).set({ active: true, deleted: false, updatedAt: sv() });
      for (const c of collabs) {
        const sh = { targetUid: c.uid, status: 'accepted', adminApproved: true, forced: true, perms: perms, invitedBy: A.uid, invitedByEmail: A.email, createdAt: now, updatedAt: now, deleted: false, approvedBy: A.uid, approvedByEmail: A.email, approvedAt: now, grantedBy: A.uid, grantedByEmail: A.email, grantedAt: now };
        const inbox = { noteId: id, ownerUid: ownerUid, ownerEmail: ownerEmail || '', status: 'accepted', adminApproved: true, forced: true, perms: perms, invitedBy: A.uid, createdAt: now, updatedAt: now, deleted: false };
        await writeShareAndInbox(id, c.uid, sh, inbox);
      }
      await db.ref('noteHistory/' + id + '/' + revKey(1)).set({ revNumber: 1, editType: 'normal', editorUid: A.uid, editorEmail: A.email, editorRole: 'admin', createdAt: sv(), summary: '강제 공유 노트 개설', before: N.emptySnapshot(), after: N.snapshotOfNote(note) });
      await N.logAdmin('note.force_open', { noteId: id, targetUid: ownerUid, targetEmail: ownerEmail, detail: '강제 공유 노트 개설 · 공동 편집자 ' + collabs.length + '명' });
      for (const c of collabs) await N.logAdmin('share.force', { noteId: id, targetUid: c.uid, targetEmail: c.email, detail: '강제 공유(강제 개설 노트) · 권한: ' + permShort(perms) });
      N.toast('강제 공유 노트를 개설했어요. 소유자와 공동 편집자가 바로 접근할 수 있어요.', 'success');
      $('#foTitle').value = ''; $('#foOwner').value = ''; $('#foCollabs').value = ''; $('#foBody').value = '';
      A.selNoteId = id; switchTab('notes');
    } catch (e) { N.toast('강제 공유 노트를 개설하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
  }

  /* ════════════════════════════ 외부 공개 링크 ══════════════════════════ */
  function renderPublicLinksTab() {
    fillNoteSelect($('#plNote'));
    const links = A.d.publicLinks || {};
    const keys = Object.keys(links).sort((a, b) => (links[b].updatedAt || 0) - (links[a].updatedAt || 0));
    $('#publicLinksTbody').innerHTML = keys.length ? keys.map((slug) => {
      const l = links[slug] || {};
      const active = l.deleted !== true && l.active === true;
      const expired = l.expiresAt > 0 && l.expiresAt <= Date.now();
      const url = location.origin + '/share/?p=' + encodeURIComponent(slug);
      return '<tr data-pl-row="' + esc(slug) + '"><td class="mono"><b>' + esc(slug) + '</b></td><td>' + esc(noteTitle(l.noteId)) + ' <button type="button" class="copy-pill" data-copy="' + esc(l.noteId) + '" title="노트 ID 복사">ID</button></td>' +
        '<td><a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(url) + '</a> <button type="button" class="copy-pill" data-copy="' + esc(url) + '" title="공개 링크 복사">링크 복사</button></td>' +
        '<td>' + N.permBadges(Object.assign({}, l.perms, { realtime: l.perms && l.perms.realtime, delete: false })) + '</td>' +
        '<td>' + (active ? (expired ? '<span class="badge badge-red">만료됨</span>' : '<span class="badge badge-green">공개 중</span>') : '<span class="badge badge-slate">해제됨</span>') + '</td>' +
        '<td>' + (l.expiresAt > 0 ? esc(N.fmt(l.expiresAt, true)) : '없음') + '</td>' +
        '<td><div class="share-actions">' + (active ? '<button class="btn-glass btn-xs" data-pl-edit="' + esc(slug) + '">권한 편집</button><button class="btn-glass-danger btn-xs" data-pl-revoke="' + esc(slug) + '">해제</button>' : '—') + '</div></td></tr>';
    }).join('') : '<tr><td colspan="7" class="muted-note">아직 외부 공개 링크가 없어요.</td></tr>';
  }
  async function createPublicLink(e) {
    e.preventDefault();
    const msg = $('#plMsg'); msg.hidden = true;
    const fail = (t) => { msg.hidden = false; msg.textContent = t; };
    const nid = $('#plNote').value;
    const slug = $('#plSlug').value.trim();
    if (!N.SUGGESTED_SLUG_RE.test(slug)) return fail('slug 는 3~40자의 영문·숫자·-·_ 만 사용할 수 있어요.');
    if ((A.d.publicLinks || {})[slug]) return fail('이미 사용 중인 slug 예요. 다른 주소 끝부분을 입력해 주세요.');
    const note = notes()[nid]; if (!note) return fail('노트를 선택해 주세요.');
    const rt = $('#plPermRealtime').checked; const edit = $('#plPermEdit').checked || rt;
    const perms = { view: true, edit: edit, realtime: rt };
    let expiresAt = 0;
    const expVal = $('#plExpires').value;
    if (expVal) { const t = new Date(expVal).getTime(); if (!isFinite(t) || t <= Date.now()) return fail('만료 일시는 미래여야 해요.'); expiresAt = t; }
    const now = sv();
    try {
      await db.ref('publicLinks/' + slug).set({ noteId: nid, slug: slug, perms: perms, active: true, deleted: false, expiresAt: expiresAt, createdBy: A.uid, createdByEmail: A.email, createdAt: now, updatedAt: now });
      // notes/{noteId}/publicSlug (관리자 전용 필드) — rev 증가와 함께 기록
      const newNote = Object.assign({}, note, { publicSlug: slug, revNumber: (note.revNumber || 0) + 1, updatedAt: sv(), updatedBy: A.uid });
      await commitAdminNote(nid, newNote);
      await db.ref('noteHistory/' + nid + '/' + revKey(newNote.revNumber)).set({ revNumber: newNote.revNumber, editType: 'normal', editorUid: A.uid, editorEmail: A.email, editorRole: 'admin', createdAt: sv(), summary: '외부 공개 링크 연결', before: N.snapshotOfNote(note), after: N.snapshotOfNote(newNote) });
      await N.logAdmin('publiclink.create', { noteId: nid, detail: '외부 공개 링크 생성: /share/?p=' + slug + ' · 권한 ' + permShort(Object.assign({}, perms, { delete: false })) });
      N.toast('외부 공개 링크를 만들었어요: /share/?p=' + slug, 'success');
      $('#plSlug').value = '';
    } catch (err) { fail('링크를 만들지 못했어요. (' + (err && err.code || 'ERR') + ')'); }
  }
  function openPublicLinkPermModal(slug) {
    const l = (A.d.publicLinks || {})[slug]; if (!l) return;
    const p = l.perms || {};
    N.openModal(
      '<div class="modal-head"><h3>외부 공개 링크 권한 편집 · /share/?p=' + esc(slug) + '</h3><button class="btn-glass btn-xs" data-close>닫기</button></div>' +
      '<form id="plPermForm" class="stack-form"><div class="share-perms">' +
      '<label class="check"><input type="checkbox" checked disabled> 보기 (고정 ON)</label>' +
      '<label class="check"><input type="checkbox" id="plpEdit"' + (p.edit ? ' checked' : '') + '> 편집</label>' +
      '<label class="check"><input type="checkbox" id="plpRealtime"' + (p.realtime ? ' checked' : '') + '> 실시간 편집</label></div>' +
      '<div class="status-message error" id="plpMsg" hidden></div>' +
      '<div class="modal-actions"><button type="submit" class="btn-glass-primary">저장</button></div></form>'
    );
    const bd = $('#noteModal'); bd.querySelector('[data-close]').addEventListener('click', N.closeModal);
    $('#plpRealtime').addEventListener('change', () => { if ($('#plpRealtime').checked) $('#plpEdit').checked = true; });
    $('#plPermForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const rt = $('#plpRealtime').checked; const edit = $('#plpEdit').checked || rt;
      const perms = { view: true, edit: edit, realtime: rt };
      try {
        await db.ref('publicLinks/' + slug).set(Object.assign({}, l, { perms: perms, updatedAt: sv() }));
        await N.logAdmin('publiclink.update', { noteId: l.noteId, detail: '외부 공개 링크 권한 변경: ' + slug + ' → ' + permShort(Object.assign({}, perms, { delete: false })) });
        N.closeModal(); N.toast('외부 공개 링크 권한을 변경했어요.', 'success');
      } catch (err) { const m = $('#plpMsg'); m.hidden = false; m.textContent = '변경하지 못했어요. (' + (err && err.code || 'ERR') + ')'; }
    });
  }
  async function revokePublicLink(slug) {
    const l = (A.d.publicLinks || {})[slug]; if (!l) return;
    try {
      await db.ref('publicLinks/' + slug).set(Object.assign({}, l, { active: false, deleted: true, updatedAt: sv() }));
      // notes.publicSlug 를 빈 문자열로 (관리자 전용 · 하드 삭제 아님)
      const note = notes()[l.noteId];
      if (note && note.publicSlug === slug) {
        const newNote = Object.assign({}, note, { publicSlug: '', revNumber: (note.revNumber || 0) + 1, updatedAt: sv(), updatedBy: A.uid });
        await commitAdminNote(l.noteId, newNote);
        await db.ref('noteHistory/' + l.noteId + '/' + revKey(newNote.revNumber)).set({ revNumber: newNote.revNumber, editType: 'normal', editorUid: A.uid, editorEmail: A.email, editorRole: 'admin', createdAt: sv(), summary: '외부 공개 링크 해제', before: N.snapshotOfNote(note), after: N.snapshotOfNote(newNote) });
      }
      await N.logAdmin('publiclink.revoke', { noteId: l.noteId, detail: '외부 공개 링크 해제: ' + slug });
      N.toast('외부 공개 링크를 해제했어요.', 'success');
    } catch (e) { N.toast('해제하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
  }

  /* ════════════════════════════ 회원 · 가입 승인 ═════════════════════════ */
  function noteCountOwned(uid) { return Object.keys(notes()).filter((id) => notes()[id].ownerUid === uid && notes()[id].deleted !== true).length; }
  function effectiveLimitOf(uid) {
    if (roleOf(uid) === 'admin') return -1;
    const m = (A.d.userModeration || {})[uid];
    if (m && typeof m.maxNotesOverride === 'number' && m.maxNotesOverride >= 0) return m.maxNotesOverride;
    const g = (A.d.settings || {}).maxNotesPerUser;
    return typeof g === 'number' ? g : 10;
  }
  function modStatusOf(uid) {
    const m = (A.d.userModeration || {})[uid];
    const e = N.evalModeration(m || {});
    return e;
  }
  function modStatusBadge(uid) {
    const e = modStatusOf(uid);
    if (!e.blocked) return '<span class="badge badge-green">정상</span>';
    if (e.type === 'ban') return '<span class="badge badge-red">차단' + (e.until ? ' (' + esc(N.dur(e.until - Date.now())) + ')' : ' (영구)') + '</span>';
    return '<span class="badge badge-amber">타임아웃 (' + esc(N.dur(e.until - Date.now())) + ')</span>';
  }
  function renderUsersTab() {
    const st = A.d.settings || {};
    const cb = $('#autoApproveToggle');
    if (document.activeElement !== cb) cb.checked = st.autoApproveSignup === true;
    const users = A.d.users || {};
    const queueIds = Object.keys(A.d.signupQueue || {});
    const pendingIds = Object.keys(users).filter((u) => users[u].status === 'pending');
    const pendSet = Array.from(new Set(queueIds.concat(pendingIds)));
    $('#pendingUsersCount').textContent = pendSet.length;
    $('#pendingQueue').innerHTML = pendSet.length ? pendSet.map((uid) => {
      const u = users[uid] || (A.d.signupPending || {})[uid] || {};
      return '<div class="approval-card" data-pending-user="' + esc(uid) + '"><div class="ac-head"><div><div class="ac-title">' + esc(u.email || uid) + ' · ' + esc(u.displayName || '') + '</div>' +
        '<div class="ac-meta">uid ' + esc(uid) + ' · 신청 ' + esc(N.fmt(u.createdAt || u.updatedAt)) + '</div></div><span class="badge badge-amber">승인 대기</span></div>' +
        '<div class="ac-actions"><button class="btn-glass-success btn-sm" data-approve-user="' + esc(uid) + '">승인</button>' +
        '<button class="btn-glass-danger btn-sm" data-reject-user="' + esc(uid) + '">거절</button></div></div>';
    }).join('') : '<p class="muted-note">승인 대기 중인 회원이 없어요.</p>';
    const ids = Object.keys(users).sort((a, b) => (users[a].createdAt || 0) - (users[b].createdAt || 0));
    $('#usersTbody').innerHTML = ids.map((uid) => {
      const u = users[uid]; const role = roleOf(uid);
      const cnt = noteCountOwned(uid); const lim = effectiveLimitOf(uid);
      const isAdminAcc = role === 'admin';
      const stBadge = u.status === 'approved' ? '<span class="badge badge-green">승인</span>' : u.status === 'pending' ? '<span class="badge badge-amber">대기</span>' : '<span class="badge badge-red">거부</span>';
      return '<tr data-user-row="' + esc(uid) + '"><td>' + esc(u.email) + '</td><td>' + esc(u.displayName || '') + '</td>' +
        '<td><span class="badge role-' + esc(role) + '">' + esc(N.ROLE_LABEL[role] || role) + '</span></td>' +
        '<td>' + stBadge + ' ' + modStatusBadge(uid) + (u.selfApproved === true ? ' <span class="badge badge-violet">본인 승인</span>' : '') + (u.autoApproved === true ? ' <span class="badge badge-indigo">자동 승인</span>' : '') + '</td>' +
        '<td>' + cnt + ' / ' + (lim === -1 ? '∞' : lim) + '</td>' +
        '<td class="mono" style="font-size:11px">' + esc(uid) + ' <button type="button" class="copy-pill" data-copy="' + esc(uid) + '" title="UID 복사">복사</button></td>' +
        '<td><div class="share-actions">' + (isAdminAcc ? '<span class="badge badge-slate">관리자 보호</span>' : (
          '<button class="btn-glass btn-xs" data-user-status="approved" data-uid="' + esc(uid) + '">승인</button>' +
          '<button class="btn-glass btn-xs" data-user-status="pending" data-uid="' + esc(uid) + '">대기</button>' +
          '<button class="btn-glass btn-xs" data-user-status="rejected" data-uid="' + esc(uid) + '">거부</button>' +
          '<button class="btn-glass btn-xs" data-mod-user-timeout="' + esc(uid) + '">타임아웃</button>' +
          '<button class="btn-glass-danger btn-xs" data-mod-user-ban="' + esc(uid) + '">차단</button>' +
          '<button class="btn-glass-success btn-xs" data-mod-user-release="' + esc(uid) + '">해제</button>'
        )) + '</div></td></tr>';
    }).join('') || '<tr><td colspan="7" class="muted-note">회원이 없어요.</td></tr>';
  }
  async function toggleAutoApprove(checked) {
    try {
      await db.ref('settings/autoApproveSignup').set(checked === true);
      await db.ref('settings/updatedAt').set(sv());
      await db.ref('settings/updatedBy').set(A.uid);
      await N.logAdmin('signup.autoapprove_toggle', { detail: '회원가입 자동 승인 ' + (checked ? 'ON' : 'OFF') });
      N.toast('회원가입 자동 승인을 ' + (checked ? '켰어요' : '껐어요') + '.', 'success');
    } catch (e) { N.toast('변경하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
  }
  async function setUserStatus(uid, status) {
    const u = (A.d.users || {})[uid]; if (!u) return;
    if (roleOf(uid) === 'admin' && status !== 'approved') { N.toast('관리자 계정은 대기/거부로 바꿀 수 없어요. (보호)', 'error'); return; }
    const sp = (A.d.signupPending || {})[uid];
    try {
      await db.ref('users/' + uid).set(Object.assign({}, u, { status: status, updatedAt: sv() }));
      if (sp) { await db.ref('signupPending/' + uid).set(Object.assign({}, sp, { status: status, updatedAt: sv() })); }
      const ev = status === 'approved' ? 'signup.approve' : status === 'rejected' ? 'signup.reject' : 'signup.pending';
      await N.logAdmin(ev, { targetUid: uid, targetEmail: u.email, detail: '가입 상태 변경 → ' + status });
      N.toast('가입 상태를 변경했어요: ' + status, 'success');
    } catch (e) { N.toast('변경하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
  }

  /* ── 한도 상향 요청 ── */
  function renderLimitRequestsTab() {
    const reqs = A.d.limitRequests || {};
    const list = Object.keys(reqs).map((id) => Object.assign({ _id: id }, reqs[id])).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const pending = list.filter((r) => r.status === 'pending');
    const decided = list.filter((r) => r.status !== 'pending');
    $('#limitReqPending').innerHTML = pending.length ? pending.map((r) => {
      const u = (A.d.users || {})[r.uid] || {};
      return '<div class="approval-card" data-limit-request="' + esc(r._id) + '"><div class="ac-head"><div><div class="ac-title">' + esc(r.email || u.email || r.uid) + ' — ' + esc(r.currentLimit) + ' → ' + esc(r.requestedLimit) + '개</div>' +
        '<div class="ac-meta">uid ' + esc(r.uid) + ' · ' + esc(N.fmt(r.createdAt)) + ' · 사유: ' + esc(r.reason || '-') + '</div></div><span class="badge badge-amber">요청 대기</span></div>' +
        '<div class="ac-actions"><label class="check">승인 한도 <input type="number" class="lr-approve-input" data-limit-input="' + esc(r._id) + '" min="0" max="500" value="' + esc(r.requestedLimit) + '" style="width:92px;height:34px"></label>' +
        '<button class="btn-glass-success btn-sm" data-limit-approve="' + esc(r._id) + '">승인</button>' +
        '<button class="btn-glass-danger btn-sm" data-limit-reject="' + esc(r._id) + '">거절</button></div></div>';
    }).join('') : '<p class="muted-note">대기 중인 한도 상향 요청이 없어요.</p>';
    $('#limitReqDecidedTbody').innerHTML = decided.length ? decided.map((r) =>
      '<tr><td>' + esc(r.email || r.uid) + '</td><td>' + esc(r.currentLimit) + ' → ' + esc(r.requestedLimit) + '</td><td>' + (r.status === 'approved' ? '<span class="badge badge-green">승인 (' + esc(r.approvedLimit) + ')</span>' : r.status === 'rejected' ? '<span class="badge badge-red">거절</span>' : '<span class="badge badge-slate">' + esc(r.status) + '</span>') + '</td><td>' + esc(r.decidedByEmail || r.decidedBy || '-') + ' · ' + esc(N.fmt(r.decidedAt)) + '</td><td>' + esc(r.reason || '') + '</td><td>' + esc(r.adminNote || '') + '</td></tr>'
    ).join('') : '<tr><td colspan="6" class="muted-note">처리된 요청이 없어요.</td></tr>';
  }
  function modBaseRec(uid) {
    const cur = (A.d.userModeration || {})[uid];
    if (cur) return JSON.parse(JSON.stringify(cur));
    return { banned: false, banReason: '', banBy: '', banAt: 0, banUntil: 0, timeoutUntil: 0, timeoutReason: '', timeoutBy: '', timeoutAt: 0 };
  }
  async function approveLimitRequest(reqId) {
    const r = (A.d.limitRequests || {})[reqId]; if (!r) return;
    const input = document.querySelector('.lr-approve-input[data-limit-input="' + reqId + '"]');
    const val = input ? parseInt(input.value, 10) : r.requestedLimit;
    if (!Number.isInteger(val) || val < 0 || val > 500) { N.toast('0~500 사이의 정수를 입력해 주세요.', 'error'); return; }
    const rec = modBaseRec(r.uid);
    rec.maxNotesOverride = val; rec.updatedAt = sv(); rec.updatedBy = A.uid;
    try {
      await db.ref('userModeration/' + r.uid).set(rec);
      await db.ref('limitRequests/' + reqId).set(Object.assign({}, r, { status: 'approved', approvedLimit: val, decidedBy: A.uid, decidedByEmail: A.email, decidedAt: sv(), updatedAt: sv() }));
      await N.logAdmin('limit.approve', { targetUid: r.uid, targetEmail: r.email, detail: '노트 한도 상향 승인: ' + r.currentLimit + ' → ' + val });
      await N.logAdmin('user.limit_override', { targetUid: r.uid, targetEmail: r.email, detail: '개별 노트 한도 override = ' + val });
      N.toast('한도 상향을 승인했어요. (' + val + '개)', 'success');
    } catch (e) { N.toast('승인하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
  }
  async function rejectLimitRequest(reqId) {
    const r = (A.d.limitRequests || {})[reqId]; if (!r) return;
    try {
      await db.ref('limitRequests/' + reqId).set(Object.assign({}, r, { status: 'rejected', deleted: true, deletedAt: sv(), deletedBy: A.uid, decidedBy: A.uid, decidedByEmail: A.email, decidedAt: sv(), updatedAt: sv() }));
      await N.logAdmin('limit.reject', { targetUid: r.uid, targetEmail: r.email, detail: '노트 한도 상향 거절: ' + r.currentLimit + ' → ' + r.requestedLimit });
      N.toast('한도 상향 요청을 거절했어요.', 'success');
    } catch (e) { N.toast('거절하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
  }

  /* ════════════════════════════ 전체 계정 표 (Excel) ═════════════════════ */
  function lastAccessMap() {
    const map = {};
    Object.values(A.d.accessLogs || {}).forEach((l) => { if (l && l.uid) { const t = l.ts || 0; if (!map[l.uid] || t > map[l.uid]) map[l.uid] = t; } });
    return map;
  }
  function buildAccountRows() {
    const users = A.d.users || {}, roles = A.d.roles || {}, mods = A.d.userModeration || {}, dirs = A.d.userDirectory || {};
    const la = lastAccessMap();
    const gLim = typeof (A.d.settings || {}).maxNotesPerUser === 'number' ? A.d.settings.maxNotesPerUser : 10;
    const grl = (A.d.settings || {}).realtimeLimits || {};
    const rows = Object.keys(users).map((uid) => {
      const u = users[uid] || {}; const role = roles[uid] || 'user'; const m = mods[uid] || {};
      const cnt = noteCountOwned(uid);
      const ovr = typeof m.maxNotesOverride === 'number' ? m.maxNotesOverride : -1;
      const eff = role === 'admin' ? -1 : (ovr >= 0 ? ovr : gLim);
      const rt = m.realtimeLimitsOverride || null;
      const rtTxt = role === 'admin' ? '제한 없음' : (rt ? ('일 ' + rt.daily + ' / 주 ' + rt.weekly + ' / 월 ' + rt.monthly + ' / ' + rt.sessionMinutes + '분') : '기본값');
      const e = N.evalModeration(m);
      const modTxt = e.blocked ? (e.type === 'ban' ? '차단' : '타임아웃') : '정상';
      const dir = dirs[uid] || {};
      return {
        uid: uid, displayName: u.displayName || dir.displayName || '', email: u.email || dir.email || '',
        role: role, status: u.status || '', notes: cnt, limit: eff, override: ovr, rt: rtTxt, rtObj: rt,
        mod: modTxt, modRaw: m, createdAt: u.createdAt || 0, lastAccess: la[uid] || 0, memo: m.adminMemo || '',
        selfApproved: u.selfApproved === true, autoApproved: u.autoApproved === true
      };
    });
    return rows;
  }
  function filteredAccountRows() {
    const q = ($('#accSearch').value || '').trim().toLowerCase();
    const rf = $('#accRole').value, sf = $('#accStatus').value, mf = $('#accMod').value;
    let rows = A.accRows;
    if (rf) rows = rows.filter((r) => r.role === rf);
    if (sf) rows = rows.filter((r) => r.status === sf);
    if (mf === 'clean') rows = rows.filter((r) => r.mod === '정상');
    else if (mf) rows = rows.filter((r) => r.modRaw && ((mf === 'banned' && N.evalModeration(r.modRaw).type === 'ban') || (mf === 'timeout' && N.evalModeration(r.modRaw).type === 'timeout')));
    if (q) rows = rows.filter((r) => (r.displayName + ' ' + r.email + ' ' + r.uid + ' ' + r.memo).toLowerCase().indexOf(q) >= 0);
    return rows;
  }
  function sortedAccountRows() {
    const { key, dir } = A.accSort;
    const rows = filteredAccountRows().slice();
    rows.sort((a, b) => {
      const va = a[key], vb = b[key];
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dir;
      return String(va === undefined ? '' : va).localeCompare(String(vb === undefined ? '' : vb)) * dir;
    });
    return rows;
  }
  function bulkTargets() {
    const rows = sortedAccountRows().filter((r) => r.role !== 'admin');
    const sel = rows.filter((r) => A.accSel[r.uid]);
    return sel.length ? sel : rows;
  }
  function renderAccountsTab() {
    A.accRows = buildAccountRows();
    const rows = sortedAccountRows();
    // 헤더 정렬 표시
    $$('#accountsTable th[data-acc-sort]').forEach((th) => {
      const k = th.dataset.accSort;
      const base = th.textContent.replace(/[▲▼]\s*$/, '').trim();
      th.innerHTML = esc(base) + (A.accSort.key === k ? ' <span class="sort-mark">' + (A.accSort.dir === 1 ? '▲' : '▼') + '</span>' : '');
    });
    const filteredIds = filteredAccountRows().map((r) => r.uid).filter((u) => roleOf(u) !== 'admin');
    const selAll = $('#accSelectAll');
    selAll.checked = filteredIds.length > 0 && filteredIds.every((u) => A.accSel[u]);
    // 선택 상태 정리(사라진 uid 제거)
    const allIds = new Set(A.accRows.map((r) => r.uid));
    Object.keys(A.accSel).forEach((u) => { if (!allIds.has(u)) delete A.accSel[u]; });
    $('#accountsTbody').innerHTML = rows.map((r) => {
      const sel = !!A.accSel[r.uid];
      const rtTxt = r.role === 'admin' ? '제한 없음' : (r.rtObj ? ('일 ' + r.rtObj.daily + ' / 주 ' + r.rtObj.weekly + ' / 월 ' + r.rtObj.monthly + ' / ' + r.rtObj.sessionMinutes + '분') : '기본값');
      const stBadge = r.status === 'approved' ? '<span class="badge badge-green">승인</span>' : r.status === 'pending' ? '<span class="badge badge-amber">대기</span>' : '<span class="badge badge-red">거부</span>';
      const modBadge = r.mod === '정상' ? '<span class="badge badge-green">정상</span>' : r.mod === '차단' ? '<span class="badge badge-red">차단</span>' : '<span class="badge badge-amber">타임아웃</span>';
      return '<tr data-acc-uid="' + esc(r.uid) + '" class="' + (sel ? 'selected' : '') + '">' +
        '<td class="acc-check-col"><input type="checkbox" class="acc-chk" data-acc-chk="' + esc(r.uid) + '"' + (sel ? ' checked' : '') + (r.role === 'admin' ? ' disabled' : '') + '></td>' +
        '<td class="uid-cell" data-uid-copy="' + esc(r.uid) + '" title="클릭하여 복사">' + esc(r.uid) + ' <button type="button" class="copy-pill" data-copy="' + esc(r.uid) + '" title="UID 복사">복사</button></td>' +
        '<td>' + esc(r.displayName) + '</td><td>' + esc(r.email) + '</td>' +
        '<td><span class="badge role-' + esc(r.role) + '">' + esc(N.ROLE_LABEL[r.role] || r.role) + '</span></td>' +
        '<td>' + stBadge + (r.selfApproved ? ' <span class="badge badge-violet">본인 승인</span>' : '') + (r.autoApproved ? ' <span class="badge badge-indigo">자동 승인</span>' : '') + '</td>' +
        '<td>' + r.notes + '</td><td>' + (r.limit === -1 ? '무제한' : r.limit) + '</td>' +
        '<td class="cell-edit" data-acc-edit-limit="' + esc(r.uid) + '">' + (r.override === -1 ? '기본' : r.override) + '</td>' +
        '<td>' + esc(rtTxt) + '</td><td>' + modBadge + '</td>' +
        '<td>' + esc(N.fmt(r.createdAt, false)) + '</td><td>' + esc(r.lastAccess ? N.fmt(r.lastAccess, true) : '-') + '</td>' +
        '<td class="memo-cell cell-edit" data-acc-edit-memo="' + esc(r.uid) + '" title="클릭하여 편집">' + esc(r.memo || '메모 없음') + '</td></tr>';
    }).join('') || '<tr><td colspan="14" class="muted-note">조건에 맞는 계정이 없어요.</td></tr>';
    const targets = bulkTargets();
    $('#bulkPreview').textContent = (Object.keys(A.accSel).filter((u) => allIds.has(u) && roleOf(u) !== 'admin').length ? Object.keys(A.accSel).filter((u) => allIds.has(u) && roleOf(u) !== 'admin').length + '명 선택' : '전체(비관리자)') + ' → ' + targets.length + '명 일괄 적용 대상';
  }
  async function bulkMaxNotes() {
    const mode = $('#bulkMode').value;
    const raw = $('#bulkValue').value;
    const val = parseInt(raw, 10);
    if (mode !== 'reset' && !Number.isInteger(val)) { N.toast('값을 숫자로 입력해 주세요.', 'error'); return; }
    const targets = bulkTargets();
    if (!targets.length) { N.toast('대상 사용자가 없어요.', 'error'); return; }
    const gLim = typeof (A.d.settings || {}).maxNotesPerUser === 'number' ? A.d.settings.maxNotesPerUser : 10;
    const now = sv();
    const multi = {}; let applied = 0;
    for (const t of targets) {
      const rec = modBaseRec(t.uid);
      let nv;
      if (mode === 'set') nv = Math.max(0, Math.min(500, val));
      else if (mode === 'adjust') { const base = typeof rec.maxNotesOverride === 'number' && rec.maxNotesOverride >= 0 ? rec.maxNotesOverride : gLim; nv = Math.max(0, Math.min(500, base + val)); }
      else nv = -1;
      rec.maxNotesOverride = nv; rec.updatedAt = now; rec.updatedBy = A.uid;
      multi['userModeration/' + t.uid] = rec; applied++;
    }
    const lk = N.pushKey('adminLogs');
    multi['adminLogs/' + lk] = { event: 'admin.bulk_limit_update', actorUid: A.uid, actorEmail: A.email, actorRole: 'admin', ts: now, detail: ('일괄 노트 한도: ' + mode + ' ' + (mode === 'reset' ? '-1(기본값)' : val) + ' · ' + applied + '명 · ' + targets.map((t) => t.uid).join(',').slice(0, 300)).slice(0, 500), deleted: false };
    try { await db.ref().update(multi); N.toast(applied + '명의 노트 한도를 일괄 변경했어요.', 'success'); } catch (e) { N.toast('일괄 변경하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
  }
  async function bulkRtLimits() {
    const period = $('#bulkRtPeriod').value;
    const mode = $('#bulkRtMode').value;
    const val = parseInt($('#bulkRtValue').value, 10);
    if (mode !== 'reset' && !Number.isInteger(val)) { N.toast('값을 숫자로 입력해 주세요.', 'error'); return; }
    const targets = bulkTargets();
    if (!targets.length) { N.toast('대상 사용자가 없어요.', 'error'); return; }
    const grl = (A.d.settings || {}).realtimeLimits || {};
    const gDefault = period === 'sessionMinutes' ? (typeof grl.sessionMinutes === 'number' ? grl.sessionMinutes : 30) : (typeof grl[period] === 'number' ? grl[period] : -1);
    const now = sv(); const multi = {}; let applied = 0;
    for (const t of targets) {
      const rec = modBaseRec(t.uid);
      const cur = rec.realtimeLimitsOverride ? JSON.parse(JSON.stringify(rec.realtimeLimitsOverride)) : { daily: -1, weekly: -1, monthly: -1, sessionMinutes: -1 };
      let nv;
      if (mode === 'set') nv = val;
      else if (mode === 'adjust') { const base = typeof cur[period] === 'number' && cur[period] !== -1 ? cur[period] : (gDefault !== -1 ? gDefault : 0); nv = base + val; }
      else nv = -1;
      if (period === 'sessionMinutes') nv = nv === -1 ? -1 : Math.max(1, Math.min(480, nv));
      else nv = nv === -1 ? -1 : Math.max(0, Math.min(999, nv));
      cur[period] = nv;
      rec.realtimeLimitsOverride = cur; rec.updatedAt = now; rec.updatedBy = A.uid;
      multi['userModeration/' + t.uid] = rec; applied++;
    }
    const lk = N.pushKey('adminLogs');
    multi['adminLogs/' + lk] = { event: 'admin.bulk_rt_limit_update', actorUid: A.uid, actorEmail: A.email, actorRole: 'admin', ts: now, detail: ('일괄 실시간 한도: ' + period + ' ' + mode + ' ' + (mode === 'reset' ? '-1(기본값)' : val) + ' · ' + applied + '명 · ' + targets.map((t) => t.uid).join(',').slice(0, 240)).slice(0, 500), deleted: false };
    try { await db.ref().update(multi); N.toast(applied + '명의 실시간 한도를 일괄 변경했어요.', 'success'); } catch (e) { N.toast('일괄 변경하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
  }
  function openEditLimitModal(uid) {
    const u = (A.d.users || {})[uid] || {};
    const cur = modBaseRec(uid);
    const ovr = typeof cur.maxNotesOverride === 'number' ? cur.maxNotesOverride : -1;
    N.openModal(
      '<div class="modal-head"><h3>개별 노트 한도 · ' + esc(u.email || uid) + '</h3><button class="btn-glass btn-xs" data-close>닫기</button></div>' +
      '<form id="elForm" class="stack-form"><p class="muted-note" style="margin-top:0">-1 = 기본값 사용(재정의 해제), 0 = 새 노트 생성 금지, 1~500 = 개별 한도.</p>' +
      '<div class="field-group"><label for="elValue">maxNotesOverride (-1 또는 0~500)</label><input type="number" id="elValue" min="-1" max="500" value="' + esc(ovr) + '"></div>' +
      '<div class="status-message error" id="elMsg" hidden></div><div class="modal-actions"><button type="submit" class="btn-glass-primary">저장</button></div></form>'
    );
    const bd = $('#noteModal'); bd.querySelector('[data-close]').addEventListener('click', N.closeModal);
    $('#elForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const v = parseInt($('#elValue').value, 10);
      if (!Number.isInteger(v) || v < -1 || v > 500) { const m = $('#elMsg'); m.hidden = false; m.textContent = '-1 또는 0~500 사이의 정수를 입력해 주세요.'; return; }
      const rec = modBaseRec(uid);
      rec.maxNotesOverride = v; rec.updatedAt = sv(); rec.updatedBy = A.uid;
      try {
        await db.ref('userModeration/' + uid).set(rec);
        await N.logAdmin('user.limit_override', { targetUid: uid, targetEmail: u.email, detail: '개별 노트 한도 override = ' + (v === -1 ? '기본값(-1)' : v) });
        N.closeModal(); N.toast('개별 한도를 저장했어요.', 'success');
      } catch (err) { const m = $('#elMsg'); m.hidden = false; m.textContent = '저장하지 못했어요. (' + (err && err.code || 'ERR') + ')'; }
    });
  }
  function openEditMemoModal(uid) {
    const u = (A.d.users || {})[uid] || {};
    const cur = modBaseRec(uid);
    N.openModal(
      '<div class="modal-head"><h3>관리자 내부 메모 · ' + esc(u.email || uid) + '</h3><button class="btn-glass btn-xs" data-close>닫기</button></div>' +
      '<form id="emForm" class="stack-form"><p class="muted-note" style="margin-top:0">관리자만 볼 수 있는 메모예요. 사용자·부관리자에게 노출되지 않아요.</p>' +
      '<div class="field-group"><label for="emValue">메모 (최대 500자)</label><textarea id="emValue" maxlength="500">' + esc(cur.adminMemo || '') + '</textarea></div>' +
      '<div class="status-message error" id="emMsg" hidden></div><div class="modal-actions"><button type="submit" class="btn-glass-primary">저장</button></div></form>'
    );
    const bd = $('#noteModal'); bd.querySelector('[data-close]').addEventListener('click', N.closeModal);
    $('#emForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const rec = modBaseRec(uid);
      rec.adminMemo = $('#emValue').value.slice(0, 500); rec.updatedAt = sv(); rec.updatedBy = A.uid;
      try {
        await db.ref('userModeration/' + uid).set(rec);
        await N.logAdmin('user.memo_update', { targetUid: uid, targetEmail: u.email, detail: '관리자 내부 메모 변경' });
        N.closeModal(); N.toast('관리자 메모를 저장했어요.', 'success');
      } catch (err) { const m = $('#emMsg'); m.hidden = false; m.textContent = '저장하지 못했어요. (' + (err && err.code || 'ERR') + ')'; }
    });
  }
  function csvCell(v) {
    let s = String(v === undefined || v === null ? '' : v);
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    if (/[",\n\r]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }
  async function exportAccountsCsv() {
    const rows = sortedAccountRows();
    const head = ['UID', '이름', '이메일', '권한', '가입 상태', '활성 노트', '적용 한도', '개별 한도', '실시간 한도', '제재 상태', '가입일', '최근 접속', '관리자 메모'];
    const lines = [head.map(csvCell).join(',')];
    rows.forEach((r) => {
      const rtTxt = r.role === 'admin' ? '제한 없음' : (r.rtObj ? ('일 ' + r.rtObj.daily + ' / 주 ' + r.rtObj.weekly + ' / 월 ' + r.rtObj.monthly + ' / ' + r.rtObj.sessionMinutes + '분') : '기본값');
      lines.push([r.uid, r.displayName, r.email, N.ROLE_LABEL[r.role] || r.role, r.status, r.notes, r.limit === -1 ? '무제한' : r.limit, r.override === -1 ? '기본' : r.override, rtTxt, r.mod, N.fmt(r.createdAt), r.lastAccess ? N.fmt(r.lastAccess, true) : '', r.memo].map(csvCell).join(','));
    });
    const csv = '\uFEFF' + lines.join('\r\n') + '\r\n';
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const d = new Date(); const p = (n) => String(n).padStart(2, '0');
    const a = document.createElement('a');
    a.href = url; a.download = 'personal-note-accounts-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '.csv';
    document.body.appendChild(a); a.click(); setTimeout(() => { try { a.remove(); URL.revokeObjectURL(url); } catch (_) {} }, 1500);
    try { await N.logAdmin('admin.export_accounts_csv', { detail: '전체 계정 CSV 내보내기 · ' + rows.length + '명' }); } catch (_) {}
    N.toast(rows.length + '명의 계정을 CSV로 내보냈어요.', 'success');
    return csv;
  }

  /* ════════════════════════════ 권한 관리 ═══════════════════════════════ */
  function ensurePermDraft() {
    if (A.permDraft) return;
    A.permDraft = A.perms ? JSON.parse(JSON.stringify(A.perms)) : N.defaultPerms();
  }
  function renderPermsTab() {
    $('#permsEmptyBanner').hidden = !!A.perms;
    ensurePermDraft();
    const d = A.permDraft;
    const rows = N.PERMS.map((p) => {
      const cell = (role) => {
        const isAdminCol = role === 'admin';
        const isUserNever = role === 'user' && N.PERM_USER_NEVER.indexOf(p.key) >= 0;
        const checked = isAdminCol ? true : !!(d[role] && d[role][p.key]);
        const disabled = isAdminCol || isUserNever || (role === 'user' && !(d.subadmin && d.subadmin[p.key]));
        return '<td><input type="checkbox" class="perm-chk' + (disabled ? ' perm-locked' : '') + '" data-role="' + role + '" data-perm="' + esc(p.key) + '"' + (checked ? ' checked' : '') + (disabled ? ' disabled' : '') + '></td>';
      };
      return '<tr><td><b>' + esc(p.label) + '</b><span class="perm-desc">' + esc(p.key) + ' — ' + esc(p.desc) + '</span></td>' + cell('admin') + cell('subadmin') + cell('user') + '</tr>';
    }).join('');
    $('#permMatrix').innerHTML = '<thead><tr><th>권한</th><th>관리자 (고정 ON)</th><th>부관리자</th><th>일반 사용자</th></tr></thead><tbody>' + rows + '</tbody>';
  }
  function updateUserPermLocks() {
    const d = A.permDraft; if (!d) return;
    $$('.perm-chk[data-role="user"]').forEach((cb) => {
      const k = cb.dataset.perm;
      const never = N.PERM_USER_NEVER.indexOf(k) >= 0;
      const subOn = !!(d.subadmin && d.subadmin[k]);
      if (never) { cb.checked = false; cb.disabled = true; cb.classList.add('perm-locked'); d.user[k] = false; return; }
      if (!subOn) { cb.checked = false; cb.disabled = true; cb.classList.add('perm-locked'); d.user[k] = false; }
      else { cb.disabled = false; cb.classList.remove('perm-locked'); }
    });
  }
  let reauthCtx = null;
  /* 관리자 비밀번호 재인증 모달 (공용)
     opts: { action, desc, confirmLabel, onVerified, failEvent }
     · 실패 시 opts.failEvent(기본 'admin.reauth_fail') 로그를 남긴다
     · 비밀번호는 확인 직후 비우고 어디에도 저장/로그하지 않는다 */
  function openReauthModal(opts) {
    const o = opts || {};
    reauthCtx = o;
    N.openModal(
      '<div class="modal-head"><h3>관리자 비밀번호 재인증</h3><button class="btn-glass btn-xs" data-close>닫기</button></div>' +
      '<div class="reauth-action">🔐 <b>' + esc(o.action || '관리자 작업') + '</b> 작업은 중요한 관리자 작업이라 비밀번호로 다시 확인해요.</div>' +
      (o.desc ? '<p class="muted-note" style="margin:6px 0 0">' + esc(o.desc) + '</p>' : '') +
      '<form id="reauthForm" class="stack-form" style="margin-top:12px"><div class="field-group"><label for="reauthPw">관리자 비밀번호</label><input type="password" id="reauthPw" autocomplete="current-password" placeholder="비밀번호"></div>' +
      '<div class="reauth-error" id="reauthErr" hidden></div>' +
      '<div class="modal-actions"><button type="submit" class="btn-glass-primary" id="btnReauthConfirm">' + esc(o.confirmLabel || '재인증 후 실행') + '</button></div></form>'
    );
    const bd = $('#noteModal');
    bd.querySelector('[data-close]').addEventListener('click', () => { reauthCtx = null; N.closeModal(); });
    $('#reauthForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const pwEl = $('#reauthPw');
      const pw = pwEl.value;
      const err = $('#reauthErr'); err.hidden = true;
      const user = auth.currentUser;
      try {
        const cred = firebase.auth.EmailAuthProvider.credential(user.email, pw);
        await user.reauthenticateWithCredential(cred);
        pwEl.value = ''; // 비밀번호는 어디에도 보관하지 않는다
        reauthCtx = null;
        N.closeModal();
        await o.onVerified();
      } catch (errr) {
        pwEl.value = ''; // 실패한 비밀번호도 입력칸에 남기지 않는다
        await N.logAdmin(o.failEvent || 'admin.reauth_fail', { detail: '재인증 실패 (잘못된 비밀번호) · ' + (o.action || '관리자 작업'), reauthenticated: false });
        err.hidden = false; err.textContent = '비밀번호가 올바르지 않아요. 작업이 실행되지 않았어요.';
      }
    });
  }
  async function savePermsAfterReauth() {
    try {
      const d = A.permDraft;
      // 계층 불변식 재확인 (UI 상태 기준)
      N.PERM_KEYS.forEach((k) => { d.admin[k] = true; if (N.PERM_USER_NEVER.indexOf(k) >= 0) d.user[k] = false; if (!d.subadmin[k]) d.user[k] = false; });
      await db.ref('permissions').set(d);
      const diff = []; N.PERM_KEYS.forEach((k) => { if (A.perms && ((A.perms.subadmin[k] !== d.subadmin[k]) || (A.perms.user[k] !== d.user[k]))) diff.push(k + ': sub=' + d.subadmin[k] + ', user=' + d.user[k]); });
      await N.logAdmin('permission.update', { detail: '권한 관리 변경 (재인증 완료) · ' + (diff.join('; ') || '변경 내용 확인').slice(0, 400), reauthenticated: true });
      A.perms = JSON.parse(JSON.stringify(d)); N.ctx.perms = A.perms;
      N.toast('권한을 저장했어요.', 'success');
    } catch (e) { N.toast('권한을 저장하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
  }

  /* ════════════════════════════ UID 제재 ════════════════════════════════ */
  function fillModPresets() {
    const kind = $('#modKind').value;
    const sel = $('#modPreset');
    const opts = kind === 'ban'
      ? [['0', '영구 차단'], ['1440', '1일'], ['10080', '7일'], ['43200', '30일']]
      : [['5', '5분'], ['10', '10분'], ['30', '30분'], ['60', '1시간'], ['1440', '24시간']];
    sel.innerHTML = opts.map(([v, l]) => '<option value="' + v + '">' + l + '</option>').join('');
  }
  function fillIpPresets() {
    const kind = $('#ipKind').value;
    const sel = $('#ipPreset');
    const opts = kind === 'ban'
      ? [['0', '영구 차단'], ['1440', '1일'], ['10080', '7일'], ['43200', '30일']]
      : [['5', '5분'], ['10', '10분'], ['30', '30분'], ['60', '1시간'], ['1440', '24시간']];
    sel.innerHTML = opts.map(([v, l]) => '<option value="' + v + '">' + l + '</option>').join('');
  }
  function renderUidModTab() {
    if (!$('#modPreset').options.length) fillModPresets();
    const mods = A.d.userModeration || {};
    const ids = Object.keys(mods);
    $('#uidModTbody').innerHTML = ids.length ? ids.map((uid) => {
      const m = mods[uid] || {};
      const e = N.evalModeration(m);
      const badge = e.blocked ? (e.type === 'ban' ? '<span class="badge badge-red">차단' + (e.until ? ' (' + esc(N.dur(e.until - Date.now())) + ')' : ' (영구)') + '</span>' : '<span class="badge badge-amber">타임아웃 (' + esc(N.dur(e.until - Date.now())) + ')</span>') : '<span class="badge badge-green">정상</span>';
      const reason = e.blocked ? (e.type === 'ban' ? m.banReason : m.timeoutReason) : '';
      return '<tr data-mod-row="' + esc(uid) + '"><td class="mono" style="font-size:11px">' + esc(uid) + '</td><td>' + esc(emailOfUid(uid) || '-') + '</td><td>' + esc(N.ROLE_LABEL[roleOf(uid)] || roleOf(uid)) + '</td>' +
        '<td>' + badge + '</td><td>' + esc(reason || '-') + '</td><td>' + (typeof m.maxNotesOverride === 'number' ? esc(m.maxNotesOverride) : '-') + '</td><td>' + esc(m.adminMemo || '-') + '</td>' +
        '<td>' + (roleOf(uid) === 'admin' ? '<span class="badge badge-slate">관리자 보호</span>' : '<button class="btn-glass-success btn-xs" data-mod-release="' + esc(uid) + '">제재 해제</button>') + '</td></tr>';
    }).join('') : '<tr><td colspan="8" class="muted-note">제재 기록이 없어요.</td></tr>';
  }
  async function applyUidModeration(targetText, kind, preset, customMinutes, reason) {
    const t = await resolveTarget(targetText);
    if (!t || !t.uid) { N.toast('대상 사용자를 찾을 수 없어요.', 'error'); return false; }
    if (roleOf(t.uid) === 'admin') { N.toast('관리자(admin) 계정은 차단·타임아웃할 수 없어요. (보호)', 'error'); return false; }
    const mins = customMinutes && parseInt(customMinutes, 10) > 0 ? parseInt(customMinutes, 10) : parseInt(preset, 10);
    if (kind === 'timeout' && (!mins || mins <= 0)) { N.toast('타임아웃 기간을 선택해 주세요.', 'error'); return false; }
    const why = String(reason || '').trim();
    if (!why) { N.toast('사유를 입력해 주세요.', 'error'); return false; }
    const rec = modBaseRec(t.uid);
    const now = sv();
    delete rec.releasedBy; delete rec.releasedAt;
    if (kind === 'timeout') {
      rec.timeoutUntil = Date.now() + mins * 60000; rec.timeoutReason = why.slice(0, 200); rec.timeoutBy = A.uid; rec.timeoutAt = now;
    } else {
      rec.banned = true; rec.banReason = why.slice(0, 200); rec.banBy = A.uid; rec.banAt = now; rec.banUntil = (mins && mins > 0) ? Date.now() + mins * 60000 : 0;
    }
    rec.updatedAt = now; rec.updatedBy = A.uid;
    try {
      await db.ref('userModeration/' + t.uid).set(rec);
      await N.logAdmin(kind === 'ban' ? 'moderation.ban_set' : 'moderation.timeout_set', { targetUid: t.uid, targetEmail: t.email, detail: (kind === 'ban' ? 'UID 차단' : 'UID 타임아웃 ' + mins + '분') + ' · 사유: ' + why.slice(0, 120) });
      N.toast(kind === 'ban' ? 'UID 차단을 적용했어요.' : 'UID 타임아웃(' + mins + '분)을 적용했어요.', 'success');
      return true;
    } catch (e) { N.toast('제재를 적용하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); return false; }
  }
  async function releaseUidModeration(uid) {
    const cur = (A.d.userModeration || {})[uid]; if (!cur) return;
    const e = N.evalModeration(cur);
    const rec = JSON.parse(JSON.stringify(cur));
    rec.banned = false; rec.banReason = ''; rec.banBy = ''; rec.banAt = 0; rec.banUntil = 0;
    rec.timeoutUntil = 0; rec.timeoutReason = ''; rec.timeoutBy = ''; rec.timeoutAt = 0;
    rec.releasedBy = A.uid; rec.releasedAt = sv(); rec.updatedAt = sv(); rec.updatedBy = A.uid;
    try {
      await db.ref('userModeration/' + uid).set(rec);
      await N.logAdmin(e.type === 'ban' ? 'moderation.ban_clear' : 'moderation.timeout_clear', { targetUid: uid, targetEmail: emailOfUid(uid), detail: 'UID 제재 해제 (소프트 상태 변경)' });
      N.toast('제재를 해제했어요.', 'success');
    } catch (err) { N.toast('해제하지 못했어요. (' + (err && err.code || 'ERR') + ')', 'error'); }
  }

  /* ════════════════════════════ IP 제재 ═════════════════════════════════ */
  function renderIpModTab() {
    if (!$('#ipPreset').options.length) fillIpPresets();
    const bans = A.d.ipBans || {};
    const keys = Object.keys(bans).sort((a, b) => (bans[b].updatedAt || 0) - (bans[a].updatedAt || 0));
    $('#ipBanTbody').innerHTML = keys.length ? keys.map((key) => {
      const r = bans[key] || {}; const e = N.evalIpBan(r);
      const badge = e.blocked ? (e.type === 'ban' ? '<span class="badge badge-red">차단' + (e.until ? ' (' + esc(N.dur(e.until - Date.now())) + ')' : ' (영구)') + '</span>' : '<span class="badge badge-amber">타임아웃 (' + esc(N.dur(e.until - Date.now())) + ')</span>') : '<span class="badge badge-slate">해제됨</span>';
      const reason = e.blocked ? (e.type === 'ban' ? r.banReason : r.timeoutReason) : '';
      const until = e.blocked ? (e.until ? N.fmt(e.until, true) : '영구') : '-';
      return '<tr data-ip-row="' + esc(key) + '"><td class="mono">' + esc(r.ip || '') + '</td><td class="mono" style="font-size:11px">' + esc(key) + '</td><td>' + badge + '</td><td>' + esc(reason || '-') + '</td><td>' + esc(typeof until === 'string' ? until : N.fmt(until, true)) + '</td>' +
        '<td>' + (e.blocked || r.deleted !== true ? '<button class="btn-glass-success btn-xs" data-ip-release="' + esc(key) + '">해제</button>' : '—') + '</td></tr>';
    }).join('') : '<tr><td colspan="6" class="muted-note">IP 제재 기록이 없어요.</td></tr>';
  }
  async function applyIpModeration(ip, kind, preset, customMinutes, reason) {
    const addr = String(ip || '').trim();
    if (!addr || !/^[0-9a-fA-F:.]+$/.test(addr)) { N.toast('올바른 IP 주소를 입력해 주세요.', 'error'); return false; }
    const why = String(reason || '').trim();
    if (!why) { N.toast('사유를 입력해 주세요.', 'error'); return false; }
    const mins = customMinutes && parseInt(customMinutes, 10) > 0 ? parseInt(customMinutes, 10) : parseInt(preset, 10);
    const key = N.encodeIpKey(addr);
    if (!/^ip[46]_[A-Za-z0-9_-]{2,60}$/.test(key)) { N.toast('IP 키를 만들 수 없어요.', 'error'); return false; }
    const prev = (A.d.ipBans || {})[key] || null;
    const now = sv();
    const rec = (prev && prev.deleted === false)
      ? JSON.parse(JSON.stringify(prev))
      : { ip: addr, family: addr.indexOf(':') >= 0 ? 'v6' : 'v4', banned: false, banReason: '', banBy: '', banAt: 0, banUntil: 0, timeoutUntil: 0, timeoutReason: '', timeoutBy: '', timeoutAt: 0, createdAt: prev ? prev.createdAt : now, createdBy: prev ? prev.createdBy : A.uid, deleted: false };
    if (prev && prev.deleted === true) { rec.deleted = false; if (prev.createdAt) { rec.createdAt = prev.createdAt; rec.createdBy = prev.createdBy; } }
    rec.ip = addr; rec.family = addr.indexOf(':') >= 0 ? 'v6' : 'v4';
    if (kind === 'timeout') { rec.timeoutUntil = Date.now() + mins * 60000; rec.timeoutReason = why.slice(0, 200); rec.timeoutBy = A.uid; rec.timeoutAt = now; }
    else { rec.banned = true; rec.banReason = why.slice(0, 200); rec.banBy = A.uid; rec.banAt = now; rec.banUntil = (mins && mins > 0) ? Date.now() + mins * 60000 : 0; }
    rec.updatedAt = now; rec.updatedBy = A.uid;
    try {
      if (!prev) { delete rec.releasedBy; delete rec.releasedAt; }
      await db.ref('ipBans/' + key).set(rec);
      await N.logAdmin(kind === 'ban' ? 'ipban.ban_set' : 'ipban.timeout_set', { detail: 'IP ' + (kind === 'ban' ? '차단' : '타임아웃 ' + mins + '분') + ': ' + addr + ' · 사유: ' + why.slice(0, 100) });
      N.toast('IP 제재를 적용했어요: ' + addr, 'success');
      return true;
    } catch (e) { N.toast('IP 제재를 적용하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); return false; }
  }
  async function releaseIpBan(key) {
    const cur = (A.d.ipBans || {})[key]; if (!cur) return;
    const e = N.evalIpBan(cur);
    const rec = JSON.parse(JSON.stringify(cur));
    rec.banned = false; rec.banReason = ''; rec.banBy = ''; rec.banAt = 0; rec.banUntil = 0;
    rec.timeoutUntil = 0; rec.timeoutReason = ''; rec.timeoutBy = ''; rec.timeoutAt = 0;
    rec.deleted = true; rec.releasedBy = A.uid; rec.releasedAt = sv(); rec.updatedAt = sv(); rec.updatedBy = A.uid;
    try {
      await db.ref('ipBans/' + key).set(rec);
      await N.logAdmin(e.type === 'timeout' ? 'ipban.timeout_clear' : 'ipban.ban_clear', { detail: 'IP 제재 해제: ' + (cur.ip || key) });
      N.toast('IP 제재를 해제했어요.', 'success');
    } catch (err) { N.toast('해제하지 못했어요. (' + (err && err.code || 'ERR') + ')', 'error'); }
  }

  /* ════════════════════════════ 접속 기록 / 운영 로그 ════════════════════ */
  function fillSelectOptions(sel, options) { const cur = sel.value; sel.innerHTML = '<option value="">전체</option>' + options; if (cur) sel.value = cur; }
  function filteredAccessRows() {
    const ev = $('#accessEvent').value;
    const q = ($('#accessSearch').value || '').trim().toLowerCase();
    const logs = A.d.accessLogs || {};
    return Object.keys(logs).map((id) => Object.assign({ _id: id }, logs[id])).filter((l) => {
      if (ev && l.event !== ev) return false;
      if (q) { const hay = [l.email, l.uid, l.path, l.ip, l.role].join(' ').toLowerCase(); if (hay.indexOf(q) < 0) return false; }
      return true;
    }).sort((a, b) => (b.ts || 0) - (a.ts || 0));
  }
  function filteredLogRows() {
    const ev = $('#logEvent').value;
    const q = ($('#logSearch').value || '').trim().toLowerCase();
    const logs = A.d.adminLogs || {};
    return Object.keys(logs).map((id) => Object.assign({ _id: id }, logs[id])).filter((l) => {
      if (ev && l.event !== ev) return false;
      if (q) { const hay = [l.event, l.actorEmail, l.actorUid, l.targetEmail, l.targetUid, l.noteId, l.detail].join(' ').toLowerCase(); if (hay.indexOf(q) < 0) return false; }
      return true;
    }).sort((a, b) => (b.ts || 0) - (a.ts || 0));
  }
  function renderAccessTab() {
    const evSel = $('#accessEvent');
    if (evSel.options.length <= 1) fillSelectOptions(evSel, Object.keys(N.ACCESS_EVENTS).map((k) => '<option value="' + esc(k) + '">' + esc(N.ACCESS_EVENTS[k]) + '</option>').join(''));
    const rows = filteredAccessRows().slice(0, 300);
    $('#accessTbody').innerHTML = rows.length ? rows.map((l) =>
      '<tr><td>' + esc(N.fmt(l.ts, true)) + '</td><td><span class="badge badge-slate">' + esc(N.ACCESS_EVENTS[l.event] || l.event) + '</span></td><td>' + esc(l.email || '-') + '</td><td>' + esc(N.ROLE_LABEL[l.role] || l.role || '-') + '</td>' +
      '<td class="mono" style="font-size:11px">' + esc(l.path || '-') + (l.noteId ? '<div style="color:#8a93a3">' + esc(l.noteId) + '</div>' : '') + '</td>' +
      '<td>' + esc(l.screenW) + '×' + esc(l.screenH) + ' <span style="color:#8a93a3">(' + esc(l.aspect) + ', ' + esc(l.dpr) + 'x)</span></td>' +
      '<td class="mono" style="font-size:11px">' + esc(l.ip || '-') + '</td><td style="max-width:260px;white-space:normal;overflow-wrap:anywhere;font-size:10.5px;color:#8a93a3">' + esc((l.ua || '').slice(0, 90)) + '</td></tr>'
    ).join('') : '<tr><td colspan="8" class="muted-note">접속 기록이 없어요.</td></tr>';
  }
  function renderLogsTab() {
    const evSel = $('#logEvent');
    if (evSel.options.length <= 1) fillSelectOptions(evSel, Object.keys(N.AUDIT_EVENTS).map((k) => '<option value="' + esc(k) + '">' + esc(N.AUDIT_EVENTS[k]) + '</option>').join(''));
    const rows = filteredLogRows().slice(0, 300);
    $('#logsTbody').innerHTML = rows.length ? rows.map((l) =>
      '<tr><td>' + esc(N.fmt(l.ts, true)) + '</td><td><span class="badge badge-indigo">' + esc(N.AUDIT_EVENTS[l.event] || l.event) + '</span></td>' +
      '<td>' + esc(l.actorEmail || l.actorUid) + ' <span style="color:#8a93a3">(' + esc(N.ROLE_LABEL[l.actorRole] || l.actorRole || '') + ')</span></td>' +
      '<td>' + esc(l.targetEmail || l.targetUid || '-') + '</td><td class="mono" style="font-size:11px">' + esc(l.noteId || '-') + '</td>' +
      '<td style="max-width:320px;white-space:normal;overflow-wrap:anywhere">' + esc(l.detail || '') + '</td>' +
      '<td>' + (l.reauthenticated === true ? '<span class="badge badge-green">재인증</span>' : l.reauthenticated === false ? '<span class="badge badge-red">재인증 실패</span>' : '') + (l.selfApproved === true ? ' <span class="badge badge-violet">본인 승인</span>' : '') + '</td></tr>'
    ).join('') : '<tr><td colspan="7" class="muted-note">운영 로그가 없어요.</td></tr>';
  }
  async function exportAccessCsv() {
    const rows = filteredAccessRows();
    const head = ['시각', '이벤트', '이메일', 'UID', '권한', '경로', '노트 ID', '화면 너비', '화면 높이', '비율', 'DPR', 'IP', 'UA'];
    const lines = [head.map(csvCell).join(',')];
    rows.forEach((l) => lines.push([N.fmt(l.ts, true), N.ACCESS_EVENTS[l.event] || l.event, l.email || '', l.uid || '', N.ROLE_LABEL[l.role] || l.role || '', l.path || '', l.noteId || '', l.screenW, l.screenH, l.aspect, l.dpr, l.ip || '', l.ua || ''].map(csvCell).join(',')));
    const csv = '\uFEFF' + lines.join('\r\n') + '\r\n';
    const d = new Date(); const p = (n) => String(n).padStart(2, '0');
    N.downloadText('personal-note-access-logs-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '.csv', csv, 'text/csv');
    try { await N.logAdmin('admin.export_access_csv', { detail: '접속 기록 CSV 내보내기 · ' + rows.length + '건' }); } catch (_) {}
    N.toast(rows.length + '건의 접속 기록을 CSV로 내보냈어요.', 'success');
  }
  async function exportLogsCsv() {
    const rows = filteredLogRows();
    const head = ['시각', '이벤트', '행위자 이메일', '행위자 UID', '행위자 권한', '대상 이메일', '대상 UID', '노트 ID', '상세', '재인증', '본인 승인'];
    const lines = [head.map(csvCell).join(',')];
    rows.forEach((l) => lines.push([N.fmt(l.ts, true), N.AUDIT_EVENTS[l.event] || l.event, l.actorEmail || '', l.actorUid || '', N.ROLE_LABEL[l.actorRole] || l.actorRole || '', l.targetEmail || '', l.targetUid || '', l.noteId || '', l.detail || '', l.reauthenticated === true ? 'Y' : (l.reauthenticated === false ? 'N' : ''), l.selfApproved === true ? 'Y' : ''].map(csvCell).join(',')));
    const csv = '\uFEFF' + lines.join('\r\n') + '\r\n';
    const d = new Date(); const p = (n) => String(n).padStart(2, '0');
    N.downloadText('personal-note-admin-logs-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '.csv', csv, 'text/csv');
    try { await N.logAdmin('admin.export_logs_csv', { detail: '운영 로그 CSV 내보내기 · ' + rows.length + '건' }); } catch (_) {}
    N.toast(rows.length + '건의 운영 로그를 CSV로 내보냈어요.', 'success');
  }

  /* ════════════════════════════ 시스템 설정 ══════════════════════════════ */
  function renderSettingsTab() {
    const st = A.d.settings || {};
    const rl = st.realtimeLimits || {};
    const setIf = (sel, val) => { const el = $(sel); if (el && document.activeElement !== el) el.value = val; };
    setIf('#setMaxNotes', typeof st.maxNotesPerUser === 'number' ? st.maxNotesPerUser : 10);
    setIf('#rlDaily', typeof rl.daily === 'number' ? rl.daily : -1);
    setIf('#rlWeekly', typeof rl.weekly === 'number' ? rl.weekly : -1);
    setIf('#rlMonthly', typeof rl.monthly === 'number' ? rl.monthly : -1);
    setIf('#rlSessionMinutes', typeof rl.sessionMinutes === 'number' ? rl.sessionMinutes : 30);
    const cb = (sel, v) => { const el = $(sel); if (el && document.activeElement !== el && el.dataset.dirty !== '1') el.checked = v === true; };
    cb('#setAutoApprove', st.autoApproveSignup); cb('#setAutoApproveShare', st.autoApproveShare); cb('#setAutoApproveChange', st.autoApproveShareChanges); cb('#setMaintToggle', st.maintenanceMode);
    // 점검 모드 · 공지 배너 입력은 사용자가 수정 중(dirty)이면 서버 설정으로 덮어쓰지 않는다 (재인증 모달 중에도 선택 유지)
    { const el = $('#setMaintMsg'); if (el && document.activeElement !== el && el.dataset.dirty !== '1') el.value = st.maintenanceMessage || ''; }
    cb('#setNoticeBannerOn', st.noticeBannerEnabled);
    { const el = $('#setNoticeBanner'); if (el && document.activeElement !== el && el.dataset.dirty !== '1') el.value = st.noticeBanner || ''; }
  }
  function saveNoticeBanner() {
    const on = $('#setNoticeBannerOn').checked === true;
    const txt = String($('#setNoticeBanner').value || '').trim().slice(0, 300);
    if (on && !txt) { N.toast('공지 배너를 켜려면 공지 내용을 입력해 주세요.', 'error'); return; }
    openReauthModal({
      action: '전역 공지 배너 저장',
      desc: '워크스페이스와 /share/ 게스트 페이지 상단에 표시될 공지 배너를 ' + (on ? '켭니다.' : '끕니다.'),
      confirmLabel: '재인증 후 공지 배너 저장',
      onVerified: async () => {
        try {
          await db.ref('settings/noticeBanner').set(txt);
          await db.ref('settings/noticeBannerEnabled').set(on);
          await db.ref('settings/updatedAt').set(sv()); await db.ref('settings/updatedBy').set(A.uid);
          await N.logAdmin('settings.update', { detail: '전역 공지 배너 ' + (on ? 'ON' : 'OFF') + (txt ? ' · ' + txt.slice(0, 120) : '') });
          ['#setNoticeBannerOn', '#setNoticeBanner'].forEach((s) => { const el = $(s); if (el) delete el.dataset.dirty; });
          N.toast('전역 공지 배너를 저장했어요.', 'success');
        } catch (e) { N.toast('공지 배너를 저장하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
      }
    });
  }
  async function saveSettingChild(key, value, logEvent, detail) {
    try {
      await db.ref('settings/' + key).set(value);
      await db.ref('settings/updatedAt').set(sv());
      await db.ref('settings/updatedBy').set(A.uid);
      await N.logAdmin(logEvent || 'settings.update', { detail: detail || (key + ' = ' + JSON.stringify(value)) });
      N.toast('설정을 저장했어요.', 'success');
    } catch (e) { N.toast('설정을 저장하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
  }
  async function saveRealtimeLimits() {
    const daily = parseInt($('#rlDaily').value, 10), weekly = parseInt($('#rlWeekly').value, 10), monthly = parseInt($('#rlMonthly').value, 10), sm = parseInt($('#rlSessionMinutes').value, 10);
    const okNum = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
    if (!okNum(daily, -1, 999) || !okNum(weekly, -1, 999) || !okNum(monthly, -1, 999) || !(sm === -1 || okNum(sm, 1, 480))) { N.toast('한도 값을 확인해 주세요. (일/주/월 -1~999, 세션 시간 -1 또는 1~480분)', 'error'); return; }
    try {
      await db.ref('settings/realtimeLimits').set({ daily: daily, weekly: weekly, monthly: monthly, sessionMinutes: sm });
      await db.ref('settings/updatedAt').set(sv()); await db.ref('settings/updatedBy').set(A.uid);
      await N.logAdmin('settings.update', { detail: '실시간 한도 기본값 저장: 일 ' + daily + ' / 주 ' + weekly + ' / 월 ' + monthly + ' / 세션 ' + sm + '분' });
      N.toast('실시간 한도 기본값을 저장했어요.', 'success');
    } catch (e) { N.toast('저장하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
  }

  /* ════════════════════════════ 이벤트 바인딩 ════════════════════════════ */
  let bound = false;
  function bindStatic() {
    if (bound) return; bound = true;
    $$('.admin-group-tab').forEach((b) => b.addEventListener('click', () => switchGroup(b.dataset.group)));
    $$('.admin-tab').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));
    // 해시 딥링크(#tab=users 등)·외부 JS 호환
    window.switchTab = switchTab;
    window.NoteAdmin = Object.assign(window.NoteAdmin || {}, { switchTab: switchTab, switchGroup: switchGroup, groups: TAB_GROUPS });
    window.addEventListener('hashchange', () => { const t = tabFromHash(); if (t) switchTab(t); });
    $('#btnLogout').addEventListener('click', async () => { try { await N.logAccess('auth.logout', { role: 'admin' }); } catch (_) {} try { await auth.signOut(); } catch (_) {} location.href = '../'; });
    $('#btnAdminLoadingRetry').addEventListener('click', retryAdminBoot);
    $('#btnAdminLoadingLogout').addEventListener('click', async () => { try { await auth.signOut(); } catch (_) {} });

    // 필터/검색
    ['notesSearch', 'notesStatus', 'notesFlag', 'notesMode'].forEach((id) => { const el = $('#' + id); if (el) el.addEventListener('input', () => renderTab(A.tab)); });
    ['shareFilter', 'shareStatusFilter'].forEach((id) => $('#' + id).addEventListener('input', () => renderTab(A.tab)));
    ['accSearch', 'accRole', 'accStatus', 'accMod'].forEach((id) => $('#' + id).addEventListener('input', () => renderAccountsTab()));
    ['accessSearch', 'accessEvent'].forEach((id) => $('#' + id).addEventListener('input', () => renderAccessTab()));
    ['logSearch', 'logEvent'].forEach((id) => $('#' + id).addEventListener('input', () => renderLogsTab()));
    $('#accSelectAll').addEventListener('change', (e) => {
      const rows = filteredAccountRows().filter((r) => r.role !== 'admin');
      rows.forEach((r) => { if (e.target.checked) A.accSel[r.uid] = true; else delete A.accSel[r.uid]; });
      renderAccountsTab();
    });
    $$('#accountsTable th[data-acc-sort]').forEach((th) => th.addEventListener('click', () => {
      const k = th.dataset.accSort;
      if (A.accSort.key === k) A.accSort.dir = -A.accSort.dir; else A.accSort = { key: k, dir: 1 };
      renderAccountsTab();
    }));

    // 개요 / 세션 카드 클릭(위임)
    document.addEventListener('click', (e) => {
      if (e.target.closest && e.target.closest('input[type="checkbox"], .note-admin-chk')) return;
      const t = e.target.closest ? e.target.closest('[data-copy],[data-uid-copy],[data-sel-note],[data-hist],[data-watch-live],[data-join-session],[data-stop-session],[data-approve-share],[data-reject-share],[data-approve-change],[data-reject-change],[data-force-revoke],[data-share-edit-perms],[data-approve-user],[data-reject-user],[data-user-status],[data-mod-user-timeout],[data-mod-user-ban],[data-mod-user-release],[data-limit-approve],[data-limit-reject],[data-mod-release],[data-ip-release],[data-pl-revoke],[data-pl-edit],[data-acc-edit-limit],[data-acc-edit-memo],[data-uid-copy],[data-ae-sec-up],[data-ae-sec-down],[data-ae-sec-del],[data-ae-lnk-up],[data-ae-lnk-down],[data-ae-lnk-del],[data-je-sec-up],[data-je-sec-down],[data-je-sec-del],[data-je-lnk-del]') : null;
      if (!t) return;
      const d = t.dataset;
      if (d.copy || d.uidCopy) {
        const txt = d.copy || d.uidCopy;
        N.copyText(txt).then((ok) => N.toast(ok ? '복사됨: ' + String(txt).slice(0, 80) : '복사하지 못했어요.', ok ? 'success' : 'error', 1800));
        return;
      }
      if (d.selNote) { A.selNoteId = d.selNote; A.editNote = null; A.shareOpen = false; renderNotesTab(); renderNoteDetail(); return; }
      if (d.hist) { A.histOpen[d.hist] = !A.histOpen[d.hist]; renderHistoryTimeline(A.selNoteId); return; }
      if (d.watchLive) { openWatch(d.watchLive); return; }
      if (d.joinSession) { openJoin(d.joinSession); return; }
      if (d.stopSession) { openStopModal(d.stopSession); return; }
      if (d.approveShare) { approveShare(d.approveShare); return; }
      if (d.rejectShare) { rejectShare(d.rejectShare); return; }
      if (d.approveChange) { decideChange(d.approveChange, true); return; }
      if (d.rejectChange) { decideChange(d.rejectChange, false); return; }
      if (d.forceRevoke) { const [n, u] = parsePair(d.forceRevoke); openReauthModal({ action: '강제 공유 해제', desc: '노트 「' + noteTitle(n) + '」의 ' + (emailOfUid(u) || u) + ' 강제 공유를 해제합니다.', confirmLabel: '재인증 후 강제 해제', onVerified: () => forceUnshare(n, u) }); return; }
      if (d.shareEditPerms) { openSharePermsModal(d.shareEditPerms); return; }
      if (d.approveUser) { setUserStatus(d.approveUser, 'approved'); return; }
      if (d.rejectUser) { setUserStatus(d.rejectUser, 'rejected'); return; }
      if (d.userStatus) { setUserStatus(d.uid, d.userStatus); return; }
      if (d.modUserTimeout) { openUidQuickMod(d.modUserTimeout, 'timeout'); return; }
      if (d.modUserBan) { openUidQuickMod(d.modUserBan, 'ban'); return; }
      if (d.modUserRelease) { releaseUidModeration(d.modUserRelease); return; }
      if (d.limitApprove) { approveLimitRequest(d.limitApprove); return; }
      if (d.limitReject) { rejectLimitRequest(d.limitReject); return; }
      if (d.modRelease) { releaseUidModeration(d.modRelease); return; }
      if (d.ipRelease) { releaseIpBan(d.ipRelease); return; }
      if (d.plRevoke) { openReauthModal({ action: '외부 공개 링크 해제', desc: '공개 링크 /share/?p=' + d.plRevoke + ' 를 해제합니다. 게스트 접근이 즉시 차단됩니다.', confirmLabel: '재인증 후 공개 링크 해제', onVerified: () => revokePublicLink(d.plRevoke) }); return; }
      if (d.plEdit) { openPublicLinkPermModal(d.plEdit); return; }
      if (d.accEditLimit) { openEditLimitModal(d.accEditLimit); return; }
      if (d.accEditMemo) { openEditMemoModal(d.accEditMemo); return; }
      if (d.uidCopy) { N.copyText(d.uidCopy).then((ok) => N.toast(ok ? 'UID 복사됨: ' + d.uidCopy : '복사하지 못했어요.', ok ? 'success' : 'error', 1600)); return; }
      // 관리자 노트 편집기 섹션/링크 조작
      if (A.editNote && (d.aeSecUp || d.aeSecDown || d.aeSecDel || d.aeLnkUp || d.aeLnkDown || d.aeLnkDel)) {
        const c = A.editNote.content;
        const move = (arr, id, dir) => { const i = arr.findIndex((x) => x.id === id); const j = i + dir; if (i < 0 || j < 0 || j >= arr.length) return; const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp; };
        if (d.aeSecUp) { move(c.sections, d.aeSecUp, -1); renderAdminEditSections(); }
        else if (d.aeSecDown) { move(c.sections, d.aeSecDown, 1); renderAdminEditSections(); }
        else if (d.aeSecDel) { const s = c.sections.find((x) => x.id === d.aeSecDel); if (s) { if (s.deleted) { delete s.deletedAt; delete s.deletedBy; s.deleted = false; } else { s.deleted = true; s.deletedAt = sv(); s.deletedBy = A.uid; } renderAdminEditSections(); } }
        else if (d.aeLnkUp) { move(c.links, d.aeLnkUp, -1); renderAdminEditLinks(); }
        else if (d.aeLnkDown) { move(c.links, d.aeLnkDown, 1); renderAdminEditLinks(); }
        else if (d.aeLnkDel) { const l = c.links.find((x) => x.id === d.aeLnkDel); if (l) { if (l.deleted) { delete l.deletedAt; delete l.deletedBy; l.deleted = false; } else { l.deleted = true; l.deletedAt = sv(); l.deletedBy = A.uid; } renderAdminEditLinks(); } }
        return;
      }
      if (A.join && (d.jeSecUp || d.jeSecDown || d.jeSecDel || d.jeLnkDel)) {
        const c = A.join.content;
        const move = (arr, id, dir) => { const i = arr.findIndex((x) => x.id === id); const j = i + dir; if (i < 0 || j < 0 || j >= arr.length) return; const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp; };
        if (d.jeSecUp) { move(c.sections, d.jeSecUp, -1); renderJoinSections(); pushJoinLive(); }
        else if (d.jeSecDown) { move(c.sections, d.jeSecDown, 1); renderJoinSections(); pushJoinLive(); }
        else if (d.jeSecDel) { c.sections = c.sections.filter((x) => x.id !== d.jeSecDel); renderJoinSections(); pushJoinLive(); }
        else if (d.jeLnkDel) { c.links = c.links.filter((x) => x.id !== d.jeLnkDel); renderJoinLinks(); pushJoinLive(); }
        return;
      }
    });
    // 체크박스 변경(위임)
    document.addEventListener('change', (e) => {
      const el = e.target;
      if (!el || !el.classList) return;
      if (el.classList.contains('acc-chk')) { if (el.checked) A.accSel[el.dataset.accChk] = true; else delete A.accSel[el.dataset.accChk]; renderAccountsTab(); return; }
      if (el.classList.contains('note-admin-chk')) { if (el.checked) A.notesSel[el.dataset.noteChk] = true; else delete A.notesSel[el.dataset.noteChk]; renderNotesBulkBar(); return; }
      if (el.classList.contains('perm-chk')) {
        const role = el.dataset.role, perm = el.dataset.perm;
        if (role === 'admin') { el.checked = true; return; }
        ensurePermDraft();
        A.permDraft[role][perm] = el.checked;
        if (role === 'subadmin') { if (!el.checked) A.permDraft.user[perm] = false; renderPermsTab(); updateUserPermLocks(); }
        return;
      }
      if (A.editNote) {
        const c = A.editNote.content;
        if (el.classList.contains('ae-sec-heading')) { const s = c.sections.find((x) => x.id === el.dataset.sid); if (s) s.heading = el.value; return; }
      }
    });
    // 입력(위임): 관리자 편집기/조인 편집기
    document.addEventListener('input', (e) => {
      const el = e.target; if (!el || !el.classList) return;
      if (A.editNote) {
        const c = A.editNote.content;
        if (el.id === 'aeTitle') { c.title = el.value; return; }
        if (el.classList.contains('ae-sec-heading')) { const s = c.sections.find((x) => x.id === el.dataset.sid); if (s) s.heading = el.value; return; }
        if (el.classList.contains('ae-sec-body')) { const s = c.sections.find((x) => x.id === el.dataset.sid); if (s) s.body = el.value; return; }
        if (el.classList.contains('ae-lnk-label')) { const l = c.links.find((x) => x.id === el.dataset.lid); if (l) l.label = el.value; return; }
        if (el.classList.contains('ae-lnk-url')) { const l = c.links.find((x) => x.id === el.dataset.lid); if (l) l.url = el.value; return; }
      }
      if (A.join) {
        const c = A.join.content;
        if (el.id === 'jeTitle') { c.title = el.value; pushJoinLive(); return; }
        if (el.classList.contains('je-sec-heading')) { const s = c.sections.find((x) => x.id === el.dataset.sid); if (s) s.heading = el.value; pushJoinLive(); return; }
        if (el.classList.contains('je-sec-body')) { const s = c.sections.find((x) => x.id === el.dataset.sid); if (s) s.body = el.value; pushJoinLive(); return; }
        if (el.classList.contains('je-lnk-label')) { const l = c.links.find((x) => x.id === el.dataset.lid); if (l) l.label = el.value; pushJoinLive(); return; }
        if (el.classList.contains('je-lnk-url')) { const l = c.links.find((x) => x.id === el.dataset.lid); if (l) l.url = el.value; pushJoinLive(); return; }
      }
    });

    // 전체 노트 일괄 작업 / 내보내기
    $('#notesSelectAll').addEventListener('change', (e) => {
      const ids = A.notesFilteredIds || [];
      if (e.target.checked) ids.forEach((id) => { A.notesSel[id] = true; }); else A.notesSel = {};
      renderNotesTab();
    });
    $('#btnBulkLock').addEventListener('click', () => openBulkLockFlow(true));
    $('#btnBulkUnlock').addEventListener('click', () => openBulkLockFlow(false));
    $('#btnNotesBulkTrash').addEventListener('click', () => openBulkTrashFlow(true));
    $('#btnNotesBulkRestore').addEventListener('click', () => openBulkTrashFlow(false));
    $('#btnExportJson').addEventListener('click', exportBackupJson);
    $('#btnExportAccessCsv').addEventListener('click', exportAccessCsv);
    $('#btnExportLogsCsv').addEventListener('click', exportLogsCsv);
    $('#btnSaveNoticeBanner').addEventListener('click', saveNoticeBanner);
    ['#setMaintToggle', '#setMaintMsg', '#setNoticeBannerOn', '#setNoticeBanner'].forEach((s) => {
      const el = $(s); if (!el) return;
      el.addEventListener('input', () => { el.dataset.dirty = '1'; });
      el.addEventListener('change', () => { el.dataset.dirty = '1'; });
    });

    // 노트 상세 버튼들
    $('#btnAdminEdit').addEventListener('click', enterAdminEdit);
    $('#btnAdminDeleteToggle').addEventListener('click', adminToggleDelete);
    $('#btnAdminLockToggle').addEventListener('click', adminToggleLock);
    $('#btnAdminTransfer').addEventListener('click', openTransferModal);
    $('#btnAdminShareToggle').addEventListener('click', () => { A.shareOpen = !A.shareOpen; renderDetailShares(A.selNoteId, notes()[A.selNoteId]); });
    $('#btnAdminKillSwitch').addEventListener('click', () => {
      if (!A.selNoteId) return;
      const id = A.selNoteId;
      openReauthModal({ action: '공유 전체 강제 해제 (Kill Switch)', desc: '노트 「' + noteTitle(id) + '」의 모든 공유를 즉시 해제하고 진행 중인 실시간 편집도 중지합니다.', confirmLabel: '재인증 후 전체 해제', onVerified: () => killSwitchNote(id) });
    });
    $('#btnPublicLinkQuick').addEventListener('click', () => { const id = A.selNoteId; switchTab('publicLinks'); const sel = $('#plNote'); if (sel) sel.value = id; const inp = $('#plSlug'); if (inp) inp.focus(); });
    $('#btnWatchLiveDetail').addEventListener('click', () => { if (A.selNoteId) openWatch(A.selNoteId); });
    $('#btnAeAddSection').addEventListener('click', () => { if (!A.editNote) return; A.editNote.content.sections.push({ id: N.newId('s'), heading: '', body: '', deleted: false }); renderAdminEditSections(); });
    $('#btnAeAddLink').addEventListener('click', () => { if (!A.editNote) return; A.editNote.content.links.push({ id: N.newId('l'), label: '', url: 'https://', deleted: false }); renderAdminEditLinks(); });
    $('#btnAeSave').addEventListener('click', saveAdminEdit);
    $('#btnAeCancel').addEventListener('click', () => { A.editNote = null; renderNoteDetail(); });
    $('#dForceShareForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const nid = A.selNoteId; const target = $('#dForceShareEmail').value.trim();
      if (!nid || !target) { N.toast('대상을 입력해 주세요.', 'error'); return; }
      const rt = $('#dFsPermRealtime').checked; const edit = $('#dFsPermEdit').checked || rt; const del = $('#dFsPermDelete').checked;
      const ok = await forceShare(nid, target, { view: true, edit: edit, realtime: rt, delete: del });
      if (ok) $('#dForceShareEmail').value = '';
    });

    // 승인 대기 탭 토글
    $('#qaAutoApproveShare').addEventListener('change', (e) => saveSettingChild('autoApproveShare', e.target.checked === true, 'share.autoapprove_toggle', '공유 요청 자동 승인 ' + (e.target.checked ? 'ON' : 'OFF')));
    $('#qaAutoApproveShareChanges').addEventListener('change', (e) => saveSettingChild('autoApproveShareChanges', e.target.checked === true, 'settings.update', '공유 권한 변경 자동 승인 ' + (e.target.checked ? 'ON' : 'OFF')));
    document.addEventListener('change', (e) => {
      const el = e.target;
      if (el && el.classList && el.classList.contains('ap-realtime') && el.checked) { const ed = document.querySelector('.ap-edit[data-ap="' + el.dataset.ap + '"]'); if (ed) ed.checked = true; }
    });

    // 강제 공유 폼
    $('#forceShareForm').addEventListener('submit', submitForceShareTop);
    $('#forceOpenForm').addEventListener('submit', submitForceOpen);

    // 외부 공개 링크
    $('#plForm').addEventListener('submit', createPublicLink);

    // 회원 탭
    $('#autoApproveToggle').addEventListener('change', (e) => toggleAutoApprove(e.target.checked === true));

    // 전체 계정 표
    $('#bulkMode').addEventListener('change', () => { const dis = $('#bulkMode').value === 'reset'; $('#bulkValue').disabled = dis; });
    $('#bulkRtMode').addEventListener('change', () => { const dis = $('#bulkRtMode').value === 'reset'; $('#bulkRtValue').disabled = dis; });
    $('#bulkApplyBtn').addEventListener('click', bulkMaxNotes);
    $('#bulkRtApplyBtn').addEventListener('click', bulkRtLimits);
    $('#btnExportCsv').addEventListener('click', exportAccountsCsv);

    // 권한 관리
    $('#btnSavePerms').addEventListener('click', () => openReauthModal({
      action: '권한 관리 저장', desc: '권한 매트릭스를 저장하면 부관리자·일반 사용자의 권한이 바뀝니다.', confirmLabel: '재인증 후 권한 저장', failEvent: 'perm.reauth_fail', onVerified: savePermsAfterReauth
    }));
    $('#btnDefaultPerms').addEventListener('click', () => { A.permDraft = N.defaultPerms(); renderPermsTab(); updateUserPermLocks(); });
    $('#btnInitPerms').addEventListener('click', () => { A.permDraft = N.defaultPerms(); renderPermsTab(); updateUserPermLocks(); });

    // UID 제재 폼
    $('#modKind').addEventListener('change', fillModPresets);
    $('#modUidForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const ok = await applyUidModeration($('#modUidTarget').value, $('#modKind').value, $('#modPreset').value, $('#modCustomMinutes').value, $('#modReason').value);
      if (ok) { $('#modUidTarget').value = ''; $('#modReason').value = ''; $('#modCustomMinutes').value = ''; $('#modMsg').hidden = true; }
    });
    // IP 제재 폼
    $('#ipKind').addEventListener('change', fillIpPresets);
    $('#ipForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const ok = await applyIpModeration($('#ipAddr').value, $('#ipKind').value, $('#ipPreset').value, $('#ipCustomMinutes').value, $('#ipReason').value);
      if (ok) { $('#ipAddr').value = ''; $('#ipReason').value = ''; $('#ipCustomMinutes').value = ''; $('#ipMsg').hidden = true; }
    });

    // 설정 저장 버튼들
    $('#btnSaveMaxNotes').addEventListener('click', () => {
      const v = parseInt($('#setMaxNotes').value, 10);
      if (!Number.isInteger(v) || v < 1 || v > 500) { N.toast('1~500 사이의 정수를 입력해 주세요.', 'error'); return; }
      saveSettingChild('maxNotesPerUser', v, 'settings.update', '노트 최대 개수 기본값 = ' + v);
    });
    $('#btnSaveRealtimeLimits').addEventListener('click', saveRealtimeLimits);
    $('#btnSaveAutoApprove').addEventListener('click', () => saveSettingChild('autoApproveSignup', $('#setAutoApprove').checked === true, 'signup.autoapprove_toggle', '회원가입 자동 승인 ' + ($('#setAutoApprove').checked ? 'ON' : 'OFF')));
    $('#btnSaveAutoApproveShare').addEventListener('click', () => saveSettingChild('autoApproveShare', $('#setAutoApproveShare').checked === true, 'share.autoapprove_toggle', '공유 요청 자동 승인 ' + ($('#setAutoApproveShare').checked ? 'ON' : 'OFF')));
    $('#btnSaveAutoApproveChange').addEventListener('click', () => saveSettingChild('autoApproveShareChanges', $('#setAutoApproveChange').checked === true, 'settings.update', '공유 권한 변경 자동 승인 ' + ($('#setAutoApproveChange').checked ? 'ON' : 'OFF')));
    $('#btnSaveMaintenance').addEventListener('click', () => {
      const on = $('#setMaintToggle').checked === true; const msgTxt = $('#setMaintMsg').value.trim().slice(0, 200);
      openReauthModal({
        action: '점검 모드 전환', desc: '긴급 점검(전체 읽기 전용) 모드를 ' + (on ? '켜고 안내 문구를 저장합니다.' : '끕니다.'), confirmLabel: '재인증 후 점검 모드 저장',
        onVerified: async () => {
          try {
            await db.ref('settings/maintenanceMode').set(on);
            await db.ref('settings/maintenanceMessage').set(msgTxt);
            await db.ref('settings/updatedAt').set(sv()); await db.ref('settings/updatedBy').set(A.uid);
            await N.logAdmin('maintenance.toggle', { detail: '긴급 점검 모드 ' + (on ? 'ON' : 'OFF') + (msgTxt ? ' · ' + msgTxt : '') });
            ['#setMaintToggle', '#setMaintMsg'].forEach((s) => { const el = $(s); if (el) delete el.dataset.dirty; });
            N.toast('긴급 점검 모드를 ' + (on ? '켰어요 (관리자 외 읽기 전용)' : '껐어요') + '.', 'success');
          } catch (e) { N.toast('저장하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); }
        }
      });
    });
  }
  async function openUidQuickMod(uid, kind) {
    N.openModal(
      '<div class="modal-head"><h3>' + (kind === 'ban' ? 'UID 차단' : 'UID 타임아웃') + ' · ' + esc(emailOfUid(uid) || uid) + '</h3><button class="btn-glass btn-xs" data-close>닫기</button></div>' +
      '<form id="quickModForm" class="stack-form">' +
      '<div class="field-group"><label for="qmPreset">기간</label><select id="qmPreset">' + (kind === 'ban' ? '<option value="0">영구 차단</option><option value="1440">1일</option><option value="10080">7일</option>' : '<option value="5">5분</option><option value="10">10분</option><option value="30">30분</option><option value="60">1시간</option><option value="1440">24시간</option>') + '</select></div>' +
      '<div class="field-group"><label for="qmReason">사유</label><input type="text" id="qmReason" maxlength="200" placeholder="사유를 입력하세요"></div>' +
      '<div class="status-message error" id="qmMsg" hidden></div>' +
      '<div class="modal-actions"><button type="submit" class="btn-glass-danger">적용</button></div></form>'
    );
    const bd = $('#noteModal'); bd.querySelector('[data-close]').addEventListener('click', N.closeModal);
    $('#quickModForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const ok = await applyUidModeration(uid, kind, $('#qmPreset').value, '', $('#qmReason').value);
      if (ok) N.closeModal(); else { const m = $('#qmMsg'); m.hidden = false; m.textContent = '사유를 입력하고 대상(일반 사용자)을 확인해 주세요.'; }
    });
  }

  document.addEventListener('DOMContentLoaded', init);
  if (document.readyState !== 'loading') init();
})();
