/* ==========================================================================
   Personal Note — js/share.js (외부 공개 링크 게스트 페이지 /share/?p={slug})
   로그인 없이 공개 링크 권한(보기/편집/실시간)에 따라 노트를 열람·편집한다.
   ========================================================================== */
(function () {
  'use strict';
  const N = window.Note;
  if (!N) return;
  const $ = N.$, $$ = N.$$, esc = N.esc;

  const G = {
    slug: '', link: null, noteId: '', note: null, draft: null, presence: {},
    guestId: '', guestEmail: 'guest@public-link', role: 'guest',
    editing: false, editContent: null, rt: null, rtTimer: null, localEnding: false,
    noteL: null, draftCb: null, presCb: null, blockedTimer: null
  };
  let db;

  function guestId() {
    try {
      let id = sessionStorage.getItem('note_guest_id');
      if (!id || !/^guest_[A-Za-z0-9_-]{1,56}$/.test(id)) {
        id = 'guest_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
        sessionStorage.setItem('note_guest_id', id);
      }
      return id;
    } catch (_) { return 'guest_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  }
  function sv() { return N.SV(); }
  function show(id) { ['shareLoading', 'shareInvalid', 'shareView'].forEach((x) => { const el = document.getElementById(x); if (el) el.hidden = (x !== id); }); }
  function invalid(title, msg) { $('#shareInvalidTitle').textContent = title || '공유 링크를 찾을 수 없어요'; $('#shareInvalidMsg').textContent = msg || '링크 주소가 잘못되었거나 해제·만료되었어요.'; show('shareInvalid'); }
  function permEdit() { return !!(G.link && G.link.perms && G.link.perms.edit === true); }
  function permRealtime() { return !!(G.link && G.link.perms && G.link.perms.realtime === true && G.link.perms.edit === true); }
  function linkValidNow() {
    if (!G.link) return false;
    if (G.link.active !== true || G.link.deleted === true) return false;
    if (G.link.expiresAt > 0 && G.link.expiresAt <= Date.now()) return false;
    return true;
  }

  function init() {
    try {
      const params = new URLSearchParams(location.search);
      G.slug = (params.get('p') || '').trim();
    } catch (_) {}
    G.guestId = guestId();
    bindStatic();
    if (!N.initFirebase()) { $('#shareLoading').hidden = true; $('#viewConfig').hidden = false; return; }
    db = N.db();
    boot();
  }
  async function loadNoticeBanner() {
    try {
      const [en, txt] = await Promise.all([
        db.ref('settings/noticeBannerEnabled').once('value'),
        db.ref('settings/noticeBanner').once('value')
      ]);
      const on = en.exists() && en.val() === true && txt.exists() && String(txt.val() || '').trim() !== '';
      const el = $('#shareNoticeBanner'); if (!el) return;
      el.hidden = !on;
      if (on) $('#shareNoticeBannerText').textContent = String(txt.val() || '').trim();
    } catch (_) { /* 공지 배너는 부가 기능 — 실패해도 공유 페이지는 정상 동작 */ }
  }
  async function boot() {
    if (!/^[a-zA-Z0-9_-]{3,40}$/.test(G.slug)) { invalid('공유 링크 주소가 올바르지 않아요', '링크의 ?p= 값(slug)이 없거나 형식이 잘못되었어요.'); return; }
    loadNoticeBanner();
    // IP 차단/타임아웃 확인 (2.5초 타임아웃 · 실패 시 열림)
    const ipb = await N.checkIpBan();
    if (ipb && ipb.blocked) { showIpBlocked(ipb); return; }
    let ls;
    try { ls = await db.ref('publicLinks/' + G.slug).once('value'); } catch (e) { invalid('공유 링크를 확인하지 못했어요', '잠시 후 다시 시도해 주세요.'); return; }
    if (!ls.exists()) { invalid('공유 링크를 찾을 수 없어요', '존재하지 않는 공유 링크예요.'); return; }
    G.link = ls.val();
    if (!linkValidNow()) {
      if (G.link.expiresAt > 0 && G.link.expiresAt <= Date.now()) invalid('공유 링크가 만료되었어요', '이 공유 링크의 만료 일시가 지났어요.');
      else invalid('공유 링크가 해제되었어요', '관리자가 이 공유 링크를 해제했어요.');
      return;
    }
    G.noteId = G.link.noteId;
    let ns;
    try { ns = await db.ref('notes/' + G.noteId).once('value'); } catch (e) { invalid('노트를 열 수 없어요', '접근 권한이 없거나 링크가 만료되었어요.'); return; }
    if (!ns.exists()) { invalid('노트를 찾을 수 없어요', '노트가 삭제되었거나 존재하지 않아요.'); return; }
    G.note = ns.val();
    show('shareView');
    renderAll();
    // 실시간 리스너 (게스트 읽기 허용)
    G.noteL = (s) => { if (s.exists()) G.note = s.val(); if (!G.editing && !G.rt) renderAll(); };
    try { db.ref('notes/' + G.noteId).on('value', G.noteL, (err) => console.warn('[share] note listener', err && err.code)); } catch (_) {}
    G.draftCb = (s) => { G.draft = s.exists() ? s.val() : null; onDraft(); };
    G.presCb = (s) => { G.presence = s.exists() ? (s.val() || {}) : {}; renderPresence(); };
    if (permRealtime()) {
      try { db.ref('realtimeDrafts/' + G.noteId).on('value', G.draftCb, () => {}); } catch (_) {}
      try { db.ref('realtimePresence/' + G.noteId).on('value', G.presCb, () => {}); } catch (_) {}
    }
  }
  function showIpBlocked(ipb) {
    $('#shareLoading').hidden = true;
    $('#svBlocked').hidden = false;
    $('#svBlockedTitle').textContent = ipb.type === 'ban' ? '이 네트워크의 접근이 차단되었습니다' : '이 네트워크의 이용이 일시 제한되었습니다';
    $('#svBlockedReason').textContent = ipb.reason ? ('사유: ' + ipb.reason) : '관리자가 이 네트워크(IP)의 접근을 제한했어요.';
    const upd = () => {
      if (ipb.type === 'ban') $('#svBlockedRemaining').textContent = ipb.until ? ('남은 시간: ' + N.dur(ipb.until - Date.now())) : '영구 차단';
      else { $('#svBlockedRemaining').textContent = '남은 시간: ' + N.dur(ipb.until - Date.now()); if (Date.now() >= ipb.until) { $('#svBlocked').hidden = true; boot(); } }
    };
    upd();
    if (G.blockedTimer) clearInterval(G.blockedTimer);
    G.blockedTimer = setInterval(upd, 1000);
  }

  /* ── 렌더 ── */
  function renderAll() {
    if (!G.link) return;
    const note = G.note || {};
    $('#svTitle').textContent = note.title || '제목 없는 노트';
    $('#svMeta').textContent = 'rev ' + (note.revNumber || 0) + ' · 수정 ' + N.fmt(note.updatedAt) + (note.locked ? ' · 🔒 관리자 잠금' : '');
    $('#svBadges').innerHTML = '<span class="badge badge-indigo">🌍 외부 공개</span> ' + N.permBadges(Object.assign({}, G.link.perms, { delete: false }));
    const c = N.contentFromNote(note);
    if (c.singleMode === true) {
      const act = N.activeSectionsOf(c);
      const s0 = act[0];
      $('#svSections').innerHTML = s0
        ? '<div class="viewer-single-body" data-sid="' + esc(s0.id) + '"><p class="body">' + esc(s0.body || '') + '</p></div>'
        : '<p class="muted-note">내용이 없어요.</p>';
    } else {
      $('#svSections').innerHTML = c.sections.filter((s) => s.deleted !== true).map((s) => '<div class="viewer-section"><h3>' + esc(s.heading || '제목 없음') + '</h3><p class="body">' + esc(s.body || '') + '</p></div>').join('') || '<p class="muted-note">표시할 섹션이 없어요.</p>';
    }
    const links = c.links.filter((l) => l.deleted !== true);
    $('#svLinksWrap').hidden = links.length === 0;
    $('#svLinks').innerHTML = links.map((l) => N.validLinkUrl(l.url)
      ? '<a class="viewer-link" href="' + esc(l.url) + '" target="_blank" rel="noopener noreferrer"><span class="link-label">' + esc(l.label || l.url) + '</span><span class="link-url">' + esc(l.url) + '</span></a>'
      : '<div class="viewer-link"><span class="link-label">' + esc(l.label || '') + '</span><span class="link-url">잘못된 주소</span></div>').join('');
    const locked = note.locked === true;
    const canEdit = permEdit() && !locked && note.deleted !== true;
    const canRt = permRealtime() && !locked && note.deleted !== true;
    const rtActive = !!(G.draft && G.draft.active === true);
    $('#btnSvEdit').hidden = !canEdit || !!G.rt;
    $('#btnSvRtStart').hidden = !canRt || !!G.rt || rtActive;
    $('#btnSvJoin').hidden = !(rtActive && canRt) || !!G.rt;
    $('#svRtBanner').hidden = !(rtActive && !G.rt);
    let hint = '';
    if (locked) hint = '관리자가 이 노트를 잠갔어요. 보기만 가능해요.';
    else if (!permEdit()) hint = '보기 전용 공유 링크예요.';
    else if (!permRealtime()) hint = '편집 가능한 공유 링크예요. (실시간 편집은 불가)';
    $('#svHint').hidden = !hint; $('#svHint').textContent = hint;
    renderPresence();
  }
  function renderPresence() {
    const p = G.presence || {};
    const html = Object.keys(p).filter((k) => p[k] && p[k].online === true).map((k) =>
      '<span class="presence-pill role-' + esc(p[k].role || 'guest') + '"><span class="dot"></span>' + esc(p[k].email || k) + ' · ' + esc(N.ROLE_LABEL[p[k].role] || '게스트') + '</span>').join('');
    $('#svPresence').innerHTML = html;
    const rtp = $('#svRtPresence'); if (rtp) rtp.innerHTML = html;
  }
  function onDraft() {
    if (G.rt && !G.rt.localEnding) {
      const d = G.draft;
      if (d && d.active === false) { handleAdminStop(d); return; }
      if (d && d.active === true && d.liveUpdatedBy && d.liveUpdatedBy !== 'guest') {
        G.rt.liveContent = N.contentFromSnapshot(d.live);
        const ed = $('#svEditor');
        if (ed && !ed.contains(document.activeElement)) renderEditorInputs();
      }
    }
    if (!G.rt) renderAll();
  }
  function renderEditorInputs() {
    const c = activeContent(); if (!c) return;
    $('#svEditTitle').value = c.title || '';
    const single = c.singleMode === true;
    const tbtn = $('#btnSvToggleSingle'); if (tbtn) tbtn.textContent = single ? '섹션으로 구분하기' : '통으로 쓰기 (섹션 해제)';
    const secBlock = $('#svEditSectionsBlock'), singleBlock = $('#svEditSingleBlock');
    if (secBlock) secBlock.hidden = single;
    if (singleBlock) singleBlock.hidden = !single;
    if (single) {
      const ta = $('#svEditSingleBody'); if (ta) ta.value = N.singleBodyText(c);
      const host = $('#svEditSections'); if (host) host.innerHTML = '';
    } else {
      $('#svEditSections').innerHTML = c.sections.map((s, i) =>
        '<div class="edit-section" data-sid="' + esc(s.id) + '"><div class="row-top"><input type="text" class="gs-heading" data-sid="' + esc(s.id) + '" value="' + esc(s.heading || '') + '" maxlength="200">' +
        '<div class="edit-row-actions"><button type="button" class="btn-glass btn-xs" data-gs-up="' + esc(s.id) + '"' + (i === 0 ? ' disabled' : '') + '>↑</button><button type="button" class="btn-glass btn-xs" data-gs-down="' + esc(s.id) + '"' + (i === c.sections.length - 1 ? ' disabled' : '') + '>↓</button></div></div>' +
        '<textarea class="gs-body" data-sid="' + esc(s.id) + '" maxlength="20000">' + esc(s.body || '') + '</textarea></div>'
      ).join('') || '<p class="muted-note">섹션이 없어요.</p>';
    }
    $('#svEditLinks').innerHTML = c.links.map((l, i) =>
      '<div class="edit-link" data-lid="' + esc(l.id) + '"><div class="row-top"><input type="text" class="gl-label" data-lid="' + esc(l.id) + '" value="' + esc(l.label || '') + '" maxlength="120">' +
      '<div class="edit-row-actions"><button type="button" class="btn-glass btn-xs" data-gl-up="' + esc(l.id) + '"' + (i === 0 ? ' disabled' : '') + '>↑</button><button type="button" class="btn-glass btn-xs" data-gl-down="' + esc(l.id) + '"' + (i === c.links.length - 1 ? ' disabled' : '') + '>↓</button></div></div>' +
      '<input type="url" class="gl-url" data-lid="' + esc(l.id) + '" value="' + esc(l.url || '') + '" maxlength="2048"></div>'
    ).join('') || '<p class="muted-note">링크가 없어요.</p>';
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
      N.mergeSectionsToSingle(c, 'guest');
      renderEditorInputs(); pushLiveSchedule();
      N.toast('통으로 쓰기 모드로 바꿨어요.', 'success');
    } else {
      N.splitSingleToSections(c);
      renderEditorInputs(); pushLiveSchedule();
      N.toast('섹션으로 구분하기 모드로 바꿨어요.', 'success');
    }
  }
  function activeContent() { return G.rt ? G.rt.liveContent : G.editContent; }
  function enterEdit() {
    if (!permEdit()) { N.toast('편집 권한이 없는 공유 링크예요.', 'error'); return; }
    if (G.note.locked === true) { N.toast('관리자가 잠근 노트라 편집할 수 없어요.', 'error'); return; }
    G.editContent = N.contentFromNote(G.note); G.editing = true;
    $('#svActions').hidden = true; $('#svEditor').hidden = false; $('#svRtToolbar').hidden = true;
    $('#svEditMsg').hidden = true;
    renderEditorInputs();
  }
  function exitEdit() {
    G.editing = false; G.editContent = null; G.rt = null;
    if (G.rtTimer) { clearInterval(G.rtTimer); G.rtTimer = null; }
    $('#svEditor').hidden = true; $('#svActions').hidden = false;
    renderAll();
  }
  function revKey(rev) { return 'r' + rev + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); }
  function validate(c) {
    if (c.sections.filter((s) => s.deleted !== true).length === 0) return '최소 1개의 섹션이 필요해요.';
    for (const l of c.links) { if (l.deleted !== true && !N.validLinkUrl(l.url)) return '링크 주소는 http:// 또는 https:// 로 시작해야 해요.'; }
    return '';
  }
  async function readFreshGuestNote() {
    try { const s = await db.ref('notes/' + G.noteId).once('value'); return s.exists() ? s.val() : null; } catch (_) { return null; }
  }
  async function saveGuestEdit() {
    const c = G.editContent; if (!c) return;
    const err = validate(c); if (err) { $('#svEditMsg').hidden = false; $('#svEditMsg').textContent = err; return; }
    let note = G.note || {};
    // createdAt 에 미해석 ServerValue.TIMESTAMP 센티널이 남아 있으면 서버 값으로 먼저 교체한다
    if (!Number.isFinite(note.createdAt) || N.hasCreatedAtSentinel(note)) { const fresh = await readFreshGuestNote(); if (fresh) { G.note = fresh; note = fresh; } }
    const newNote = N.assertNoteWritable(Object.assign({}, note, { title: String(c.title || '').slice(0, 200) || '제목 없는 노트', singleMode: c.singleMode === true, sections: N.sectionsMap(c.sections), revNumber: (note.revNumber || 0) + 1, updatedAt: sv(), updatedBy: 'guest' }));
    const lm = N.linksMap(c.links);
    if (Object.keys(lm).length) newNote.links = lm; else delete newNote.links;
    delete newNote.deletedAt; delete newNote.deletedBy;
    try {
      await db.ref('notes/' + G.noteId).set(newNote);
      const rev = newNote.revNumber;
      const fresh = await readFreshGuestNote(); G.note = fresh || newNote; // 서버 해석값(숫자 createdAt·updatedAt)
      await db.ref('noteHistory/' + G.noteId + '/' + revKey(rev)).set({ revNumber: rev, editType: 'normal', editorUid: 'guest', editorEmail: G.guestEmail, editorRole: 'guest', createdAt: sv(), summary: '방문자 편집', before: N.snapshotOfNote(note), after: N.snapshotOfNote(newNote) });
      exitEdit();
      N.toast('저장했어요. (rev ' + rev + ')', 'success');
    } catch (e) { $('#svEditMsg').hidden = false; $('#svEditMsg').textContent = '저장하지 못했어요. (' + (e && e.code || 'ERR') + ')'; }
  }

  /* ── 게스트 실시간 편집 ── */
  async function writeGuestPresence(online) {
    try { await db.ref('realtimePresence/' + G.noteId + '/' + G.guestId).set({ online: online === true, email: G.guestEmail, role: 'guest', displayName: '게스트', lastSeen: sv() }); } catch (e) { console.warn('[share] presence', e && e.code); }
  }
  async function startGuestRealtime() {
    if (!permRealtime()) { N.toast('실시간 편집 권한이 없는 공유 링크예요.', 'error'); return; }
    if (G.note.locked === true) { N.toast('관리자가 잠근 노트라 실시간 편집을 열 수 없어요.', 'error'); return; }
    if (G.draft && G.draft.active === true) { await joinGuestRealtime(); return; }
    const note = G.note || {};
    const content = N.contentFromNote(note);
    const draft = {
      active: true, baseSnapshot: N.snapshotOfNote(note), baseRevNumber: note.revNumber || 0,
      startedBy: 'guest', startedByEmail: G.guestEmail, startedAt: sv(),
      live: N.snapshotFromContent(content), liveUpdatedAt: sv(), liveUpdatedBy: 'guest',
      participants: { [G.guestId]: { email: G.guestEmail, role: 'guest', joinedAt: sv() } }
    };
    try { await db.ref('realtimeDrafts/' + G.noteId).set(draft); } catch (e) { N.toast('실시간 편집을 시작하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); return; }
    await writeGuestPresence(true);
    enterRtLocal({ content: content, draft: draft, baseSnapshot: draft.baseSnapshot, baseRevNumber: draft.baseRevNumber, expiresAt: draft.expiresAt || 0 });
  }
  async function joinGuestRealtime() {
    if (!permRealtime()) return;
    const d = G.draft; if (!d || d.active !== true) { N.toast('진행 중인 실시간 편집 세션이 없어요.', 'warn'); return; }
    const parts = Object.assign({}, d.participants || {});
    if (!parts[G.guestId]) parts[G.guestId] = { email: G.guestEmail, role: 'guest', joinedAt: sv() };
    try {
      await db.ref('realtimeDrafts/' + G.noteId).update({ liveUpdatedAt: sv(), liveUpdatedBy: 'guest', participants: parts });
      await writeGuestPresence(true);
    } catch (e) { N.toast('실시간 편집에 참여하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error'); return; }
    enterRtLocal({ content: N.contentFromSnapshot(d.live), draft: d, baseSnapshot: d.baseSnapshot, baseRevNumber: d.baseRevNumber, expiresAt: d.expiresAt || 0 });
  }
  function enterRtLocal(o) {
    G.rt = { liveContent: o.content, draft: o.draft, baseSnapshot: o.baseSnapshot, baseRevNumber: o.baseRevNumber, expiresAt: o.expiresAt || 0, localEnding: false };
    G.editing = true; G.editContent = null;
    $('#svActions').hidden = true; $('#svEditor').hidden = false; $('#svRtToolbar').hidden = false;
    $('#svEditMsg').hidden = true;
    renderEditorInputs();
    if (G.rtTimer) clearInterval(G.rtTimer);
    G.rtTimer = setInterval(updateCountdown, 1000);
    updateCountdown();
  }
  function updateCountdown() {
    const chip = $('#svCountdown'); if (!chip) return;
    if (!G.rt) { chip.hidden = true; return; }
    const dd = G.draft;
    const exp = (dd && typeof dd.expiresAt === 'number' && dd.expiresAt > 0) ? dd.expiresAt : (G.rt.expiresAt || 0);
    if (!exp) { chip.hidden = false; chip.className = 'rt-chip'; chip.textContent = '⏱ 시간 제한 없음'; return; }
    const remain = exp - Date.now();
    chip.hidden = false; chip.className = 'rt-chip' + (remain <= 60000 ? ' warn' : '');
    chip.textContent = '⏱ 남은 시간 ' + N.fmtClock(Math.max(0, remain));
    if (remain <= 0 && !G.rt.localEnding) endGuestRealtime('time_limit');
  }
  let liveTimer = null;
  function pushLiveSchedule() {
    if (!G.rt) return;
    if (liveTimer) clearTimeout(liveTimer);
    liveTimer = setTimeout(async () => {
      liveTimer = null;
      if (!G.rt || G.rt.localEnding) return;
      const cur = G.draft || {};
      const parts = Object.assign({}, cur.participants || {});
      const prev = parts[G.guestId] || {};
      parts[G.guestId] = { email: G.guestEmail, role: 'guest', joinedAt: prev.joinedAt || Date.now() };
      try { await db.ref('realtimeDrafts/' + G.noteId).update({ live: N.snapshotFromContent(G.rt.liveContent), liveUpdatedAt: sv(), liveUpdatedBy: 'guest', participants: parts }); } catch (e) { console.warn('[share] live', e && e.code); }
    }, 320);
  }
  async function endGuestRealtime(stopReason) {
    if (!G.rt || G.rt.localEnding) return;
    if (liveTimer) { clearTimeout(liveTimer); liveTimer = null; }
    const rt = G.rt; rt.localEnding = true;
    try {
      let note = Object.assign({}, G.note || {});
      if (!Number.isFinite(note.createdAt) || N.hasCreatedAtSentinel(note)) { const f = await readFreshGuestNote(); if (f) { G.note = f; note = Object.assign({}, f); } }
      const draftNow = Object.assign({}, G.draft || rt.draft || {});
      const content = rt.liveContent;
      const newNote = N.assertNoteWritable(Object.assign({}, note, { title: String(content.title || '').slice(0, 200) || '제목 없는 노트', singleMode: content.singleMode === true, sections: N.sectionsMapForWrite(content.sections, note, 'guest'), revNumber: (note.revNumber || rt.baseRevNumber || 0) + 1, updatedAt: sv(), updatedBy: 'guest' }));
      const lm = N.linksMapForWrite(content.links, note, 'guest');
      if (Object.keys(lm).length) newNote.links = lm; else delete newNote.links;
      delete newNote.deletedAt; delete newNote.deletedBy;
      await db.ref('notes/' + G.noteId).set(newNote);
      const rev = newNote.revNumber;
      const freshNote = await readFreshGuestNote(); G.note = freshNote || newNote; // 서버 해석값을 캐시에 반영
      const parts = Object.assign({}, draftNow.participants || {});
      if (!parts[G.guestId]) parts[G.guestId] = { email: G.guestEmail, role: 'guest', joinedAt: Date.now() };
      await db.ref('noteHistory/' + G.noteId + '/' + revKey(rev)).set({
        revNumber: rev, editType: 'realtime', editorUid: 'guest', editorEmail: G.guestEmail, editorRole: 'guest', createdAt: sv(),
        summary: stopReason === 'time_limit' ? '실시간 편집 (제한 시간 만료)' : '실시간 편집',
        before: rt.baseSnapshot, after: N.snapshotFromContent(content, { revNumber: rev }),
        startedBy: draftNow.startedBy || 'guest', startedByEmail: draftNow.startedByEmail || G.guestEmail, startedAt: draftNow.startedAt || Date.now(),
        endedBy: 'guest', endedByEmail: G.guestEmail, endedAt: sv(), participants: parts, stopReason: stopReason
      });
      await db.ref('realtimeDrafts/' + G.noteId).update({ active: false, stopReason: stopReason, stoppedBy: 'guest', stoppedAt: sv(), endedBy: 'guest', endedByEmail: G.guestEmail, endedAt: sv() });
      await writeGuestPresence(false);
      if (stopReason === 'time_limit') N.toast('실시간 편집 제한 시간이 만료되어 현재 내용을 저장하고 종료했습니다.', 'warn', 7000);
      else N.toast('실시간 편집을 종료하고 기록을 저장했어요.', 'success');
      exitEdit();
    } catch (e) {
      N.toast('실시간 편집을 저장하지 못했어요. (' + (e && e.code || 'ERR') + ')', 'error');
      rt.localEnding = false;
    }
  }
  function handleAdminStop(d) {
    if (!G.rt) return;
    const rt = G.rt; rt.localEnding = true;
    if (G.rtTimer) { clearInterval(G.rtTimer); G.rtTimer = null; }
    try { writeGuestPresence(false); } catch (_) {}
    const sr = d.stopReason;
    if (sr === 'admin_save_stop') N.toast('관리자가 실시간 편집 세션을 종료했습니다. 현재 내용이 저장되었습니다.', 'warn', 7000);
    else if (sr === 'admin_discard_stop') N.toast('관리자가 실시간 편집 세션을 종료했습니다. 저장되지 않은 변경 사항은 버려졌습니다.', 'warn', 7000);
    else N.toast('관리자가 실시간 편집 세션을 종료했습니다.', 'warn', 7000);
    exitEdit();
    db.ref('notes/' + G.noteId).once('value').then((s) => { if (s.exists()) G.note = s.val(); renderAll(); }).catch(() => renderAll());
  }

  /* ── 이벤트 ── */
  let bound = false;
  function bindStatic() {
    if (bound) return; bound = true;
    $('#btnSvEdit').addEventListener('click', enterEdit);
    $('#btnSvRtStart').addEventListener('click', startGuestRealtime);
    $('#btnSvJoin').addEventListener('click', joinGuestRealtime);
    $('#btnSvSave').addEventListener('click', saveGuestEdit);
    $('#btnSvCancel').addEventListener('click', exitEdit);
    $('#btnSvRtEnd').addEventListener('click', () => endGuestRealtime('normal_end'));
    $('#btnSvToggleSingle').addEventListener('click', toggleSingleMode);
    $('#btnSvAddSection').addEventListener('click', () => { const c = activeContent(); if (!c) return; c.sections.push({ id: N.newId('s'), heading: '', body: '', deleted: false }); renderEditorInputs(); pushLiveSchedule(); });
    $('#btnSvAddLink').addEventListener('click', () => { const c = activeContent(); if (!c) return; c.links.push({ id: N.newId('l'), label: '', url: 'https://', deleted: false }); renderEditorInputs(); pushLiveSchedule(); });
    document.addEventListener('click', (e) => {
      const t = e.target.closest ? e.target.closest('[data-gs-up],[data-gs-down],[data-gl-up],[data-gl-down]') : null;
      if (!t) return;
      const c = activeContent(); if (!c) return;
      const move = (arr, id, dir) => { const i = arr.findIndex((x) => x.id === id); const j = i + dir; if (i < 0 || j < 0 || j >= arr.length) return; const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp; };
      if (t.dataset.gsUp) move(c.sections, t.dataset.gsUp, -1);
      else if (t.dataset.gsDown) move(c.sections, t.dataset.gsDown, 1);
      else if (t.dataset.glUp) move(c.links, t.dataset.glUp, -1);
      else if (t.dataset.glDown) move(c.links, t.dataset.glDown, 1);
      renderEditorInputs(); pushLiveSchedule();
    });
    document.addEventListener('input', (e) => {
      const c = activeContent(); if (!c) return;
      const el = e.target;
      if (el.id === 'svEditSingleBody') { N.setSingleBodyText(c, el.value); pushLiveSchedule(); return; }
      if (el.id === 'svEditTitle') { c.title = el.value; pushLiveSchedule(); return; }
      if (el.classList.contains('gs-heading')) { const s = c.sections.find((x) => x.id === el.dataset.sid); if (s) { s.heading = el.value; pushLiveSchedule(); } return; }
      if (el.classList.contains('gs-body')) { const s = c.sections.find((x) => x.id === el.dataset.sid); if (s) { s.body = el.value; pushLiveSchedule(); } return; }
      if (el.classList.contains('gl-label')) { const l = c.links.find((x) => x.id === el.dataset.lid); if (l) { l.label = el.value; pushLiveSchedule(); } return; }
      if (el.classList.contains('gl-url')) { const l = c.links.find((x) => x.id === el.dataset.lid); if (l) { l.url = el.value; pushLiveSchedule(); } }
    });
  }

  document.addEventListener('DOMContentLoaded', init);
  if (document.readyState !== 'loading') init();
})();
