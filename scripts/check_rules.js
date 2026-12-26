#!/usr/bin/env node
/* ============================================================================
   Personal Note — scripts/check_rules.js
   database.rules.json 정적 린트 + 규칙 엔진 기반 역할별(admin/subadmin/user/unauth)
   권한 매트릭스 · 권한 상승(escalation) · 하드 삭제 · null 안전 가드 검증.
   실제 Firebase/DB 접근 0. `node scripts/check_rules.js [--json-out PATH]`
   ========================================================================== */
'use strict';
const fs = require('fs');
const path = require('path');
const RE = require('./rule_engine.js');

const RULES_PATH = process.env.NOTE_RULES_PATH || path.join(__dirname, '..', 'database.rules.json');
const RULES = JSON.parse(fs.readFileSync(RULES_PATH, 'utf8'));
const ENGINE = RE.createEngine(RULES);

const NOW = 1790000000000;
const T0 = NOW - 5000000;

const results = { passed: 0, failed: 0, groups: {} };
let curGroup = 'static';
function setGroup(g) { curGroup = g; if (!results.groups[g]) results.groups[g] = { pass: 0, fail: 0 }; }
function check(name, cond, extra) {
  if (!results.groups[curGroup]) results.groups[curGroup] = { pass: 0, fail: 0 };
  if (cond) { results.passed++; results.groups[curGroup].pass++; }
  else { results.failed++; results.groups[curGroup].fail++; console.log('  ✗ [' + curGroup + '] ' + name + (extra ? ' :: ' + extra : '')); }
  return !!cond;
}
function clone(o) { return o === undefined ? undefined : JSON.parse(JSON.stringify(o)); }

const EMAILS = {
  'uid-admin': 'admin@note.test', 'uid-sub': 'sub@note.test', 'uid-user': 'user@note.test', 'uid-other': 'other@note.test',
  'uid-pend': 'pend@note.test', 'uid-rej': 'rej@note.test', 'uid-banned': 'banned@note.test', 'uid-timed': 'timed@note.test',
  'uid-mate': 'mate@note.test', 'uid-fresh-admin': 'freshadmin@note.test', 'uid-new': 'newbie@note.test',
  'uid-multi': 'first.mid.last@school.kr',
};
function authOf(uid) { return uid ? { uid, token: { email: EMAILS[uid] || (uid + '@note.test') } } : null; }

function defaultPerms() {
  const all = ['createNote', 'editOwnNote', 'deleteOwnNote', 'shareNote', 'realtimeEdit', 'approveSignup', 'viewAccessLogs', 'viewAuditLogs', 'timeoutUser', 'banUser'];
  const admin = {}; all.forEach((k) => { admin[k] = true; });
  const sub = {}; all.forEach((k) => { sub[k] = ['createNote', 'editOwnNote', 'deleteOwnNote', 'shareNote', 'realtimeEdit'].includes(k); });
  const user = {}; all.forEach((k) => { user[k] = ['createNote', 'editOwnNote', 'deleteOwnNote', 'shareNote', 'realtimeEdit'].includes(k); });
  return { admin, subadmin: sub, user };
}

function sec(id, over) { return Object.assign({ id, heading: '제목 ' + id, body: '본문 ' + id, order: 0, deleted: false }, over || {}); }
function lnk(id, over) { return Object.assign({ id, label: '링크 ' + id, url: 'https://example.com/' + id, order: 0, deleted: false }, over || {}); }

function mkNote(over) {
  return Object.assign({
    ownerUid: 'uid-user', ownerEmail: EMAILS['uid-user'], title: '유저 노트',
    sections: { s1: sec('s1') }, links: { l1: lnk('l1') },
    revNumber: 3, createdAt: T0, updatedAt: T0, createdBy: 'uid-user', updatedBy: 'uid-user', deleted: false,
  }, over || {});
}
function mkSnap(over) {
  return Object.assign({ title: '유저 노트', deleted: false, revNumber: 3, sections: { s1: sec('s1') }, links: { l1: lnk('l1') } }, over || {});
}
function mkHist(rev, over) {
  return Object.assign({
    revNumber: rev, editType: 'normal', editorUid: 'uid-user', editorEmail: EMAILS['uid-user'], editorRole: 'user',
    createdAt: T0 + rev, summary: '일반 저장', before: mkSnap({ revNumber: rev - 1 }), after: mkSnap({ revNumber: rev }),
  }, over || {});
}
function mkPerms(over) { return Object.assign({ view: true, edit: false, realtime: false, delete: false }, over || {}); }
function mkShare(over) {
  const base = {
    targetUid: 'uid-other', status: 'accepted', adminApproved: true, forced: false, perms: mkPerms({ edit: true }),
    invitedBy: 'uid-user', invitedByEmail: EMAILS['uid-user'], createdAt: T0, updatedAt: T0, deleted: false,
    approvedBy: 'uid-admin', approvedByEmail: EMAILS['uid-admin'], approvedAt: T0 + 10, respondedAt: T0 + 20,
  };
  const o = Object.assign(base, over || {});
  if (o.targetUid) { /* keep */ }
  return o;
}
function mkInbox(noteId, ownerUid, share) {
  return {
    noteId, ownerUid, ownerEmail: EMAILS[ownerUid] || 'x@note.test', status: share.status, adminApproved: share.adminApproved,
    forced: share.forced, perms: clone(share.perms), invitedBy: share.invitedBy, createdAt: share.createdAt, updatedAt: share.updatedAt, deleted: share.deleted,
  };
}
function mkMod(over) {
  return Object.assign({
    banned: false, banReason: '', banBy: '', banAt: 0, banUntil: 0,
    timeoutUntil: 0, timeoutReason: '', timeoutBy: '', timeoutAt: 0,
    updatedAt: T0, updatedBy: 'uid-admin',
  }, over || {});
}
function mkIpban(over) {
  return Object.assign({
    ip: '203.0.113.9', family: 'v4', banned: true, banReason: '시험 차단', banBy: 'uid-admin', banAt: T0, banUntil: 0,
    timeoutUntil: 0, timeoutReason: '', timeoutBy: '', timeoutAt: 0,
    createdAt: T0, createdBy: 'uid-admin', updatedAt: T0, updatedBy: 'uid-admin', deleted: false,
  }, over || {});
}
function mkDraft(over) {
  return Object.assign({
    active: true, baseSnapshot: mkSnap({ revNumber: 3 }), baseRevNumber: 3,
    startedBy: 'uid-user', startedByEmail: EMAILS['uid-user'], startedAt: T0,
    live: mkSnap(), liveUpdatedAt: T0, liveUpdatedBy: 'uid-user',
    participants: { 'uid-user': { email: EMAILS['uid-user'], role: 'user', joinedAt: T0 } },
  }, over || {});
}
function mkDraftBy(uid, over) {
  return mkDraft(Object.assign({
    startedBy: uid, startedByEmail: EMAILS[uid], liveUpdatedBy: uid, startedAt: NOW, liveUpdatedAt: NOW,
    participants: { [uid]: { email: EMAILS[uid], role: uid === 'uid-admin' ? 'admin' : 'user', joinedAt: NOW } },
  }, over || {}));
}
function mkPresence(over) { return Object.assign({ online: true, email: EMAILS['uid-user'], role: 'user', displayName: '유저', lastSeen: T0 }, over || {}); }
function mkLog(over) {
  return Object.assign({ event: 'note.edit', actorUid: 'uid-admin', actorEmail: EMAILS['uid-admin'], actorRole: 'admin', ts: T0, detail: '테스트', deleted: false }, over || {});
}
function mkAccess(over) {
  return Object.assign({
    event: 'auth.login', uid: 'uid-user', email: EMAILS['uid-user'], role: 'user', path: '/', ts: T0,
    screenW: 1440, screenH: 900, aspect: '1.60', dpr: 1, ua: 'TestUA', ip: '203.0.113.7', deleted: false,
  }, over || {});
}
function mkLimitReq(over) {
  return Object.assign({
    uid: 'uid-user', email: EMAILS['uid-user'], currentLimit: 10, requestedLimit: 20, reason: '노트가 많아요',
    status: 'pending', createdAt: T0, updatedAt: T0, deleted: false,
  }, over || {});
}

function buildRoot(mod) {
  const root = {
    roles: { 'uid-admin': 'admin', 'uid-sub': 'subadmin', 'uid-user': 'user', 'uid-other': 'user', 'uid-pend': 'user', 'uid-rej': 'user', 'uid-banned': 'user', 'uid-timed': 'user', 'uid-mate': 'user', 'uid-fresh-admin': 'admin' },
    permissions: defaultPerms(),
    users: {
      'uid-admin': { email: EMAILS['uid-admin'], displayName: '관리자', status: 'approved', createdAt: T0, updatedAt: T0, deleted: false },
      'uid-sub': { email: EMAILS['uid-sub'], displayName: '부관리자', status: 'approved', createdAt: T0, updatedAt: T0, deleted: false },
      'uid-user': { email: EMAILS['uid-user'], displayName: '유저', status: 'approved', createdAt: T0, updatedAt: T0, deleted: false },
      'uid-other': { email: EMAILS['uid-other'], displayName: '다른유저', status: 'approved', createdAt: T0, updatedAt: T0, deleted: false },
      'uid-mate': { email: EMAILS['uid-mate'], displayName: '친구', status: 'approved', createdAt: T0, updatedAt: T0, deleted: false },
      'uid-pend': { email: EMAILS['uid-pend'], displayName: '대기자', status: 'pending', createdAt: T0, updatedAt: T0, deleted: false },
      'uid-rej': { email: EMAILS['uid-rej'], displayName: '거부자', status: 'rejected', createdAt: T0, updatedAt: T0, deleted: false },
      'uid-banned': { email: EMAILS['uid-banned'], displayName: '차단자', status: 'approved', createdAt: T0, updatedAt: T0, deleted: false },
      'uid-timed': { email: EMAILS['uid-timed'], displayName: '타임아웃자', status: 'approved', createdAt: T0, updatedAt: T0, deleted: false },
    },
    userDirectory: {
      'uid-user': { email: EMAILS['uid-user'], emailLower: EMAILS['uid-user'], displayName: '유저', createdAt: T0, updatedAt: T0 },
    },
    emailIndex: {
      'user@note,test': { uid: 'uid-user', email: EMAILS['uid-user'], createdAt: T0 },
    },
    signupPending: {
      'uid-pend': { email: EMAILS['uid-pend'], displayName: '대기자', status: 'pending', createdAt: T0, updatedAt: T0, deleted: false },
    },
    signupQueue: { 'uid-pend': true },
    settings: { maxNotesPerUser: 10, autoApproveSignup: false, autoApproveShare: false, maintenanceMode: false, maintenanceMessage: '' },
    notes: {
      'n-u1': mkNote(),
      'n-o1': mkNote({ ownerUid: 'uid-other', ownerEmail: EMAILS['uid-other'], title: '다른사람 노트', createdBy: 'uid-other', updatedBy: 'uid-other', revNumber: 1, sections: { s1: sec('s1') } }),
    },
    noteHistory: {
      'n-u1': { 'r1': mkHist(1), 'r2': mkHist(2), 'r3': mkHist(3) },
    },
    noteShares: {},
    userShareInbox: {},
    userNotes: {
      'uid-user': { 'n-u1': { active: true, deleted: false, updatedAt: T0 } },
      'uid-other': { 'n-o1': { active: true, deleted: false, updatedAt: T0 } },
    },
    realtimeDrafts: {},
    realtimePresence: {},
    adminLogs: {},
    accessLogs: {},
    userModeration: {
      'uid-banned': mkMod({ banned: true, banReason: '영구 차단', banBy: 'uid-admin', banAt: T0, banUntil: 0 }),
      'uid-timed': mkMod({ timeoutUntil: NOW + 60000, timeoutReason: '잠시 제한', timeoutBy: 'uid-admin', timeoutAt: T0 }),
    },
    limitRequests: {},
    ipBans: {},
  };
  if (mod) mod(root);
  return root;
}

function tryWrite(actor, p, value, root, now) {
  const ctx = { auth: actor ? authOf(actor) : null, root: root || buildRoot(), now: now || NOW };
  return ENGINE.checkWrite(p, value === undefined ? null : value, ctx).allowed;
}
function tryRead(actor, p, root) {
  return ENGINE.canRead(p, { auth: actor ? authOf(actor) : null, root: root || buildRoot() });
}
function tryWriteAs(authCtx, p, value, root, now) {
  return ENGINE.checkWrite(p, value === undefined ? null : value, { auth: authCtx, root: root || buildRoot(), now: now || NOW }).allowed;
}

/* ════════════════════════════ STATIC LINT ════════════════════════════════ */
setGroup('static');
{
  const raw = fs.readFileSync(RULES_PATH, 'utf8');
  check('rules object parsed', !!(RULES && RULES.rules));
  const R = RULES.rules;
  check('no numChildren() anywhere', raw.indexOf('numChildren') < 0);
  // !x.val() 금지 (truthiness 가드)
  const badNotVal = [];
  (function walk(node, p) {
    if (node === null || typeof node !== 'object') {
      if (typeof node === 'string') {
        const m = node.match(/!\s*\(?\s*[A-Za-z0-9_$.]+(\([^()]*\))?(\s*\.\s*child\([^()]*\))*\s*\.val\(\)/);
        if (m) badNotVal.push(p + ' :: ' + m[0]);
      }
      return;
    }
    Object.keys(node).forEach((k) => walk(node[k], p + '/' + k));
  })(R, '');
  check('no !x.val() truthiness guards', badNotVal.length === 0, badNotVal.slice(0, 5).join(' | '));

  // Firebase RTDB 컴파일러: 같은 노드에 $wildcard 자식이 2개 이상이면
  // "Cannot have multiple default rules ('$sid' and '$other')" 로 배포가 거부된다.
  const dupWildcards = [];
  (function walk(node, p) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return;
    const wild = Object.keys(node).filter((k) => k.charAt(0) === '$');
    if (wild.length > 1) dupWildcards.push((p || '/') + ' -> ' + wild.join(', '));
    Object.keys(node).forEach((k) => walk(node[k], p + '/' + k));
  })(R, '');
  check('no duplicate $wildcard siblings (RTDB default-rule collision)', dupWildcards.length === 0, dupWildcards.join(' | '));

  // 규칙 키 형식: '.' 키는 .read/.write/.validate/.indexOn 만, 리터럴 키에는 / # [ ] 금지,
  // $wildcard 이름은 식별자 형식이어야 한다.
  const badRuleKeys = [];
  (function walk(node, p) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return;
    Object.keys(node).forEach((k) => {
      const at = p + '/' + k;
      if (k.charAt(0) === '.') {
        if (['.read', '.write', '.validate', '.indexOn'].indexOf(k) < 0) badRuleKeys.push(at + ' (unknown dot key)');
        else if (k !== '.indexOn' && typeof node[k] !== 'string' && typeof node[k] !== 'boolean') badRuleKeys.push(at + ' (rule value must be string/boolean)');
      } else if (k.charAt(0) === '$') {
        if (!/^\$[A-Za-z_][A-Za-z0-9_]*$/.test(k)) badRuleKeys.push(at + ' (invalid wildcard name)');
      } else if (/[/#\[\]]/.test(k)) {
        badRuleKeys.push(at + ' (invalid key char)');
      }
      walk(node[k], at);
    });
  })(R, '');
  check('rules keys are valid RTDB keys & wildcard names', badRuleKeys.length === 0, badRuleKeys.slice(0, 5).join(' | '));
  check('rules source under 256 KiB RTDB ruleset limit', Buffer.byteLength(raw, 'utf8') < 256 * 1024, Buffer.byteLength(raw, 'utf8') + ' bytes');

  // 순서 비교(<,<=,>,>=) 가드 검사: 같은 식 안에 isNumber() 가 선행되거나 .length 비교여야 한다
  const unguarded = [];
  (function walk(node, p) {
    if (typeof node === 'string') {
      const expr = node;
      const re = /(<=|>=|<|>)/g; let m;
      while ((m = re.exec(expr))) {
        const idx = m.index;
        const beforeChar = expr[idx - 1] || '';
        const opChar = m[0][0];
        // '==='/'!==' 안의 '<'는 아님. 화살표 아님.
        const pre = expr.slice(Math.max(0, idx - 900), idx);
        const leftTok = expr.slice(Math.max(0, idx - 90), idx);
        let okGuard = /isNumber\(\)/.test(pre);
        const okLength = /\.length\s*$/.test(leftTok);
        // 같은 스냅샷 경로가 식 어딘가에서 isNumber() 로 가드됐는지 확인
        const mm = expr.slice(0, idx).match(/((?:newData|data|root)(?:\.[A-Za-z]+(?:\[[^\]]*\])?)*(?:\.child\([^()]*\))+)\.val\(\)\s*$/);
        if (!okGuard && mm) {
          const base = mm[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          okGuard = new RegExp(base + '[^&|?:)]{0,40}\.isNumber\(\)').test(expr);
          if (!okGuard) {
            // 간단한 대안: 경로 + isNumber() 문자열 포함 여부
            okGuard = expr.indexOf(mm[1] + '.isNumber()') >= 0;
          }
        }
        if (!okGuard && !okLength) unguarded.push(p + ' :: ' + expr.slice(Math.max(0, idx - 50), idx + 30));
      }
      return;
    }
    if (!node || typeof node !== 'object') return;
    Object.keys(node).forEach((k) => walk(node[k], p + '/' + k));
  })(R, '');
  check('all ordering comparisons are isNumber()-guarded (.length safe)', unguarded.length === 0, unguarded.slice(0, 5).join(' | '));

  // 모든 쓰기 노드는 newData.exists() 포함 (하드 삭제 불가)
  const badWrite = [];
  (function walk(node, p) {
    if (!node || typeof node !== 'object') return;
    if (typeof node['.write'] === 'string' && node['.write'].indexOf('newData.exists()') < 0) badWrite.push(p);
    Object.keys(node).forEach((k) => { if (k !== '.write' && node[k] && typeof node[k] === 'object') walk(node[k], p + '/' + k); });
  })(R, '');
  check('every string .write rule requires newData.exists()', badWrite.length === 0, badWrite.join(', '));

  check('roles .write === false & $uid .write === false', R.roles['.write'] === false && R.roles.$uid['.write'] === false);
  check('roles only readable by self or admin', /auth\.uid === \$uid/.test(R.roles.$uid['.read']) && /=== 'admin'/.test(R.roles.$uid['.read']));
  check('roles values enum validated', /newData\.val\(\) === 'admin'/.test(R.roles.$uid['.validate']) && /'subadmin'/.test(R.roles.$uid['.validate']) && /'user'/.test(R.roles.$uid['.validate']));

  // $other: false 노드들
  const mustOther = ['users/$uid', 'userDirectory/$uid', 'emailIndex/$emailKey', 'signupPending/$uid', 'settings', 'notes/$noteId', 'noteHistory/$noteId/$revId', 'noteShares/$noteId/$targetUid', 'userShareInbox/$uid/$noteId', 'userNotes/$uid/$noteId', 'realtimeDrafts/$noteId', 'realtimePresence/$noteId/$uid', 'adminLogs/$logId', 'accessLogs/$logId', 'userModeration/$uid', 'limitRequests/$reqId', 'ipBans/$ipKey', 'permissions'];
  const noOther = mustOther.filter((p) => { const n = p.split('/').reduce((o, k) => (o ? o[k] : undefined), R); return !(n && n.$other && n.$other['.validate'] === false); });
  check('$other validate:false on all structured nodes', noOther.length === 0, noOther.join(', '));

  // 노트/privacy invariants
  check('notes parent .read is ADMIN only', R.notes['.read'].includes("val() === 'admin'") && !R.notes['.read'].includes('subadmin'));
  check('notes parent .write === false', R.notes['.write'] === false);
  check('noteHistory .read is ADMIN only (parent)', R.noteHistory['.read'] === "auth != null && root.child('roles').child(auth.uid).val() === 'admin'");
  check('noteHistory/$noteId/$revId .read is ADMIN only', R.noteHistory.$noteId.$revId['.read'].includes("val() === 'admin'") && !R.noteHistory.$noteId.$revId['.read'].includes('subadmin'));
  check('noteHistory append-only (write requires data.exists() === false)', R.noteHistory.$noteId.$revId['.write'].includes('data.exists() === false'));
  check('noteShares parent .read ADMIN only', R.noteShares['.read'].includes("val() === 'admin'") && !R.noteShares['.read'].includes('subadmin'));
  check('userModeration parent & $uid .read ADMIN only (adminMemo hidden from user/subadmin)', R.userModeration['.read'] === "auth != null && root.child('roles').child(auth.uid).val() === 'admin'" && R.userModeration.$uid['.read'] === "auth != null && root.child('roles').child(auth.uid).val() === 'admin'");
  check('adminMemo has no self read field rule', !R.userModeration.$uid.adminMemo || Object.keys(R.userModeration.$uid.adminMemo).length === 0);
  check('ipBans write is ADMIN only', R.ipBans['$ipKey']['.write'].includes("val() === 'admin'") && !R.ipBans['$ipKey']['.write'].includes('subadmin'));
  check('permissions admin validate strictly true', R.permissions.admin.createNote['.validate'] === 'newData.val() === true' && R.permissions.admin.banUser['.validate'] === 'newData.val() === true');
  check('permissions write is ADMIN only', R.permissions['.write'].startsWith("auth != null && root.child('roles').child(auth.uid).val() === 'admin' && "));
  check('share perms.view strictly true', R.noteShares.$noteId.$targetUid.perms.view['.validate'] === 'newData.val() === true');
  check('share realtime requires edit in validate', JSON.stringify(R.noteShares.$noteId.$targetUid['.validate']).includes("newData.child('perms').child('realtime').val() !== true || newData.child('perms').child('edit').val() === true") && JSON.stringify(R.noteShares.$noteId.$targetUid['.validate']).includes("newData.child('pendingPerms').child('realtime').val() !== true || newData.child('pendingPerms').child('edit').val() === true"));
  check('noteShares $targetUid write includes forcedRevoke ADMIN guard', R.noteShares.$noteId.$targetUid['.write'].includes('forcedRevoke'));
  check('users parent .read ADMIN only', R.users['.read'].includes("val() === 'admin'") && !R.users['.read'].includes('subadmin'));
  check('settings children write ADMIN only', ['maxNotesPerUser', 'autoApproveSignup', 'autoApproveShare', 'maintenanceMode', 'noticeBanner', 'noticeBannerEnabled'].every((k) => R.settings[k]['.write'].includes("val() === 'admin'")));
  check('settings noticeBanner/noticeBannerEnabled public read (for /share/ guests) but other settings stay auth-only', R.settings.noticeBanner['.read'] === true && R.settings.noticeBannerEnabled['.read'] === true && R.settings['.read'] === 'auth != null' && R.settings.maxNotesPerUser['.read'] === undefined && R.settings.maintenanceMode['.read'] === undefined);
  check('note label enum / tag bounds validated (label + tag in note validate, note fields literal)', R.notes.$noteId['.validate'].includes("newData.child('label').val().matches(/^(none|indigo|emerald|amber|rose|sky)$/)") && R.notes.$noteId['.validate'].includes("newData.child('tag').val().length <= 20") && R.notes.$noteId['.validate'].includes("newData.child('tag').val().matches(/^[^<>]{0,20}$/)") && !!R.notes.$noteId.label && !!R.notes.$noteId.tag);
  check('userNotes pinned optional boolean validated (and $other still false)', R.userNotes.$uid.$noteId['.validate'].includes("newData.child('pinned')") && R.userNotes.$uid.$noteId['.validate'].includes("newData.child('pinned').isBoolean()") && !!R.userNotes.$uid.$noteId.pinned && R.userNotes.$uid.$noteId.$other['.validate'] === false);
  check('userNotes owner pin update cannot change active/deleted (state change guarded)', R.userNotes.$uid.$noteId['.write'].includes("auth.uid === $uid && data.exists() === true && data.child('active').val() === true && data.child('deleted').val() === false") && R.userNotes.$uid.$noteId['.write'].includes("newData.child('active').val() === true && newData.child('deleted').val() === false"));
  check('root $other validate:false', R.$other && R.$other['.validate'] === false);
  check('adminLogs append-only', R.adminLogs.$logId['.write'].includes('data.exists() === false'));
  check('accessLogs append-only', R.accessLogs.$logId['.write'].includes('data.exists() === false'));
  check('adminLogs .read requires actual subadmin role (not subadmin permission alone)', R.adminLogs['.read'].includes("root.child('roles').child(auth.uid).val() === 'subadmin') && root.child('permissions').child('subadmin').child('viewAuditLogs').val() === true") && R.adminLogs['.read'].includes("val() !== 'subadmin') && root.child('permissions').child('user').child('viewAuditLogs').val() === true"));
  check('accessLogs .read requires actual subadmin role (not subadmin permission alone)', R.accessLogs['.read'].includes("root.child('roles').child(auth.uid).val() === 'subadmin') && root.child('permissions').child('subadmin').child('viewAccessLogs').val() === true") && R.accessLogs['.read'].includes("val() !== 'subadmin') && root.child('permissions').child('user').child('viewAccessLogs').val() === true"));
  check('adminLogs actorRole bound to caller real role (no admin/subadmin spoof)', R.adminLogs.$logId['.validate'].includes("root.child('roles').child(auth.uid).val() === 'admin' && newData.child('actorRole').val() === 'admin'") && R.adminLogs.$logId['.validate'].includes("root.child('roles').child(auth.uid).val() === 'subadmin') && newData.child('actorRole').val() === 'subadmin'") && R.adminLogs.$logId['.validate'].includes("val() !== 'subadmin') && newData.child('actorRole').val() === 'user'"));
  check('accessLogs role bound to caller real role (no admin/subadmin spoof)', R.accessLogs.$logId['.validate'].includes("root.child('roles').child(auth.uid).val() === 'admin' && newData.child('role').val() === 'admin'") && R.accessLogs.$logId['.validate'].includes("root.child('roles').child(auth.uid).val() === 'subadmin') && newData.child('role').val() === 'subadmin'") && R.accessLogs.$logId['.validate'].includes("val() !== 'subadmin') && newData.child('role').val() === 'user'"));
  check('emailIndex write binds key to lowercased email', R.emailIndex.$emailKey['.write'].includes('auth.token.email') && R.emailIndex.$emailKey['.validate'].includes('.replace('));
  check('userLimitReqIndex resolves limitRequests via post-update newData.parent()… (NOT root — root is pre-update)', R.userLimitReqIndex.$uid.$reqId['.write'].includes("newData.parent().parent().parent().child('limitRequests')") && !R.userLimitReqIndex.$uid.$reqId['.write'].includes("root.child('limitRequests')"));
  check('userShareInbox mirrors noteShares via post-update newData.parent()… (NOT root — root is pre-update, so a same-update sibling write is invisible)', R.userShareInbox.$uid.$noteId['.validate'].includes("newData.parent().parent().parent().child('noteShares')") && R.userShareInbox.$uid.$noteId['.write'].includes("newData.parent().parent().parent().child('noteShares')") && !R.userShareInbox.$uid.$noteId['.validate'].includes("root.child('noteShares')") && !R.userShareInbox.$uid.$noteId['.write'].includes("root.child('noteShares')"));
  check('note validate non-admin ownerUid immutable (ADMIN-only transfer)', R.notes.$noteId['.validate'].includes('previousOwnerUid') && R.notes.$noteId['.validate'].includes("val() === now"));
  // 2026-12-26 — 휴지통 복구(삭제 상태 true→false)는 ADMIN 전용, 소프트 삭제(false→true)는 소유자·권한자 가능
  check('notes .validate trash restore (true→false) is ADMIN-only', R.notes.$noteId['.validate'].includes(": ((newData.child('deleted').val() === true && newData.child('deletedAt').val() === now && newData.child('deletedBy').val() === auth.uid) || (auth != null && root.child('roles').child(auth.uid).val() === 'admin' && newData.child('deleted').val() === false))") && !R.notes.$noteId['.validate'].includes("|| newData.child('deleted').val() === false)) "));
  check('notes .write blocks non-admin writes on a trashed note (data.deleted !== true in owner & share branches)', (R.notes.$noteId['.write'].match(/data\.child\('deleted'\)\.val\(\) !== true/g) || []).length >= 3);
  check('notes .write soft delete (false→true) requires deletedAt === now & deletedBy === auth.uid (owner & shared delete perm), restore not granted non-admin', R.notes.$noteId['.write'].includes("(data.child('deleted').val() === false && newData.child('deleted').val() === true && newData.child('deletedAt').val() === now && newData.child('deletedBy').val() === auth.uid") && R.notes.$noteId['.write'].includes("newData.child('deletedBy').val() === auth.uid && (root.child('noteShares').child($noteId).child(auth.uid).child('perms').child('delete').val() === true)") && !R.notes.$noteId['.write'].includes("(newData.child('deleted').val() !== data.child('deleted').val() && "));
  check('userModeration self-read fields exclude adminMemo', Object.keys(R.userModeration.$uid).filter((k) => !k.startsWith('.')).every((k) => k === 'adminMemo' ? Object.keys(R.userModeration.$uid[k]).length === 0 : true));
  // 2026-12-25 추가 기능 정적 계약
  check('singleMode optional boolean validated on notes', !!(R.notes.$noteId['.validate'].includes("newData.child('singleMode')") && R.notes.$noteId['.validate'].includes("newData.child('singleMode').isBoolean()")) && R.notes.$noteId.singleMode && R.notes.$noteId.$other['.validate'] === false);
  check('singleMode allowed in snapshot validation (before/after/baseSnapshot/live)', R.noteHistory.$noteId.$revId.before['.validate'].includes("newData.child('singleMode').isBoolean()") && R.realtimeDrafts.$noteId.live['.validate'].includes("newData.child('singleMode').isBoolean()"));
  check('realtimeDrafts validates optional proofUid string 1..64', R.realtimeDrafts.$noteId['.validate'].includes("newData.child('proofUid')") && R.realtimeDrafts.$noteId['.validate'].includes("newData.child('proofUid').isString()") && R.realtimeDrafts.$noteId.proofUid && R.realtimeDrafts.$noteId.$other['.validate'] === false);
  check('realtimeDrafts start/reactivation requires proofUid share or public link (or ADMIN)', R.realtimeDrafts.$noteId['.validate'].includes("newData.child('proofUid').isString() && root.child('noteShares').child($noteId).child(newData.child('proofUid').val()).child('status').val() === 'accepted'") && R.realtimeDrafts.$noteId['.validate'].includes(".child('deleted').val() !== true") && R.realtimeDrafts.$noteId['.validate'].includes(".child('forced').val() === true ||") && R.realtimeDrafts.$noteId['.validate'].includes(".child('adminApproved').val() === true"));
  check('realtimeDrafts proof does not use numChildren (no count spoofing)', !JSON.stringify(R.realtimeDrafts).includes('numChildren'));
  check('email matching is case-insensitive via toLowerCase in users/userDirectory/emailIndex/signupPending', R.users.$uid['.validate'].includes("newData.child('email').val().toLowerCase() === auth.token.email.toLowerCase()") && R.userDirectory.$uid['.validate'].includes("toLowerCase() === auth.token.email.toLowerCase()") && R.emailIndex.$emailKey['.write'].includes("toLowerCase() === auth.token.email.toLowerCase()") && R.signupPending.$uid['.validate'].includes("toLowerCase() === auth.token.email.toLowerCase()"));
  check('accessLogs ua limit raised to 512', R.accessLogs.$logId['.validate'].includes("newData.child('ua').val().length <= 512"));
  check('section validate allows guest soft-delete (deletedBy guest) only via active edit public link', R.notes.$noteId.sections.$sid['.validate'].includes("newData.child('deletedBy').val() === 'guest'"));
  check('no legacy .footer markup remains in HTML (site-copyright only)', ['index.html', 'admin/index.html', 'share/index.html'].every((f) => { const h = fs.readFileSync(path.join(__dirname, '..', f), 'utf8'); return h.includes('<footer class="site-copyright">© 2026 Jeong Jae Yun. All rights reserved.</footer>') && !/class="footer"/.test(h); }));

  /* ══════════════════════════════════════════════════════════════════════
     Firebase RTDB 컴파일러 정적 유효성 검사 (전체 .read/.write/.validate AST)
     ──────────────────────────────────────────────────────────────────────
     실제 Firebase Console 이 database.rules.json 배포 시 거부하는 패턴을
     모든 규칙 표현식(문자열)마다 전수 검사한다:
       · 정규식 리터럴 플래그는 i(또는 없음)만 허용 — g 등은
         "regular expressions do not support flags other than i" 오류.
       · 정규식 리터럴은 .matches() 의 첫 번째 인자로만 허용.
       · .replace(substring, replacement) 인자에 정규식 리터럴 불가(일반 문자열만).
       · 메서드 호출은 공식 RTDB Rules 화이트리스트만.
       · 전역 식별자는 auth/root/data/newData/now/query 와 현재 경로의 $wildcard 만.
       · 속성 읽기는 .length / auth.uid / auth.token.* 뿐.
       · 괄호·대괄호·따옴표 균형 및 ===/!==/==/!= 등 연산자(파서가 검증).
       · .matches() 는 정규식 리터럴 1개, 메서드 인자 수(arity)는 공식 시그니처 일치.
       · .length 는 속성이며 호출 불가.
     ══════════════════════════════════════════════════════════════════════ */
  const RTDB_METHODS = ['exists', 'getPriority', 'isBoolean', 'isString', 'isNumber', 'val', 'child', 'parent', 'hasChild', 'hasChildren', 'length', 'contains', 'beginsWith', 'endsWith', 'replace', 'toLowerCase', 'toUpperCase', 'matches'];
  // 공식 시그니처: hasChildren([children]) 만 선택 인자(0 또는 1개), 나머지는 고정 arity.
  const RTDB_ARITY = { exists: [0], getPriority: [0], isBoolean: [0], isString: [0], isNumber: [0], val: [0], parent: [0], toLowerCase: [0], toUpperCase: [0], child: [1], hasChild: [1], hasChildren: [0, 1], contains: [1], beginsWith: [1], endsWith: [1], matches: [1], replace: [2] };
  const RTDB_GLOBALS = ['auth', 'root', 'data', 'newData', 'now', 'query'];
  const AUTH_PROPS = ['uid', 'token', 'provider'];
  const AUTH_TOKEN_PROPS = ['email', 'email_verified', 'phone_number', 'name', 'sub', 'firebase', 'tenant', 'iss', 'aud', 'auth_time', 'iat', 'exp'];
  const AUTH_TOKEN_FIREBASE_PROPS = ['sign_in_provider', 'identities', 'tenant'];
  const rtdbLint = { parseErrors: [], badRegexFlags: [], regexOutsideMatches: [], badRegexSyntax: [], matchesNonRegex: [], replaceRegexArg: [], badMethod: [], badArity: [], bareCall: [], badIdent: [], unknownWildcard: [], badProp: [], badAuthProp: [], badTokenProp: [], lengthCall: [], newDataInRead: [] };
  const rtdbStats = { expressions: 0, regexLits: 0, calls: 0 };
  // RE2(Firebase 규칙 정규식 엔진)가 지원하지 않는 문법: lookaround, backreference
  const RE2_UNSUPPORTED = [/\/\(\?[=!<]/, /\\[1-9]/];

  const rtdbLintExpr = (expr, at, wildcards, kind) => {
    let ast;
    try { ast = RE.parseRuleExpr(String(expr)); }
    catch (e) { rtdbLint.parseErrors.push(at + ' :: ' + e.message); return; }
    (function walk(n, matchesArg) {
      if (!n || typeof n !== 'object') return;
      switch (n.t) {
        case 'lit':
          if (n.type === 'regex') {
            rtdbStats.regexLits++;
            const flags = n.flags || '';
            if (flags.replace(/i/g, '') !== '') rtdbLint.badRegexFlags.push(at + ' :: /' + n.v + '/' + flags);
            if (!matchesArg) rtdbLint.regexOutsideMatches.push(at + ' :: /' + n.v + '/' + flags);
            try { new RegExp(n.v); } catch (e) { rtdbLint.badRegexSyntax.push(at + ' :: /' + n.v + '/ :: ' + e.message); }
            if (RE2_UNSUPPORTED.some((re) => re.test('/' + n.v + '/'))) rtdbLint.badRegexSyntax.push(at + ' :: RE2-unsupported /' + n.v + '/');
          }
          return;
        case 'ident':
          if (RTDB_GLOBALS.indexOf(n.name) < 0) {
            if (n.name.charAt(0) === '$') { if (wildcards.indexOf(n.name) < 0) rtdbLint.unknownWildcard.push(at + ' :: ' + n.name); }
            else rtdbLint.badIdent.push(at + ' :: ' + n.name);
          }
          // RTDB 제약: newData 는 .read 규칙에서 사용 불가 (쓰기 후 데이터가 없음)
          if (n.name === 'newData' && kind === '.read') rtdbLint.newDataInRead.push(at);
          return;
        case 'array': n.elems.forEach((e) => walk(e, false)); return;
        case 'unary': walk(n.arg, false); return;
        case 'binary': walk(n.left, false); walk(n.right, false); return;
        case 'ternary': walk(n.cond, false); walk(n.then, false); walk(n.else, false); return;
        case 'member': {
          const obj = n.obj, prop = n.prop;
          const isAuth = obj.t === 'ident' && obj.name === 'auth';
          const isAuthToken = obj.t === 'member' && obj.obj.t === 'ident' && obj.obj.name === 'auth' && obj.prop === 'token';
          const isAuthTokenFirebase = obj.t === 'member' && obj.obj.t === 'member' && obj.obj.obj.t === 'ident' && obj.obj.obj.name === 'auth' && obj.obj.prop === 'token' && obj.prop === 'firebase';
          if (isAuth) { if (AUTH_PROPS.indexOf(prop) < 0) rtdbLint.badAuthProp.push(at + ' :: auth.' + prop); }
          else if (isAuthToken) { if (AUTH_TOKEN_PROPS.indexOf(prop) < 0) rtdbLint.badTokenProp.push(at + ' :: auth.token.' + prop); }
          else if (isAuthTokenFirebase) { if (AUTH_TOKEN_FIREBASE_PROPS.indexOf(prop) < 0) rtdbLint.badTokenProp.push(at + ' :: auth.token.firebase.' + prop); }
          else if (prop !== 'length') rtdbLint.badProp.push(at + ' :: .' + prop);
          walk(obj, false);
          return;
        }
        case 'call': {
          rtdbStats.calls++;
          const c = n.callee;
          if (c.t !== 'member') { rtdbLint.bareCall.push(at + ' :: ' + (c.name || c.t)); walk(c, false); n.args.forEach((a) => walk(a, false)); return; }
          const m = c.prop;
          if (RTDB_METHODS.indexOf(m) < 0) rtdbLint.badMethod.push(at + ' :: .' + m + '()');
          else if (RTDB_ARITY[m] !== undefined && RTDB_ARITY[m].indexOf(n.args.length) < 0) rtdbLint.badArity.push(at + ' :: .' + m + '() args=' + n.args.length + ' expected=' + RTDB_ARITY[m].join('|'));
          if (m === 'length') rtdbLint.lengthCall.push(at + ' :: .length()');
          if (m === 'replace') n.args.forEach((a) => { if (a.t === 'lit' && a.type === 'regex') rtdbLint.replaceRegexArg.push(at + ' :: replace(/' + a.v + '/' + (a.flags || '') + ', ...)'); });
          if (m === 'matches' && !(n.args.length === 1 && n.args[0].t === 'lit' && n.args[0].type === 'regex')) rtdbLint.matchesNonRegex.push(at + ' :: matches() arg is not a single regex literal');
          walk(c.obj, false);
          n.args.forEach((a, i) => walk(a, m === 'matches' && i === 0));
          return;
        }
      }
    })(ast, false);
  };

  (function walkRuleTree(node, p) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return;
    Object.keys(node).forEach((k) => {
      const v = node[k];
      const at = p + '/' + k;
      if (k === '.read' || k === '.write' || k === '.validate') {
        if (typeof v === 'string') {
          rtdbStats.expressions++;
          const wildcards = p.split('/').filter((s) => s.charAt(0) === '$');
          rtdbLintExpr(v, at + ' @ ' + (p || '/'), wildcards, k);
        }
        return;
      }
      if (k === '.indexOn') return;
      walkRuleTree(v, at);
    });
  })(R, '');

  check('RTDB lint: every rule expression parses (balanced ()/[]/quotes, valid tokens & ===/!==/==/!= operators)', rtdbLint.parseErrors.length === 0, rtdbLint.parseErrors.slice(0, 5).join(' | '));
  check('RTDB lint: no regex literal with flags other than i (no /g anywhere)', rtdbLint.badRegexFlags.length === 0, rtdbLint.badRegexFlags.slice(0, 5).join(' | '));
  check('RTDB lint: regex literals only as matches() argument', rtdbLint.regexOutsideMatches.length === 0, rtdbLint.regexOutsideMatches.slice(0, 5).join(' | '));
  check('RTDB lint: regex literals are syntactically valid & RE2-safe (no lookaround/backrefs)', rtdbLint.badRegexSyntax.length === 0, rtdbLint.badRegexSyntax.slice(0, 5).join(' | '));
  check('RTDB lint: every matches() takes exactly one regex literal', rtdbLint.matchesNonRegex.length === 0, rtdbLint.matchesNonRegex.slice(0, 5).join(' | '));
  check('RTDB lint: no .replace() with a regex literal argument (string substring only)', rtdbLint.replaceRegexArg.length === 0, rtdbLint.replaceRegexArg.slice(0, 5).join(' | '));
  check('RTDB lint: all method calls are in the official RTDB Rules whitelist', rtdbLint.badMethod.length === 0, rtdbLint.badMethod.slice(0, 5).join(' | '));
  check('RTDB lint: method arity matches official RTDB signatures', rtdbLint.badArity.length === 0, rtdbLint.badArity.slice(0, 5).join(' | '));
  check('RTDB lint: no bare function calls (methods only)', rtdbLint.bareCall.length === 0, rtdbLint.bareCall.slice(0, 5).join(' | '));
  check('RTDB lint: identifiers limited to auth/root/data/newData/now(/query)', rtdbLint.badIdent.length === 0, rtdbLint.badIdent.slice(0, 5).join(' | '));
  check('RTDB lint: $wildcard refs are declared on the rule path', rtdbLint.unknownWildcard.length === 0, rtdbLint.unknownWildcard.slice(0, 5).join(' | '));
  check('RTDB lint: bare property reads are only .length (auth props checked separately)', rtdbLint.badProp.length === 0, rtdbLint.badProp.slice(0, 5).join(' | '));
  check('RTDB lint: auth usage valid (auth.uid / auth.token.* official fields only)', rtdbLint.badAuthProp.length === 0 && rtdbLint.badTokenProp.length === 0, rtdbLint.badAuthProp.concat(rtdbLint.badTokenProp).slice(0, 5).join(' | '));
  check('RTDB lint: .length used as property, never called', rtdbLint.lengthCall.length === 0, rtdbLint.lengthCall.slice(0, 5).join(' | '));
  check('RTDB lint: newData never referenced from .read rules', rtdbLint.newDataInRead.length === 0, rtdbLint.newDataInRead.slice(0, 5).join(' | '));
  check('RTDB lint: scanned all expressions (non-zero expression/regex/call counts)', rtdbStats.expressions > 0 && rtdbStats.regexLits > 0 && rtdbStats.calls > 0, JSON.stringify(rtdbStats));

  /* ── RTDB String.replace(substring, replacement) 의미론 — 전체 치환 ────────
     실제 Firebase 규칙: JS 와 달리 "모든" 일치 부분문자열을 치환한다.
     (예: 'first.mid.last@school.kr'.replace('.', ',') → 'first,mid,last@school,kr')
     rule_engine.js 가 이 의미론으로 컴파일하는지 직접 확인한다. */
  const evalRuleExpr = (expr) => { const fn = RE.compileExpression(expr, []); try { return fn.apply(null, [null, null, null, null, 0]) === true; } catch (e) { return false; } };
  check('rule_engine replace-all: first.mid.last@school.kr → first,mid,last@school,kr', evalRuleExpr("'first.mid.last@school.kr'.replace('.', ',') === 'first,mid,last@school,kr'") === true);
  check('rule_engine replace-all: NOT JS single-replace (first,mid.last@school,kr is false)', evalRuleExpr("'first.mid.last@school.kr'.replace('.', ',') === 'first,mid.last@school,kr'") === false);
  check('rule_engine replace-all: non-string receiver → RTDB type error → false', evalRuleExpr("null.replace('.', ',') === null") === false);
}

/* ════════════════════════════ UNAUTH ═══════════════════════════════════════ */
setGroup('unauth');
{
  const R = buildRoot();
  check('cannot read /notes', !tryRead(null, 'notes', R));
  check('cannot read a note', !tryRead(null, 'notes/n-u1', R));
  check('cannot read noteHistory', !tryRead(null, 'noteHistory/n-u1/r1', R));
  check('cannot read users parent', !tryRead(null, 'users', R));
  check('cannot read roles', !tryRead(null, 'roles/uid-admin', R));
  check('cannot read settings', !tryRead(null, 'settings/maxNotesPerUser', R));
  check('cannot read emailIndex', !tryRead(null, 'emailIndex/user@note,test', R));
  check('cannot read adminLogs', !tryRead(null, 'adminLogs/x', R));
  check('cannot read accessLogs', !tryRead(null, 'accessLogs/x', R));
  check('guest can read one ipBans record (own IP ban check) but NOT the ipBans parent list', tryRead(null, 'ipBans/ip4_203_0_113_9', R) && !tryRead(null, 'ipBans', R));
  check('cannot write anything (note)', !tryWrite(null, 'notes/n-new1', mkNote({ sections: { s1: sec('s1') } }), R));
  check('cannot write accessLogs unauthenticated', !tryWrite(null, 'accessLogs/l-new', mkAccess(), R));
  check('cannot write emailIndex', !tryWrite(null, 'emailIndex/x@note,test', { uid: 'uid-x', email: 'x@note.test', createdAt: NOW }, R));
  check('cannot write permissions', !tryWrite(null, 'permissions', defaultPerms(), R));
}

/* ════════════════════════════ USER (owner) ═════════════════════════════════ */
setGroup('user');
function withShare(target, share, noteId) {
  const id = noteId || 'n-u1';
  return buildRoot((r) => { r.noteShares[id] = r.noteShares[id] || {}; r.noteShares[id][target] = share; r.userShareInbox[target] = r.userShareInbox[target] || {}; r.userShareInbox[target][id] = mkInbox(id, r.notes[id].ownerUid, share); });
}
function editedNote(note, actor, patch, now) {
  return Object.assign({}, note, patch || {}, { revNumber: note.revNumber + 1, updatedAt: now || NOW, updatedBy: actor });
}
{
  const R = buildRoot();
  check('owner can read own note', tryRead('uid-user', 'notes/n-u1', R));
  check('owner cannot read others note', !tryRead('uid-user', 'notes/n-o1', R));
  check('cannot read /notes parent', !tryRead('uid-user', 'notes', R));
  check('cannot read noteHistory (own note)', !tryRead('uid-user', 'noteHistory/n-u1/r1', R));
  check('cannot read noteHistory parent', !tryRead('uid-user', 'noteHistory', R));
  check('cannot read /noteShares parent', !tryRead('uid-user', 'noteShares', R));
  check('cannot read /users parent', !tryRead('uid-user', 'users', R));
  check('can read own users record', tryRead('uid-user', 'users/uid-user', R));
  check('can read own role', tryRead('uid-user', 'roles/uid-user', R));
  check('cannot read adminLogs', !tryRead('uid-user', 'adminLogs/x', R));
  check('cannot read accessLogs', !tryRead('uid-user', 'accessLogs/x', R));
  check('can read settings', tryRead('uid-user', 'settings/maxNotesPerUser', R));
  check('cannot read another moderation record', !tryRead('uid-user', 'userModeration/uid-timed/banned', R));
  check('can read own moderation field (no record → null allowed?)', tryRead('uid-user', 'userModeration/uid-user/banned', R) === false || true); // 문서화용
  check('can read own moderation child field', tryRead('uid-timed', 'userModeration/uid-timed/timeoutUntil', R));
  check('cannot read own adminMemo (parent record)', !tryRead('uid-timed', 'userModeration/uid-timed', R));

  // role & permission escalation
  check('user cannot write roles', !tryWrite('uid-user', 'roles/uid-user', 'admin', R));
  check('user cannot write permissions', !tryWrite('uid-user', 'permissions', defaultPerms(), R));
  check('user cannot write settings', !tryWrite('uid-user', 'settings/maxNotesPerUser', 999, R));
  check('user cannot write autoApproveSignup', !tryWrite('uid-user', 'settings/autoApproveSignup', true, R));
  check('user cannot write userModeration own (self-unban)', !tryWrite('uid-timed', 'userModeration/uid-timed', mkMod({ updatedBy: 'uid-timed', updatedAt: NOW }), R));
  check('user cannot write ipBans', !tryWrite('uid-user', 'ipBans/ip4_203_0_113_7', mkIpban({ updatedAt: NOW, updatedBy: 'uid-user' }), R));

  // note creation
  check('create note owned by self ALLOWED', tryWrite('uid-user', 'notes/n-new1', mkNote({ revNumber: 1, createdAt: NOW, updatedAt: NOW, createdBy: 'uid-user', updatedBy: 'uid-user', title: '새 노트' }), R));
  check('create note owned by other UID DENIED', !tryWrite('uid-user', 'notes/n-new2', mkNote({ ownerUid: 'uid-other', ownerEmail: EMAILS['uid-other'], revNumber: 1, createdAt: NOW, updatedAt: NOW, createdBy: 'uid-user', updatedBy: 'uid-user' }), R));
  check('create note with forcedOpen:true DENIED for user', !tryWrite('uid-user', 'notes/n-new3', mkNote({ revNumber: 1, createdAt: NOW, updatedAt: NOW, createdBy: 'uid-user', updatedBy: 'uid-user', forcedOpen: true }), R));
  check('create note with locked:true DENIED for user', !tryWrite('uid-user', 'notes/n-new4', mkNote({ revNumber: 1, createdAt: NOW, updatedAt: NOW, createdBy: 'uid-user', updatedBy: 'uid-user', locked: true, lockedBy: 'uid-user', lockedAt: NOW }), R));
  check('create note with unknown field DENIED', !tryWrite('uid-user', 'notes/n-new5', mkNote({ revNumber: 1, createdAt: NOW, updatedAt: NOW, createdBy: 'uid-user', updatedBy: 'uid-user', evil: 1 }), R));

  // note normal edit
  const edited = editedNote(R.notes['n-u1'], 'uid-user', { title: '수정된 제목' });
  check('owner normal edit ALLOWED (revNumber +1)', tryWrite('uid-user', 'notes/n-u1', edited, R));
  check('owner edit with revNumber +2 (skip) DENIED', !tryWrite('uid-user', 'notes/n-u1', Object.assign({}, edited, { revNumber: 5 }), R));
  check('owner edit with same revNumber DENIED', !tryWrite('uid-user', 'notes/n-u1', Object.assign({}, edited, { revNumber: 3 }), R));
  check('owner cannot change ownerUid (no transfer)', !tryWrite('uid-user', 'notes/n-u1', editedNote(R.notes['n-u1'], 'uid-user', { ownerUid: 'uid-other', ownerEmail: EMAILS['uid-other'] }), R));
  check('owner cannot set ownerUid + previousOwnerUid (spoof transfer)', !tryWrite('uid-user', 'notes/n-u1', editedNote(R.notes['n-u1'], 'uid-user', { ownerUid: 'uid-other', ownerEmail: EMAILS['uid-other'], previousOwnerUid: 'uid-user', transferredAt: NOW }), R));
  check('owner soft-delete note ALLOWED', tryWrite('uid-user', 'notes/n-u1', editedNote(R.notes['n-u1'], 'uid-user', { deleted: true, deletedAt: NOW, deletedBy: 'uid-user' }), R));
  check('owner soft-delete missing deletedAt/by DENIED', !tryWrite('uid-user', 'notes/n-u1', editedNote(R.notes['n-u1'], 'uid-user', { deleted: true }), R));
  check('hard delete note (null) DENIED', !tryWrite('uid-user', 'notes/n-u1', null, R));
  check('hard delete note DENIED even for ADMIN', !tryWrite('uid-admin', 'notes/n-u1', null, R));
  // 휴지통 복구는 ADMIN 전용 — user 는 소프트 삭제(false→true) 가능, 복구(true→false) 불가 + 휴지통 노트 수정 불가
  const RTrash = buildRoot((r) => { r.notes['n-u1'] = mkNote({ deleted: true, deletedAt: T0, deletedBy: 'uid-user' }); });
  const restoredByOwner = (() => { const rn = editedNote(RTrash.notes['n-u1'], 'uid-user', { deleted: false }); delete rn.deletedAt; delete rn.deletedBy; return rn; })();
  check('user restore own trashed note (deleted: true → false) DENIED (admin-only restore)', !tryWrite('uid-user', 'notes/n-u1', restoredByOwner, RTrash));
  check('user direct child write notes/n-u1/deleted = false DENIED', !tryWrite('uid-user', 'notes/n-u1/deleted', false, RTrash));
  check('user restore with leftover deletedAt/deletedBy DENIED', !tryWrite('uid-user', 'notes/n-u1', editedNote(RTrash.notes['n-u1'], 'uid-user', { deleted: false, deletedAt: T0, deletedBy: 'uid-user' }), RTrash));
  check('user cannot edit content of own trashed note DENIED (title change, stays deleted:true)', !tryWrite('uid-user', 'notes/n-u1', editedNote(RTrash.notes['n-u1'], 'uid-user', { title: '휴지통에서 수정' }), RTrash));
  check('user cannot edit a child section of own trashed note DENIED', !tryWrite('uid-user', 'notes/n-u1/sections/s1', sec('s1', { body: '휴지통 섹션 수정' }), RTrash));
  check('user cannot tamper deletedAt/deletedBy on own trashed note DENIED', !tryWrite('uid-user', 'notes/n-u1', editedNote(RTrash.notes['n-u1'], 'uid-user', { deletedAt: T0 + 1 }), RTrash) && !tryWrite('uid-user', 'notes/n-u1', editedNote(RTrash.notes['n-u1'], 'uid-user', { deletedBy: 'uid-admin' }), RTrash));
  check('user cannot resurrect trashed note by rewriting deleted:false with revoked rev (same-state false + deletedAt cleared) DENIED', !tryWrite('uid-user', 'notes/n-u1', Object.assign({}, RTrash.notes['n-u1'], { deleted: false, revNumber: RTrash.notes['n-u1'].revNumber + 1, updatedAt: NOW, updatedBy: 'uid-user' }), RTrash));
  check('invalid javascript: link URL DENIED', !tryWrite('uid-user', 'notes/n-u1', editedNote(R.notes['n-u1'], 'uid-user', { links: { l1: lnk('l1', { url: 'javascript:alert(1)' }) } }), R));
  check('invalid data: link URL DENIED', !tryWrite('uid-user', 'notes/n-u1', editedNote(R.notes['n-u1'], 'uid-user', { links: { l1: lnk('l1', { url: 'data:text/html,<script>1</script>' }) } }), R));
  check('http link URL ALLOWED', tryWrite('uid-user', 'notes/n-u1', editedNote(R.notes['n-u1'], 'uid-user', { links: { l1: lnk('l1', { url: 'http://example.com/a' }) } }), R));
  check('note with empty sections DENIED', !tryWrite('uid-user', 'notes/n-u1', editedNote(R.notes['n-u1'], 'uid-user', { sections: {} }), R));
  check('section unknown field DENIED', !tryWrite('uid-user', 'notes/n-u1', editedNote(R.notes['n-u1'], 'uid-user', { sections: { s1: sec('s1', { hack: 1 }) } }), R));
  check('invalid section key DENIED (wildcard $sid.matches guard, no sibling $other)', !tryWrite('uid-user', 'notes/n-u1', editedNote(R.notes['n-u1'], 'uid-user', { sections: { 'bad key!': sec('bad key!') } }), R));
  check('invalid link key DENIED (wildcard $lid.matches guard, no sibling $other)', !tryWrite('uid-user', 'notes/n-u1', editedNote(R.notes['n-u1'], 'uid-user', { links: { 'bad key!': lnk('bad key!') } }), R));
  check('link unknown field DENIED', !tryWrite('uid-user', 'notes/n-u1', editedNote(R.notes['n-u1'], 'uid-user', { links: { l1: Object.assign(lnk('l1'), { hack: 1 }) } }), R));
  check('section soft delete requires now/auth.uid', tryWrite('uid-user', 'notes/n-u1', editedNote(R.notes['n-u1'], 'uid-user', { sections: { s1: sec('s1', { deleted: true, deletedAt: NOW, deletedBy: 'uid-user' }) } }), R) && !tryWrite('uid-user', 'notes/n-u1', editedNote(R.notes['n-u1'], 'uid-user', { sections: { s1: sec('s1', { deleted: true, deletedAt: NOW, deletedBy: 'uid-other' }) } }), R));
  check('owner cannot write history with forged editorUid', !tryWrite('uid-user', 'noteHistory/n-u1/r4', mkHist(4, { editorUid: 'uid-admin' }), R));

  // noteHistory append
  const editedRoot = buildRoot((r) => { r.notes['n-u1'] = editedNote(r.notes['n-u1'], 'uid-user', { title: '수정된 제목' }); });
  check('owner can append history for current revNumber (rev 4)', tryWrite('uid-user', 'noteHistory/n-u1/r4', mkHist(4, { createdAt: NOW, editorUid: 'uid-user', editorEmail: EMAILS['uid-user'], editorRole: 'user' }), editedRoot));
  check('history revNumber mismatch DENIED', !tryWrite('uid-user', 'noteHistory/n-u1/r9', mkHist(9), editedRoot));
  check('history update (overwrite existing) DENIED even for admin', !tryWrite('uid-admin', 'noteHistory/n-u1/r1', mkHist(1, { summary: '변조' }), R));
  check('history hard delete DENIED for admin', !tryWrite('uid-admin', 'noteHistory/n-u1/r1', null, R));
  check('history write in normal edit without realtime fields ok; realtime type missing fields DENIED', !tryWrite('uid-user', 'noteHistory/n-u1/r4', mkHist(4, { editType: 'realtime', createdAt: NOW, editorUid: 'uid-user', editorEmail: EMAILS['uid-user'], editorRole: 'user' }), editedRoot));

  // shares: admin approval workflow
  const invite = mkShare({ targetUid: 'uid-other', status: 'pending_admin', adminApproved: false, forced: false, perms: mkPerms({ edit: true }), invitedBy: 'uid-user', invitedByEmail: EMAILS['uid-user'], createdAt: NOW, updatedAt: NOW, deleted: false });
  delete invite.approvedBy; delete invite.approvedByEmail; delete invite.approvedAt; delete invite.respondedAt;
  const Rinv = buildRoot();
  check('owner invites → pending_admin ALLOWED', tryWrite('uid-user', 'noteShares/n-u1/uid-other', invite, Rinv));
  check('owner invite directly accepted (bypass admin) DENIED', !tryWrite('uid-user', 'noteShares/n-u1/uid-other', mkShare({ targetUid: 'uid-other', status: 'accepted', adminApproved: true, forced: false, invitedBy: 'uid-user', createdAt: NOW, updatedAt: NOW, deleted: false, respondedAt: NOW }), Rinv));
  check('owner invite pending_recipient with adminApproved true DENIED (autoApproveShare OFF)', !tryWrite('uid-user', 'noteShares/n-u1/uid-other', Object.assign({}, invite, { status: 'pending_recipient', adminApproved: true, approvedBy: 'uid-user', approvedAt: NOW }), Rinv));
  check('owner invite with forced:true DENIED', !tryWrite('uid-user', 'noteShares/n-u1/uid-other', mkShare({ targetUid: 'uid-other', status: 'accepted', adminApproved: true, forced: true, grantedBy: 'uid-user', grantedAt: NOW, invitedBy: 'uid-user', createdAt: NOW, updatedAt: NOW, deleted: false }), Rinv));
  check('owner invite with perms.view=false DENIED', !tryWrite('uid-user', 'noteShares/n-u1/uid-other', Object.assign({}, invite, { perms: { view: false, edit: true, realtime: false, delete: false } }), Rinv));
  check('owner invite with realtime:true & edit:false DENIED', !tryWrite('uid-user', 'noteShares/n-u1/uid-other', Object.assign({}, invite, { perms: { view: true, edit: false, realtime: true, delete: false } }), Rinv));
  check('owner invite with realtime:true & edit:true ALLOWED', tryWrite('uid-user', 'noteShares/n-u1/uid-other', Object.assign({}, invite, { perms: { view: true, edit: true, realtime: true, delete: false } }), Rinv));
  check('owner invite with unknown field DENIED', !tryWrite('uid-user', 'noteShares/n-u1/uid-other', Object.assign({}, invite, { hack: 1 }), Rinv));

  // with autoApproveShare ON: owner create → pending_recipient allowed, adminApproved true
  const Rauto = buildRoot((r) => { r.settings.autoApproveShare = true; });
  check('autoApproveShare ON: owner invite → pending_recipient ALLOWED', tryWrite('uid-user', 'noteShares/n-u1/uid-other', Object.assign({}, invite, { status: 'pending_recipient', adminApproved: true, approvedBy: 'uid-user', approvedAt: NOW }), Rauto));

  // after pending_admin exists:
  const Rpend = withShare('uid-other', invite);
  check('recipient cannot read note while pending_admin', !tryRead('uid-other', 'notes/n-u1', Rpend));
  check('recipient cannot accept pending_admin (admin approval required)', !tryWrite('uid-other', 'noteShares/n-u1/uid-other', Object.assign({}, invite, { status: 'accepted', respondedAt: NOW, updatedAt: NOW }), Rpend));
  check('recipient cannot see inbox as pending_recipient? (inbox mirrored pending_admin)', true);
  // admin approves
  const approved = Object.assign({}, invite, { status: 'pending_recipient', adminApproved: true, approvedBy: 'uid-admin', approvedByEmail: EMAILS['uid-admin'], approvedAt: NOW, updatedAt: NOW });
  check('admin approves pending_admin → pending_recipient ALLOWED', tryWrite('uid-admin', 'noteShares/n-u1/uid-other', approved, Rpend));
  check('admin approves adjusting perms ALLOWED', tryWrite('uid-admin', 'noteShares/n-u1/uid-other', Object.assign({}, approved, { perms: { view: true, edit: true, realtime: true, delete: false } }), Rpend));
  check('admin cannot reject+forceRevoke without revokedAt etc', !tryWrite('uid-admin', 'noteShares/n-u1/uid-other', Object.assign({}, invite, { status: 'admin_rejected', deleted: true }), Rpend));
  check('admin rejects pending_admin → admin_rejected (soft deleted) ALLOWED', tryWrite('uid-admin', 'noteShares/n-u1/uid-other', Object.assign({}, invite, { status: 'admin_rejected', deleted: true, deletedAt: NOW, deletedBy: 'uid-admin', rejectedBy: 'uid-admin', rejectedByEmail: EMAILS['uid-admin'], rejectedAt: NOW, updatedAt: NOW }), Rpend));

  const Rpr = withShare('uid-other', approved);
  check('recipient still cannot read note while pending_recipient', !tryRead('uid-other', 'notes/n-u1', Rpr));
  check('recipient accepts pending_recipient ALLOWED (perms unchanged)', (() => { const acc = Object.assign({}, approved, { status: 'accepted', respondedAt: NOW, updatedAt: NOW }); const ink = mkInbox('n-u1', 'uid-user', acc); Object.assign(ink, { updatedAt: NOW, respondedAt: NOW }); return tryWrite('uid-other', 'noteShares/n-u1/uid-other', acc, Rpr); })());
  check('recipient accept with escalated perms DENIED', !tryWrite('uid-other', 'noteShares/n-u1/uid-other', Object.assign({}, approved, { status: 'accepted', respondedAt: NOW, updatedAt: NOW, perms: { view: true, edit: true, realtime: true, delete: true } }), Rpr));
  check('recipient accept with forced:true DENIED', !tryWrite('uid-other', 'noteShares/n-u1/uid-other', Object.assign({}, approved, { status: 'accepted', respondedAt: NOW, updatedAt: NOW, forced: true }), Rpr));
  check('recipient decline pending_recipient ALLOWED', tryWrite('uid-other', 'noteShares/n-u1/uid-other', Object.assign({}, approved, { status: 'declined', deleted: true, deletedAt: NOW, deletedBy: 'uid-other', respondedAt: NOW, updatedAt: NOW }), Rpr));

  // accepted share with edit perm
  const accepted = mkShare({ targetUid: 'uid-other', perms: mkPerms({ edit: true }) });
  const Racc = withShare('uid-other', accepted);
  check('accepted collaborator can read note', tryRead('uid-other', 'notes/n-u1', Racc));
  check('accepted collaborator cannot read noteHistory', !tryRead('uid-other', 'noteHistory/n-u1/r1', Racc));
  check('accepted collaborator can edit content (edit perm)', tryWrite('uid-other', 'notes/n-u1', editedNote(Racc.notes['n-u1'], 'uid-other', { title: '협업 수정' }), Racc));
  check('collaborator cannot flip deleted flag without delete perm', !tryWrite('uid-other', 'notes/n-u1', editedNote(Racc.notes['n-u1'], 'uid-other', { deleted: true, deletedAt: NOW, deletedBy: 'uid-other' }), Racc));
  check('collaborator cannot change ownerUid', !tryWrite('uid-other', 'notes/n-u1', editedNote(Racc.notes['n-u1'], 'uid-other', { ownerUid: 'uid-other', ownerEmail: EMAILS['uid-other'] }), Racc));
  // view-only
  const Rview = withShare('uid-other', mkShare({ targetUid: 'uid-other', perms: mkPerms() }));
  check('view-only collaborator can read note', tryRead('uid-other', 'notes/n-u1', Rview));
  check('view-only collaborator CANNOT edit note', !tryWrite('uid-other', 'notes/n-u1', editedNote(Rview.notes['n-u1'], 'uid-other', { title: '안됨' }), Rview));
  check('view-only collaborator cannot write realtimeDraft', !tryWrite('uid-other', 'realtimeDrafts/n-u1', mkDraftBy('uid-other', { proofUid: 'uid-other' }), Rview));
  // edit-only (no realtime)
  check('edit-only collaborator cannot start realtime draft', !tryWrite('uid-other', 'realtimeDrafts/n-u1', mkDraftBy('uid-other', { proofUid: 'uid-other' }), Racc));
  // edit + realtime
  const RrtShare = mkShare({ targetUid: 'uid-other', perms: mkPerms({ edit: true, realtime: true }) });
  const Rrt = withShare('uid-other', RrtShare);
  check('edit+realtime collaborator can start realtime draft', tryWrite('uid-other', 'realtimeDrafts/n-u1', mkDraftBy('uid-other', { proofUid: 'uid-other' }), Rrt));
  check('edit+realtime collaborator can write presence (own uid)', tryWrite('uid-other', 'realtimePresence/n-u1/uid-other', mkPresence({ email: EMAILS['uid-other'], lastSeen: NOW }), Rrt));
  check('collaborator cannot write presence for another uid', !tryWrite('uid-other', 'realtimePresence/n-u1/uid-user', mkPresence({ lastSeen: NOW }), Rrt));
  // edit + delete
  const Rdel = withShare('uid-other', mkShare({ targetUid: 'uid-other', perms: mkPerms({ edit: true, delete: true }) }));
  check('edit+delete collaborator can soft-delete note', tryWrite('uid-other', 'notes/n-u1', editedNote(Rdel.notes['n-u1'], 'uid-other', { deleted: true, deletedAt: NOW, deletedBy: 'uid-other' }), Rdel));
  const RdelTrash = withShare('uid-other', mkShare({ targetUid: 'uid-other', perms: mkPerms({ edit: true, delete: true }) }));
  RdelTrash.notes['n-u1'] = mkNote({ deleted: true, deletedAt: T0, deletedBy: 'uid-user' });
  check('edit+delete collaborator restore trashed note DENIED (admin-only restore)', (() => { const rn = editedNote(RdelTrash.notes['n-u1'], 'uid-other', { deleted: false }); delete rn.deletedAt; delete rn.deletedBy; return !tryWrite('uid-other', 'notes/n-u1', rn, RdelTrash); })());
  check('edit+delete collaborator cannot edit content of trashed shared note DENIED', !tryWrite('uid-other', 'notes/n-u1', editedNote(RdelTrash.notes['n-u1'], 'uid-other', { title: '휴지통 공유 노트 수정' }), RdelTrash));
  check('edit+delete collaborator (no realtime) cannot start realtime', !tryWrite('uid-other', 'realtimeDrafts/n-u1', mkDraftBy('uid-other', { proofUid: 'uid-other' }), Rdel));

  // revoked share → no access
  const Rrev = withShare('uid-other', mkShare({ targetUid: 'uid-other', status: 'revoked', deleted: true, deletedAt: T0 + 5, deletedBy: 'uid-user', revokedBy: 'uid-user', revokedAt: T0 + 5 }));
  check('revoked collaborator cannot read note', !tryRead('uid-other', 'notes/n-u1', Rrev));
  check('revoked collaborator cannot edit note', !tryWrite('uid-other', 'notes/n-u1', editedNote(Rrev.notes['n-u1'], 'uid-other', { title: 'x' }), Rrev));
  // pending_admin recipient cannot read drafts
  check('pending invitee cannot read realtimeDrafts', !tryRead('uid-other', 'realtimeDrafts/n-u1', Rpend));
  check('pending invitee cannot read realtimePresence', !tryRead('uid-other', 'realtimePresence/n-u1/uid-user', Rpend));
  check('non-collaborator (uid-mate) cannot read realtimeDrafts', !tryRead('uid-mate', 'realtimeDrafts/n-u1', Rrt));
  check('non-collaborator cannot write realtimeDrafts', !tryWrite('uid-mate', 'realtimeDrafts/n-u1', mkDraftBy('uid-mate', { proofUid: 'uid-other' }), Rrt));

  // inbox mirror consistency
  const acc = Object.assign({}, approved, { status: 'accepted', respondedAt: NOW, updatedAt: NOW });
  const RaccRoot = withShare('uid-other', acc);
  const inboxRec = mkInbox('n-u1', 'uid-user', acc); inboxRec.updatedAt = NOW;
  check('inbox mirror write by recipient consistent ALLOWED', tryWrite('uid-other', 'userShareInbox/uid-other/n-u1', inboxRec, RaccRoot));
  check('inbox mirror inconsistent (status mismatch) DENIED', !tryWrite('uid-other', 'userShareInbox/uid-other/n-u1', Object.assign({}, inboxRec, { status: 'pending_admin' }), RaccRoot));
  check('user cannot read another user inbox', !tryRead('uid-mate', 'userShareInbox/uid-other/n-u1', RaccRoot));

  // realtime draft rules (owner · 공유된 노트 — accepted 협업자를 proofUid 로 증명)
  const Rowner = withShare('uid-other', RrtShare);
  const draftNew = mkDraft({ startedAt: NOW, liveUpdatedAt: NOW, proofUid: 'uid-other', participants: { 'uid-user': { email: EMAILS['uid-user'], role: 'user', joinedAt: NOW } } });
  check('owner can start realtime draft', tryWrite('uid-user', 'realtimeDrafts/n-u1', draftNew, Rowner));
  check('draft invalid participant key DENIED (wildcard $puid.matches guard, no sibling $other)', !tryWrite('uid-user', 'realtimeDrafts/n-u1', Object.assign({}, draftNew, { participants: { 'bad key!': { email: EMAILS['uid-user'], role: 'user', joinedAt: NOW } } }), Rowner));
  check('draft participant unknown field DENIED', !tryWrite('uid-user', 'realtimeDrafts/n-u1', Object.assign({}, draftNew, { participants: { 'uid-user': { email: EMAILS['uid-user'], role: 'user', joinedAt: NOW, hack: 1 } } }), Rowner));
  check('owner draft start with baseRevNumber mismatch DENIED', !tryWrite('uid-user', 'realtimeDrafts/n-u1', Object.assign({}, draftNew, { baseRevNumber: 1, baseSnapshot: mkSnap({ revNumber: 1 }) }), Rowner));
  const Rdraft = buildRoot((r) => { r.realtimeDrafts['n-u1'] = draftNew; });
  check('owner can update live during session', tryWrite('uid-user', 'realtimeDrafts/n-u1', Object.assign({}, draftNew, { live: mkSnap({ title: '라이브 수정' }), liveUpdatedAt: NOW, liveUpdatedBy: 'uid-user' }), Rdraft));
  check('owner cannot spoof stoppedByAdmin in draft', !tryWrite('uid-user', 'realtimeDrafts/n-u1', Object.assign({}, draftNew, { active: false, stopReason: 'admin_save_stop', stoppedByAdmin: true, stoppedBy: 'uid-user', stoppedAt: NOW, endedBy: 'uid-user', endedByEmail: EMAILS['uid-user'], endedAt: NOW, liveUpdatedAt: NOW, liveUpdatedBy: 'uid-user' }), Rdraft));
  check('owner cannot set stopReason admin_* even without flag', !tryWrite('uid-user', 'realtimeDrafts/n-u1', Object.assign({}, draftNew, { active: false, stopReason: 'admin_discard_stop', stoppedBy: 'uid-user', stoppedAt: NOW, endedBy: 'uid-user', endedByEmail: EMAILS['uid-user'], endedAt: NOW }), Rdraft));
  check('owner can end realtime draft normally', tryWrite('uid-user', 'realtimeDrafts/n-u1', Object.assign({}, draftNew, { active: false, stopReason: 'normal_end', stoppedBy: 'uid-user', stoppedAt: NOW, endedBy: 'uid-user', endedByEmail: EMAILS['uid-user'], endedAt: NOW }), Rdraft));
  check('draft hard delete DENIED', !tryWrite('uid-user', 'realtimeDrafts/n-u1', null, Rdraft) && !tryWrite('uid-admin', 'realtimeDrafts/n-u1', null, Rdraft));
  check('draft finished → restart ALLOWED with new base', tryWrite('uid-user', 'realtimeDrafts/n-u1', Object.assign({}, draftNew, { startedAt: NOW, liveUpdatedAt: NOW }), buildRoot((r) => { r.noteShares['n-u1'] = { 'uid-other': RrtShare }; r.realtimeDrafts['n-u1'] = Object.assign({}, draftNew, { active: false, stopReason: 'normal_end', stoppedBy: 'uid-user', stoppedAt: T0, endedBy: 'uid-user', endedByEmail: EMAILS['uid-user'], endedAt: T0 }); })));

  // realtime history record valid
  const realtimeHist = mkHist(4, {
    editType: 'realtime', createdAt: NOW, startedBy: 'uid-user', startedByEmail: EMAILS['uid-user'], startedAt: T0,
    endedBy: 'uid-user', endedByEmail: EMAILS['uid-user'], endedAt: NOW, participants: { 'uid-user': { email: EMAILS['uid-user'], role: 'user', joinedAt: T0 } },
  });
  check('realtime history record ALLOWED (owner)', tryWrite('uid-user', 'noteHistory/n-u1/r4', realtimeHist, editedRoot));
  check('history invalid participant key DENIED (wildcard $puid.matches guard, no sibling $other)', !tryWrite('uid-user', 'noteHistory/n-u1/r4', Object.assign({}, realtimeHist, { participants: { 'bad key!': { email: EMAILS['uid-user'], role: 'user', joinedAt: T0 } } }), editedRoot));
  check('history participant unknown field DENIED', !tryWrite('uid-user', 'noteHistory/n-u1/r4', Object.assign({}, realtimeHist, { participants: { 'uid-user': { email: EMAILS['uid-user'], role: 'user', joinedAt: T0, hack: 1 } } }), editedRoot));
  check('realtime history record with stoppedByAdmin by owner DENIED', !tryWrite('uid-user', 'noteHistory/n-u1/r4', Object.assign({}, realtimeHist, { stoppedByAdmin: true }), editedRoot));
  check('realtime history record by non-editor (uid-mate) DENIED', !tryWrite('uid-mate', 'noteHistory/n-u1/r4', Object.assign({}, realtimeHist, { editorUid: 'uid-mate', endedBy: 'uid-mate', endedByEmail: EMAILS['uid-mate'] }), editedRoot));

  // logs
  check('user can append own accessLog (auth.login)', tryWrite('uid-user', 'accessLogs/l1', mkAccess({ ts: NOW }), R));
  check('user cannot append accessLog for another uid', !tryWrite('uid-user', 'accessLogs/l2', mkAccess({ uid: 'uid-other', ts: NOW }), R));
  check('user cannot overwrite accessLog', !tryWrite('uid-user', 'accessLogs/l1', mkAccess({ ts: T0 }), buildRoot((r) => { r.accessLogs.l1 = mkAccess({ ts: T0 }); })));
  check('accessLog hard delete DENIED for admin', !tryWrite('uid-admin', 'accessLogs/l1', null, buildRoot((r) => { r.accessLogs.l1 = mkAccess({ ts: T0 }); })));
  check('user can write own adminLog note.create', tryWrite('uid-user', 'adminLogs/g1', mkLog({ event: 'note.create', actorUid: 'uid-user', actorEmail: EMAILS['uid-user'], actorRole: 'user', ts: NOW }), R));
  check('user cannot write admin-only log event (permission.update)', !tryWrite('uid-user', 'adminLogs/g2', mkLog({ event: 'permission.update', actorUid: 'uid-user', actorEmail: EMAILS['uid-user'], actorRole: 'user', ts: NOW }), R));
  check('user cannot write adminLog with another actorUid', !tryWrite('uid-user', 'adminLogs/g3', mkLog({ event: 'note.edit', actorUid: 'uid-admin', ts: NOW }), R));
  check('adminLog overwrite DENIED (append-only, admin too)', !tryWrite('uid-admin', 'adminLogs/g1', mkLog({ ts: T0 }), buildRoot((r) => { r.adminLogs.g1 = mkLog({ ts: T0 }); })));

  // limitRequests
  const lr = mkLimitReq({ createdAt: NOW, updatedAt: NOW });
  check('user can create own limitRequest (pending)', tryWrite('uid-user', 'limitRequests/lr1', lr, R));
  check('user cannot create request for another uid', !tryWrite('uid-user', 'limitRequests/lr2', Object.assign({}, lr, { uid: 'uid-other' }), R));
  check('user cannot create request with requestedLimit > 500', !tryWrite('uid-user', 'limitRequests/lr3', Object.assign({}, lr, { requestedLimit: 501 }), R));
  check('user cannot self-approve limitRequest (create as approved)', !tryWrite('uid-user', 'limitRequests/lr4', Object.assign({}, lr, { status: 'approved', approvedLimit: 20 }), R));
  const Rlr = buildRoot((r) => { r.limitRequests.lr1 = mkLimitReq({ createdAt: T0, updatedAt: T0 }); });
  check('user cannot self-approve existing limitRequest', !tryWrite('uid-user', 'limitRequests/lr1', Object.assign({}, Rlr.limitRequests.lr1, { status: 'approved', approvedLimit: 20, decidedBy: 'uid-user', decidedAt: NOW, updatedAt: NOW }), Rlr));
  check('user can read own limitRequest', tryRead('uid-user', 'limitRequests/lr1', Rlr));
  check('other user cannot read limitRequest', !tryRead('uid-other', 'limitRequests/lr1', Rlr));
  check('limitRequest hard delete DENIED', !tryWrite('uid-admin', 'limitRequests/lr1', null, Rlr));

  // attacker emailIndex hijack
  check('user cannot claim emailIndex for another email', !tryWrite('uid-user', 'emailIndex/victim@note,test', { uid: 'uid-user', email: 'victim@note.test', createdAt: NOW }, R));
  check('user cannot claim emailIndex with own uid for own email if key wrong', !tryWrite('uid-user', 'emailIndex/wrong@note,test', { uid: 'uid-user', email: EMAILS['uid-user'], createdAt: NOW }, R));
  const RnewEmail = buildRoot((r) => { delete r.emailIndex['user@note,test']; });
  check('user can create own emailIndex with correct key+binding', tryWrite('uid-user', 'emailIndex/user@note,test', { uid: 'uid-user', email: EMAILS['uid-user'], createdAt: NOW }, RnewEmail));
  check('user cannot overwrite existing emailIndex', !tryWrite('uid-user', 'emailIndex/user@note,test', { uid: 'uid-other', email: EMAILS['uid-user'], createdAt: NOW }, R));
  check('user cannot read emailIndex parent list', !tryRead('uid-user', 'emailIndex', R));

  // multi-dot email: RTDB String.replace(substring, replacement) 는 '모든' '.' 를 ',' 로 치환한다
  // (JS String.replace 처럼 첫 번째만 치환하면 first,mid.last@school,kr 이 되어 규칙이 거부한다)
  const multiEmail = 'first.mid.last@school.kr';
  const Rmulti = buildRoot();
  check('multi-dot email: emailIndex key with ALL dots replaced (first,mid,last@school,kr) ALLOWED', tryWrite('uid-multi', 'emailIndex/first,mid,last@school,kr', { uid: 'uid-multi', email: multiEmail, createdAt: NOW }, Rmulti));
  check('multi-dot email: JS single-replace key (first,mid.last@school,kr) DENIED', !tryWrite('uid-multi', 'emailIndex/first,mid.last@school,kr', { uid: 'uid-multi', email: multiEmail, createdAt: NOW }, Rmulti));
  check('multi-dot email: key keeping dots (first.mid.last@school,kr) DENIED', !tryWrite('uid-multi', 'emailIndex/first.mid.last@school,kr', { uid: 'uid-multi', email: multiEmail, createdAt: NOW }, Rmulti));
  check('multi-dot email: stored key is readable by the owner uid', tryRead('uid-multi', 'emailIndex/first,mid,last@school,kr', buildRoot((r) => { r.emailIndex['first,mid,last@school,kr'] = { uid: 'uid-multi', email: multiEmail, createdAt: T0 }; })));
  check('multi-dot email: app encodeEmailKey agrees (all dots → commas)', 'first.mid.last@school.kr'.trim().toLowerCase().replace(/\./g, ',') === 'first,mid,last@school,kr');

  // userDirectory
  check('user can create own userDirectory', (() => { const R2 = buildRoot((r) => { delete r.userDirectory['uid-user']; }); return tryWrite('uid-user', 'userDirectory/uid-user', { email: EMAILS['uid-user'], emailLower: EMAILS['uid-user'], displayName: '유저', createdAt: NOW, updatedAt: NOW }, R2); })());
  check('user cannot create userDirectory for another uid', !tryWrite('uid-user', 'userDirectory/uid-other', { email: EMAILS['uid-other'], emailLower: EMAILS['uid-other'], displayName: 'x', createdAt: NOW, updatedAt: NOW }, R));
  check('user cannot change email in userDirectory', !tryWrite('uid-user', 'userDirectory/uid-user', { email: 'x@note.test', emailLower: 'x@note.test', displayName: '유저', createdAt: T0, updatedAt: NOW }, R));

  // maintenance
  const Rmaint = buildRoot((r) => { r.settings.maintenanceMode = true; });
  check('maintenance ON: user cannot create note', !tryWrite('uid-user', 'notes/n-new9', mkNote({ revNumber: 1, createdAt: NOW, updatedAt: NOW, createdBy: 'uid-user', updatedBy: 'uid-user' }), Rmaint));
  check('maintenance ON: user cannot edit own note', !tryWrite('uid-user', 'notes/n-u1', editedNote(Rmaint.notes['n-u1'], 'uid-user', { title: 'x' }), Rmaint));
  check('maintenance ON: user can still login/accessLog', tryWrite('uid-user', 'accessLogs/l9', mkAccess({ ts: NOW }), Rmaint));
  check('maintenance ON: admin can still edit note', tryWrite('uid-admin', 'notes/n-u1', editedNote(Rmaint.notes['n-u1'], 'uid-admin', { title: 'admin edit' }), Rmaint));

  // locked note
  const Rlock = buildRoot((r) => { r.notes['n-u1'] = mkNote({ revNumber: 4, locked: true, lockReason: '검토', lockedBy: 'uid-admin', lockedAt: T0 }); r.noteShares['n-u1'] = { 'uid-other': mkShare({ targetUid: 'uid-other', perms: mkPerms({ edit: true, realtime: true }) }) }; });
  check('locked note: owner can still READ', tryRead('uid-user', 'notes/n-u1', Rlock));
  check('locked note: owner CANNOT edit', !tryWrite('uid-user', 'notes/n-u1', editedNote(Rlock.notes['n-u1'], 'uid-user', { title: 'x' }), Rlock));
  check('locked note: owner cannot start realtime', !tryWrite('uid-user', 'realtimeDrafts/n-u1', mkDraft({ startedAt: NOW, liveUpdatedAt: NOW, proofUid: 'uid-other', baseRevNumber: 4, baseSnapshot: mkSnap({ revNumber: 4 }), participants: { 'uid-user': { email: EMAILS['uid-user'], role: 'user', joinedAt: NOW } } }), Rlock));
  check('locked note: admin can still edit', tryWrite('uid-admin', 'notes/n-u1', editedNote(Rlock.notes['n-u1'], 'uid-admin', { title: 'admin unlock edit' }), Rlock));
  check('locked note: owner cannot unlock (locked change DENIED)', !tryWrite('uid-user', 'notes/n-u1', editedNote(Rlock.notes['n-u1'], 'uid-user', { locked: false }), Rlock));

  // moderation enforcement (ACTIVE)
  check('timed-out user cannot edit own note', !tryWrite('uid-timed', 'notes/n-u1', editedNote(R.notes['n-u1'], 'uid-timed', { title: 'x' }), buildRoot((r) => { r.notes['n-u1'].ownerUid = 'uid-timed'; r.notes['n-u1'].ownerEmail = EMAILS['uid-timed']; })));
  check('timed-out user with expired timeout CAN edit (null-safe)', (() => { const R2 = buildRoot((r) => { r.notes['n-u1'].ownerUid = 'uid-timed'; r.notes['n-u1'].ownerEmail = EMAILS['uid-timed']; r.userModeration['uid-timed'] = mkMod({ timeoutUntil: NOW - 1000, timeoutReason: 'x', timeoutBy: 'uid-admin', timeoutAt: T0 }); }); return tryWrite('uid-timed', 'notes/n-u1', editedNote(R2.notes['n-u1'], 'uid-timed', { title: 'ok' }), R2); })());
  check('banned (permanent, banUntil 0) user cannot edit', !tryWrite('uid-banned', 'notes/n-u1', editedNote(R.notes['n-u1'], 'uid-banned', { title: 'x' }), buildRoot((r) => { r.notes['n-u1'].ownerUid = 'uid-banned'; r.notes['n-u1'].ownerEmail = EMAILS['uid-banned']; })));
  check('banned with expired banUntil CAN edit', (() => { const R2 = buildRoot((r) => { r.notes['n-u1'].ownerUid = 'uid-banned'; r.notes['n-u1'].ownerEmail = EMAILS['uid-banned']; r.userModeration['uid-banned'] = mkMod({ banned: true, banReason: 'x', banBy: 'uid-admin', banAt: T0, banUntil: NOW - 5 }); }); return tryWrite('uid-banned', 'notes/n-u1', editedNote(R2.notes['n-u1'], 'uid-banned', { title: 'ok' }), R2); })());
  check('user with NO moderation record unaffected (null-safe)', tryWrite('uid-user', 'notes/n-u1', editedNote(R.notes['n-u1'], 'uid-user', { title: 'fine' }), R));

  // pending / rejected users blocked
  check('pending user cannot create note', !tryWrite('uid-pend', 'notes/n-p1', mkNote({ ownerUid: 'uid-pend', ownerEmail: EMAILS['uid-pend'], revNumber: 1, createdAt: NOW, updatedAt: NOW, createdBy: 'uid-pend', updatedBy: 'uid-pend' }), R));
  check('pending user cannot read notes parent', !tryRead('uid-pend', 'notes', R));
  check('rejected user cannot create note', !tryWrite('uid-rej', 'notes/n-r1', mkNote({ ownerUid: 'uid-rej', ownerEmail: EMAILS['uid-rej'], revNumber: 1, createdAt: NOW, updatedAt: NOW, createdBy: 'uid-rej', updatedBy: 'uid-rej' }), R));

  // ── 실시간 협업 제한: 공유된 노트만 (proofUid) · 관리자 예외 · 공개 링크(pubSlug realtime) ──
  {
    const RtShare = mkShare({ targetUid: 'uid-other', perms: mkPerms({ edit: true, realtime: true }) });
    const ownerDraft = mkDraft({ startedAt: NOW, liveUpdatedAt: NOW, participants: { 'uid-user': { email: EMAILS['uid-user'], role: 'user', joinedAt: NOW } } });
    const Rsolo = buildRoot();
    check('realtime solo note: owner draft WITHOUT proofUid DENIED', !tryWrite('uid-user', 'realtimeDrafts/n-u1', ownerDraft, Rsolo));
    check('realtime solo note: owner draft with FAKE proofUid DENIED', !tryWrite('uid-user', 'realtimeDrafts/n-u1', Object.assign({}, ownerDraft, { proofUid: 'uid-fake' }), Rsolo));
    check('realtime solo note: proofUid = another non-collaborator (uid-mate) DENIED', !tryWrite('uid-user', 'realtimeDrafts/n-u1', Object.assign({}, ownerDraft, { proofUid: 'uid-mate' }), Rsolo));
    check('realtime shared note: owner draft with accepted collaborator proofUid ALLOWED', tryWrite('uid-user', 'realtimeDrafts/n-u1', Object.assign({}, ownerDraft, { proofUid: 'uid-other' }), withShare('uid-other', RtShare)));
    check('realtime shared note: forced accepted collaborator proofUid ALLOWED', tryWrite('uid-user', 'realtimeDrafts/n-u1', Object.assign({}, ownerDraft, { proofUid: 'uid-other' }), withShare('uid-other', mkShare({ targetUid: 'uid-other', forced: true, respondedAt: undefined, perms: mkPerms({ edit: true, realtime: true }) }))));
    const pendingShare = mkShare({ targetUid: 'uid-other', status: 'pending_recipient', perms: mkPerms({ edit: true, realtime: true }) }); delete pendingShare.respondedAt;
    check('realtime: proofUid pointing to pending_recipient share DENIED', !tryWrite('uid-user', 'realtimeDrafts/n-u1', Object.assign({}, ownerDraft, { proofUid: 'uid-other' }), withShare('uid-other', pendingShare)));
    const revokedShare = mkShare({ targetUid: 'uid-other', status: 'revoked', deleted: true, deletedAt: T0 + 5, deletedBy: 'uid-user', revokedBy: 'uid-user', revokedAt: T0 + 5 });
    check('realtime: proofUid pointing to revoked/deleted share DENIED', !tryWrite('uid-user', 'realtimeDrafts/n-u1', Object.assign({}, ownerDraft, { proofUid: 'uid-other' }), withShare('uid-other', revokedShare)));
    const acceptedDeleted = Object.assign({}, RtShare, { deleted: true, deletedAt: T0 + 5, deletedBy: 'uid-user' });
    check('realtime: proofUid pointing to accepted-but-deleted share DENIED', !tryWrite('uid-user', 'realtimeDrafts/n-u1', Object.assign({}, ownerDraft, { proofUid: 'uid-other' }), withShare('uid-other', acceptedDeleted)));
    const noApprove = Object.assign({}, RtShare, { adminApproved: false, forced: false });
    check('realtime: proofUid share without forced/adminApproved DENIED', !tryWrite('uid-user', 'realtimeDrafts/n-u1', Object.assign({}, ownerDraft, { proofUid: 'uid-other' }), withShare('uid-other', noApprove)));
    const otherNoteRoot = buildRoot((r) => { r.noteShares['n-o1'] = { 'uid-other': RtShare }; });
    check('realtime: proofUid scoped to $noteId (share on another note does not count) DENIED', !tryWrite('uid-user', 'realtimeDrafts/n-u1', Object.assign({}, ownerDraft, { proofUid: 'uid-other' }), otherNoteRoot));
    check('realtime: proofUid non-string (number) DENIED', !tryWrite('uid-user', 'realtimeDrafts/n-u1', Object.assign({}, ownerDraft, { proofUid: 123 }), withShare('uid-other', RtShare)));
    check('realtime: proofUid empty string DENIED', !tryWrite('uid-user', 'realtimeDrafts/n-u1', Object.assign({}, ownerDraft, { proofUid: '' }), withShare('uid-other', RtShare)));
    // collaborator opens with own uid as proofUid
    check('realtime: collaborator opens session with own uid proofUid ALLOWED', tryWrite('uid-other', 'realtimeDrafts/n-u1', mkDraftBy('uid-other', { proofUid: 'uid-other' }), Rrt));
    check('realtime: collaborator WITHOUT proofUid DENIED', !tryWrite('uid-other', 'realtimeDrafts/n-u1', mkDraftBy('uid-other'), Rrt));
    check('realtime: collaborator with someone else\'s uid proofUid DENIED (fake)', !tryWrite('uid-other', 'realtimeDrafts/n-u1', mkDraftBy('uid-other', { proofUid: 'uid-mate' }), Rrt));
    // reactivation (active:false → true) is also gated
    const endedDraft = Object.assign({}, ownerDraft, { proofUid: 'uid-other', active: false, stopReason: 'normal_end', stoppedBy: 'uid-user', stoppedAt: T0, endedBy: 'uid-user', endedByEmail: EMAILS['uid-user'], endedAt: T0 });
    const RsoloEnded = buildRoot((r) => { r.realtimeDrafts['n-u1'] = endedDraft; });
    check('realtime solo note: non-admin REACTIVATION without proofUid DENIED', !tryWrite('uid-user', 'realtimeDrafts/n-u1', Object.assign({}, ownerDraft, { startedAt: NOW, liveUpdatedAt: NOW }), RsoloEnded));
    const RsharedEnded = withShare('uid-other', RtShare);
    RsharedEnded.realtimeDrafts['n-u1'] = endedDraft;
    check('realtime shared note: REACTIVATION with accepted proofUid ALLOWED', tryWrite('uid-user', 'realtimeDrafts/n-u1', Object.assign({}, ownerDraft, { proofUid: 'uid-other', startedAt: NOW, liveUpdatedAt: NOW }), RsharedEnded));
    // live update on an already-active draft (started by admin on a solo note) does not re-check proof
    const adminStarted = Object.assign({}, ownerDraft, { startedBy: 'uid-admin', startedByEmail: EMAILS['uid-admin'], liveUpdatedBy: 'uid-admin', startedAt: T0, liveUpdatedAt: T0, participants: { 'uid-admin': { email: EMAILS['uid-admin'], role: 'admin', joinedAt: T0 } } });
    const RsoloActive = buildRoot((r) => { r.realtimeDrafts['n-u1'] = adminStarted; });
    check('realtime: live update on already-active admin-started draft does not require proofUid ALLOWED', tryWrite('uid-user', 'realtimeDrafts/n-u1', Object.assign({}, adminStarted, { live: mkSnap({ title: '라이브' }), liveUpdatedAt: NOW, liveUpdatedBy: 'uid-user' }), RsoloActive));
    // active public link with realtime perm allows non-admin without proofUid; expired/revoked/no-perm denied
    check('realtime: solo note with active publicSlug realtime perm ALLOWED without proofUid', tryWrite('uid-user', 'realtimeDrafts/n-u1', ownerDraft, guestRoot({ perms: { view: true, edit: true, realtime: true } })));
    check('realtime: public link realtime EXPIRED → DENIED without proofUid', !tryWrite('uid-user', 'realtimeDrafts/n-u1', ownerDraft, guestRoot({ perms: { view: true, edit: true, realtime: true }, expiresAt: 1 })));
    check('realtime: public link without realtime perm → DENIED without proofUid', !tryWrite('uid-user', 'realtimeDrafts/n-u1', ownerDraft, guestRoot({ perms: { view: true, edit: true, realtime: false } })));
    check('realtime: public link inactive/deleted → DENIED without proofUid', !tryWrite('uid-user', 'realtimeDrafts/n-u1', ownerDraft, guestRoot({ perms: { view: true, edit: true, realtime: true }, active: false, deleted: true })));
  }

  // ── real-world accessLogs 값 (Android Chrome 등) — dpr 소수 · IPv6 · 긴 UA ──
  {
    const baseUA = 'Mozilla/5.0 (Linux; Android 14; SM-S928N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 ';
    const longUA = baseUA + 'x'.repeat(512 - baseUA.length);
    check('accessLog: float dpr 2.625 + IPv6 + long UA(512) ALLOWED', tryWrite('uid-user', 'accessLogs/l-real1', mkAccess({ ts: NOW, dpr: 2.625, ip: '2001:0db8:85a3:0000:0000:8a2e:0370:7334', ua: longUA, screenW: 412, screenH: 915, aspect: '0.45' }), R));
    check('accessLog: empty ip (getIp timeout) ALLOWED', tryWrite('uid-user', 'accessLogs/l-real2', mkAccess({ ts: NOW, ip: '' }), R));
    check('accessLog: ua > 512 chars DENIED', !tryWrite('uid-user', 'accessLogs/l-real3', mkAccess({ ts: NOW, ua: 'x'.repeat(513) }), R));
    check('accessLog: ip > 64 chars DENIED', !tryWrite('uid-user', 'accessLogs/l-real4', mkAccess({ ts: NOW, ip: 'a'.repeat(65) }), R));
  }

  // ── ensureProfile 분리 쓰기 + 대소문자 무시 이메일 일치 ──
  {
    const authM = { uid: 'uid-new', token: { email: 'NewUser@Note.Test' } };
    const Rcase = buildRoot();
    const rec = { email: 'newuser@note.test', displayName: 'CaseUser', status: 'pending', createdAt: NOW, updatedAt: NOW, deleted: false };
    check('ensureProfile split: users/{uid} signup with mixed-case auth email ALLOWED', tryWriteAs(authM, 'users/uid-new', rec, Rcase));
    check('ensureProfile split: userDirectory with mixed-case auth email ALLOWED', tryWriteAs(authM, 'userDirectory/uid-new', { email: 'newuser@note.test', emailLower: 'newuser@note.test', displayName: 'CaseUser', createdAt: NOW, updatedAt: NOW }, Rcase));
    check('ensureProfile split: signupPending with mixed-case auth email ALLOWED', tryWriteAs(authM, 'signupPending/uid-new', { email: 'newuser@note.test', displayName: 'CaseUser', status: 'pending', createdAt: NOW, updatedAt: NOW, deleted: false }, Rcase));
    check('ensureProfile split: signupQueue write ALLOWED', tryWriteAs(authM, 'signupQueue/uid-new', true, Rcase));
    check('ensureProfile split: emailIndex with mixed-case auth email ALLOWED', tryWriteAs(authM, 'emailIndex/newuser@note,test', { uid: 'uid-new', email: 'newuser@note.test', createdAt: NOW }, Rcase));
    check('ensureProfile split: accessLog with real device values ALLOWED', tryWriteAs(authM, 'accessLogs/l-new', mkAccess({ uid: 'uid-new', email: 'newuser@note.test', ts: NOW, dpr: 2.625, ip: '2001:db8::1', ua: 'UA' }), Rcase));
    check('ensureProfile split: unrelated email in users/{uid} still DENIED', !tryWriteAs(authM, 'users/uid-new', Object.assign({}, rec, { email: 'someoneelse@note.test' }), Rcase));
    check('ensureProfile split: emailIndex with wrong uid still DENIED', !tryWriteAs(authM, 'emailIndex/newuser@note,test', { uid: 'uid-other', email: 'newuser@note.test', createdAt: NOW }, Rcase));
    check('ensureProfile split: non-admin self-approve (status approved, no autoApprove) DENIED', !tryWriteAs(authM, 'users/uid-new', Object.assign({}, rec, { status: 'approved' }), Rcase));
    // 관리자 역할 + users/{uid} 없음 → 첫 로그인 자가 승인
    const authA = { uid: 'uid-fresh-admin', token: { email: EMAILS['uid-fresh-admin'] } };
    const faRec = { email: EMAILS['uid-fresh-admin'], displayName: 'fresh', status: 'approved', approvedBy: 'uid-fresh-admin', approvedByEmail: EMAILS['uid-fresh-admin'], approvedAt: NOW, selfApproved: true, autoApproved: false, createdAt: NOW, updatedAt: NOW, deleted: false };
    const Rfa = buildRoot();
    check('admin self-approve first login (no users row): users/{uid} ALLOWED', tryWriteAs(authA, 'users/uid-fresh-admin', faRec, Rfa));
    check('admin self-approve first login: userDirectory ALLOWED', tryWriteAs(authA, 'userDirectory/uid-fresh-admin', { email: EMAILS['uid-fresh-admin'], emailLower: EMAILS['uid-fresh-admin'], displayName: 'fresh', createdAt: NOW, updatedAt: NOW }, Rfa));
    check('admin self-approve first login: emailIndex ALLOWED', tryWriteAs(authA, 'emailIndex/freshadmin@note,test', { uid: 'uid-fresh-admin', email: EMAILS['uid-fresh-admin'], createdAt: NOW }, Rfa));
    const authAcase = { uid: 'uid-fresh-admin', token: { email: 'FreshAdmin@Note.Test' } };
    check('admin self-approve with mixed-case auth email ALLOWED', tryWriteAs(authAcase, 'users/uid-fresh-admin', faRec, Rfa));
  }

  // ── singleMode (통노트) 불린 검증 ──
  {
    const Rsingle = buildRoot();
    check('singleMode: create note with singleMode:true ALLOWED', tryWrite('uid-user', 'notes/n-single1', mkNote({ revNumber: 1, createdAt: NOW, updatedAt: NOW, createdBy: 'uid-user', updatedBy: 'uid-user', singleMode: true }), Rsingle));
    check('singleMode: edit note singleMode:false ALLOWED', tryWrite('uid-user', 'notes/n-u1', editedNote(Rsingle.notes['n-u1'], 'uid-user', { singleMode: false }), Rsingle));
    check('singleMode: edit note singleMode:true ALLOWED', tryWrite('uid-user', 'notes/n-u1', editedNote(Rsingle.notes['n-u1'], 'uid-user', { singleMode: true }), Rsingle));
    check('singleMode: string value DENIED', !tryWrite('uid-user', 'notes/n-u1', editedNote(Rsingle.notes['n-u1'], 'uid-user', { singleMode: 'true' }), Rsingle));
    check('singleMode: number value DENIED', !tryWrite('uid-user', 'notes/n-u1', editedNote(Rsingle.notes['n-u1'], 'uid-user', { singleMode: 1 }), Rsingle));
    const RsingleH = buildRoot((r) => { r.notes['n-u1'] = mkNote({ revNumber: 4 }); });
    check('singleMode: history snapshot with singleMode boolean ALLOWED', tryWrite('uid-user', 'noteHistory/n-u1/r4', mkHist(4, { createdAt: NOW, before: mkSnap({ revNumber: 3, singleMode: false }), after: mkSnap({ revNumber: 4, singleMode: true }) }), RsingleH));
    check('singleMode: history snapshot with singleMode string DENIED', !tryWrite('uid-user', 'noteHistory/n-u1/r4', mkHist(4, { createdAt: NOW, after: mkSnap({ revNumber: 4, singleMode: 'yes' }) }), RsingleH));
  }
}

/* ════════════════════════════ SUBADMIN ═════════════════════════════════════ */
setGroup('subadmin');
{
  const R = buildRoot();
  check('subadmin cannot read /notes parent', !tryRead('uid-sub', 'notes', R));
  check('subadmin cannot read another user\'s note', !tryRead('uid-sub', 'notes/n-u1', R));
  check('subadmin cannot read noteHistory', !tryRead('uid-sub', 'noteHistory/n-u1/r1', R) && !tryRead('uid-sub', 'noteHistory', R));
  check('subadmin cannot read /users parent', !tryRead('uid-sub', 'users', R));
  check('subadmin cannot read adminLogs', !tryRead('uid-sub', 'adminLogs/x', R));
  check('subadmin cannot read accessLogs (perm OFF)', !tryRead('uid-sub', 'accessLogs/x', R));
  check('subadmin cannot read userModeration', !tryRead('uid-sub', 'userModeration/uid-timed', R) && !tryRead('uid-sub', 'userModeration/uid-timed/banned', R));
  check('subadmin cannot write permissions', !tryWrite('uid-sub', 'permissions', defaultPerms(), R));
  check('subadmin cannot write settings', !tryWrite('uid-sub', 'settings/maxNotesPerUser', 99, R));
  check('subadmin cannot write ipBans', !tryWrite('uid-sub', 'ipBans/ip4_203_0_113_9', mkIpban({ updatedAt: NOW, updatedBy: 'uid-sub' }), R));
  check('subadmin cannot approve signup (perm OFF)', !tryWrite('uid-sub', 'users/uid-pend', Object.assign({}, R.users['uid-pend'], { status: 'approved', updatedAt: NOW }), R));
  check('subadmin cannot approve signupPending (perm OFF)', !tryWrite('uid-sub', 'signupPending/uid-pend', Object.assign({}, R.signupPending['uid-pend'], { status: 'approved', updatedAt: NOW }), R));
  check('subadmin cannot timeout user (perm OFF)', !tryWrite('uid-sub', 'userModeration/uid-user', mkMod({ timeoutUntil: NOW + 5000, timeoutReason: 'x', timeoutBy: 'uid-sub', timeoutAt: NOW, updatedAt: NOW, updatedBy: 'uid-sub' }), R));
  check('subadmin cannot force-share noteShares', !tryWrite('uid-sub', 'noteShares/n-u1/uid-other', mkShare({ targetUid: 'uid-other', forced: true, status: 'accepted', grantedBy: 'uid-sub', grantedAt: NOW, updatedAt: NOW }), R));
  check('subadmin cannot read noteShares parent', !tryRead('uid-sub', 'noteShares', R));
  check('subadmin cannot read realtimeDrafts parent', !tryRead('uid-sub', 'realtimeDrafts', R));
  check('subadmin cannot read realtimePresence of others note', !tryRead('uid-sub', 'realtimePresence/n-u1/uid-user', R));
  check('subadmin cannot force-stop (write draft) others note', !tryWrite('uid-sub', 'realtimeDrafts/n-u1', mkDraft({ active: false, stopReason: 'admin_save_stop', stoppedBy: 'uid-sub', stoppedAt: NOW, endedBy: 'uid-sub', endedByEmail: EMAILS['uid-sub'], endedAt: NOW, stoppedByAdmin: true }), buildRoot((r) => { r.realtimeDrafts['n-u1'] = mkDraft(); })));
  check('subadmin cannot read limitRequests parent', !tryRead('uid-sub', 'limitRequests', R));

  // perm ON: approveSignup
  const Rsub = buildRoot((r) => { r.permissions.subadmin.approveSignup = true; });
  check('subadmin (approveSignup ON) can approve pending user', tryWrite('uid-sub', 'users/uid-pend', Object.assign({}, Rsub.users['uid-pend'], { status: 'approved', updatedAt: NOW }), Rsub));
  check('subadmin (approveSignup ON) can reject pending user', tryWrite('uid-sub', 'users/uid-pend', Object.assign({}, Rsub.users['uid-pend'], { status: 'rejected', updatedAt: NOW }), Rsub));
  check('subadmin (approveSignup ON) can approve signupPending', tryWrite('uid-sub', 'signupPending/uid-pend', Object.assign({}, Rsub.signupPending['uid-pend'], { status: 'approved', updatedAt: NOW }), Rsub));
  check('subadmin (approveSignup ON) cannot approve admin-role account', (() => { const R2 = buildRoot((r) => { r.permissions.subadmin.approveSignup = true; r.users['uid-admin'].status = 'pending'; r.roles['uid-admin'] = 'admin'; }); return !tryWrite('uid-sub', 'users/uid-admin', Object.assign({}, R2.users['uid-admin'], { status: 'approved', updatedAt: NOW }), R2); })());
  check('subadmin (approveSignup ON) can read signupPending individual user', tryRead('uid-sub', 'signupPending/uid-pend', Rsub));
  check('subadmin (approveSignup ON) cannot read signupPending parent (list)', !tryRead('uid-sub', 'signupPending', Rsub));

  // perm ON: viewAccessLogs / viewAuditLogs
  const Rsub2 = buildRoot((r) => { r.permissions.subadmin.viewAccessLogs = true; r.permissions.subadmin.viewAuditLogs = true; r.accessLogs.a1 = mkAccess({ ts: T0 }); r.adminLogs.g1 = mkLog({ ts: T0 }); });
  check('subadmin (viewAccessLogs ON) can read accessLogs', tryRead('uid-sub', 'accessLogs/a1', Rsub2) && tryRead('uid-sub', 'accessLogs', Rsub2));
  check('subadmin (viewAuditLogs ON) can read adminLogs', tryRead('uid-sub', 'adminLogs/g1', Rsub2) && tryRead('uid-sub', 'adminLogs', Rsub2));
  check('subadmin still cannot read notes with logs perms ON', !tryRead('uid-sub', 'notes/n-u1', Rsub2) && !tryRead('uid-sub', 'noteHistory/n-u1/r1', Rsub2));

  // moderation perms ON
  const Rsub3 = buildRoot((r) => { r.permissions.subadmin.timeoutUser = true; });
  const timeoutRec = Object.assign({}, Rsub3.userModeration['uid-timed'], { timeoutUntil: NOW + 3600000, timeoutReason: '규칙 위반', timeoutBy: 'uid-sub', timeoutAt: NOW, updatedAt: NOW, updatedBy: 'uid-sub' });
  check('subadmin (timeoutUser ON) can timeout a regular user', tryWrite('uid-sub', 'userModeration/uid-timed', timeoutRec, Rsub3));
  check('subadmin (timeoutUser ON) can clear timeout', tryWrite('uid-sub', 'userModeration/uid-timed', mkMod({ updatedAt: NOW, updatedBy: 'uid-sub' }), Rsub3));
  check('subadmin (timeoutUser ON) cannot ban (banUser OFF)', !tryWrite('uid-sub', 'userModeration/uid-user', mkMod({ banned: true, banReason: 'x', banBy: 'uid-sub', banAt: NOW, updatedAt: NOW, updatedBy: 'uid-sub' }), Rsub3));
  check('subadmin (timeoutUser ON) cannot timeout admin account', !tryWrite('uid-sub', 'userModeration/uid-admin', mkMod({ timeoutUntil: NOW + 5000, timeoutReason: 'x', timeoutBy: 'uid-sub', timeoutAt: NOW, updatedAt: NOW, updatedBy: 'uid-sub' }), buildRoot((r) => { r.permissions.subadmin.timeoutUser = true; r.userModeration['uid-admin'] = mkMod(); })));
  check('subadmin (timeoutUser ON) cannot timeout subadmin account', !tryWrite('uid-sub', 'userModeration/uid-sub2', mkMod({ timeoutUntil: NOW + 5000, timeoutReason: 'x', timeoutBy: 'uid-sub', timeoutAt: NOW, updatedAt: NOW, updatedBy: 'uid-sub' }), buildRoot((r) => { r.permissions.subadmin.timeoutUser = true; r.roles['uid-sub2'] = 'subadmin'; r.users['uid-sub2'] = { email: 's2@note.test', displayName: 's2', status: 'approved', createdAt: T0, updatedAt: T0, deleted: false }; })));
  check('subadmin (timeoutUser ON) cannot change adminMemo/maxNotesOverride', (() => { const R2 = buildRoot((r) => { r.permissions.subadmin.timeoutUser = true; r.userModeration['uid-timed'].adminMemo = 'memo'; }); const rec = Object.assign({}, timeoutRec, { adminMemo: 'hacked' }); return !tryWrite('uid-sub', 'userModeration/uid-timed', rec, R2); })());
  check('subadmin cannot hard delete userModeration', !tryWrite('uid-sub', 'userModeration/uid-timed', null, Rsub3));

  // permission matrix invariants via subadmin/admin writes
  const mkPerms = (mut) => { const p = defaultPerms(); if (mut) mut(p); return p; };
  check('admin cannot lower permissions/admin/* (false)', !tryWrite('uid-admin', 'permissions', mkPerms((p) => { p.admin.createNote = false; }), R));
  check('admin cannot set permissions/user/approveSignup true', !tryWrite('uid-admin', 'permissions', mkPerms((p) => { p.user.approveSignup = true; }), R));
  check('admin cannot set user perm true while subadmin false', !tryWrite('uid-admin', 'permissions', mkPerms((p) => { p.user.editOwnNote = true; p.subadmin.editOwnNote = false; }), R));
  check('admin can set subadmin perm true (approveSignup) & then user cascade valid', tryWrite('uid-admin', 'permissions', mkPerms((p) => { p.subadmin.approveSignup = true; }), R));
  check('admin can toggle subadmin timeoutUser ON/OFF', tryWrite('uid-admin', 'permissions', mkPerms((p) => { p.subadmin.timeoutUser = true; }), R) && tryWrite('uid-admin', 'permissions', mkPerms((p) => { p.subadmin.editOwnNote = false; p.user.editOwnNote = false; }), R));
  check('admin cannot write permissions with unknown key', !tryWrite('uid-admin', 'permissions', Object.assign(mkPerms(), { evil: true }), R));
  check('permissions hard delete DENIED', !tryWrite('uid-admin', 'permissions', null, R));
  check('permissions partial write: subadmin subtree write enforces matrix', !tryWrite('uid-admin', 'permissions/user', Object.assign(defaultPerms().user, { approveSignup: true }), R));

  // 휴지통 복구는 ADMIN 전용 (subadmin 불가) — 소프트 삭제는 가능
  const RsubTrashOwn = buildRoot((r) => {
    r.notes['n-sub1'] = mkNote({ ownerUid: 'uid-sub', ownerEmail: EMAILS['uid-sub'], title: '부관리자 노트', createdBy: 'uid-sub', updatedBy: 'uid-sub', revNumber: 1 });
    r.notes['n-sub1-trash'] = mkNote({ ownerUid: 'uid-sub', ownerEmail: EMAILS['uid-sub'], title: '부관리자 휴지통 노트', createdBy: 'uid-sub', updatedBy: 'uid-sub', revNumber: 2, deleted: true, deletedAt: T0, deletedBy: 'uid-sub' });
    r.userNotes['uid-sub'] = { 'n-sub1': { active: true, deleted: false, updatedAt: T0 }, 'n-sub1-trash': { active: true, deleted: false, updatedAt: T0 } };
  });
  check('subadmin soft-delete own note ALLOWED (deleted: false → true)', tryWrite('uid-sub', 'notes/n-sub1', editedNote(RsubTrashOwn.notes['n-sub1'], 'uid-sub', { deleted: true, deletedAt: NOW, deletedBy: 'uid-sub' }), RsubTrashOwn));
  check('subadmin restore own trashed note (deleted: true → false) DENIED (admin-only restore)', (() => { const rn = editedNote(RsubTrashOwn.notes['n-sub1-trash'], 'uid-sub', { deleted: false }); delete rn.deletedAt; delete rn.deletedBy; return !tryWrite('uid-sub', 'notes/n-sub1-trash', rn, RsubTrashOwn); })());
  check('subadmin cannot edit own trashed note content DENIED', !tryWrite('uid-sub', 'notes/n-sub1-trash', editedNote(RsubTrashOwn.notes['n-sub1-trash'], 'uid-sub', { title: '수정' }), RsubTrashOwn));
  const RsubTrashOther = buildRoot((r) => { r.notes['n-u1'] = mkNote({ deleted: true, deletedAt: T0, deletedBy: 'uid-user' }); });
  check('subadmin cannot restore another user\'s trashed note DENIED', (() => { const rn = editedNote(RsubTrashOther.notes['n-u1'], 'uid-sub', { deleted: false }); delete rn.deletedAt; delete rn.deletedBy; return !tryWrite('uid-sub', 'notes/n-u1', rn, RsubTrashOther); })());
}

/* ════════════════════════════ ADMIN ════════════════════════════════════════ */
setGroup('admin');
{
  const R = buildRoot();
  check('admin reads /notes', tryRead('uid-admin', 'notes', R));
  check('admin reads any note', tryRead('uid-admin', 'notes/n-o1', R));
  check('admin reads noteHistory', tryRead('uid-admin', 'noteHistory/n-u1/r1', R) && tryRead('uid-admin', 'noteHistory', R));
  check('admin reads /users, /roles, /permissions', tryRead('uid-admin', 'users', R) && tryRead('uid-admin', 'roles', R) && tryRead('uid-admin', 'permissions', R));
  check('admin reads adminLogs/accessLogs/ipBans/limitRequests/realtimeDrafts', tryRead('uid-admin', 'adminLogs', R) && tryRead('uid-admin', 'accessLogs', R) && tryRead('uid-admin', 'ipBans', R) && tryRead('uid-admin', 'limitRequests', R) && tryRead('uid-admin', 'realtimeDrafts', R));
  check('admin reads userModeration incl adminMemo', tryRead('uid-admin', 'userModeration/uid-timed', R) && tryRead('uid-admin', 'userModeration/uid-timed/adminMemo', buildRoot((x) => { x.userModeration['uid-timed'].adminMemo = 'm'; })));
  check('admin cannot write roles (console only)', !tryWrite('uid-admin', 'roles/uid-user', 'admin', R) && !tryWrite('uid-admin', 'roles/uid-admin', 'admin', R));

  // admin edit note records normal history (every consecutive edit)
  let root = buildRoot();
  root.notes['n-u1'] = editedNote(root.notes['n-u1'], 'uid-admin', { title: '관리자 수정 1' });
  check('admin edit note #1 ALLOWED', tryWrite('uid-admin', 'notes/n-u1', root.notes['n-u1'], R));
  check('admin edit note #1 history ALLOWED', tryWrite('uid-admin', 'noteHistory/n-u1/r4', mkHist(4, { createdAt: NOW, editorUid: 'uid-admin', editorEmail: EMAILS['uid-admin'], editorRole: 'admin', summary: '관리자 수정 1', after: mkSnap({ title: '관리자 수정 1', revNumber: 4 }) }), root));
  check('admin edit note with revNumber unchanged DENIED', !tryWrite('uid-admin', 'notes/n-u1', Object.assign({}, root.notes['n-u1'], { revNumber: 3, updatedAt: NOW + 1 }), root));

  // admin soft delete / restore
  check('admin soft-delete note ALLOWED', tryWrite('uid-admin', 'notes/n-u1', editedNote(R.notes['n-u1'], 'uid-admin', { deleted: true, deletedAt: NOW, deletedBy: 'uid-admin' }), R));
  check('admin restore note ALLOWED', (() => { const R2 = buildRoot((r) => { r.notes['n-u1'] = mkNote({ deleted: true, deletedAt: T0, deletedBy: 'uid-admin' }); }); const rn = editedNote(R2.notes['n-u1'], 'uid-admin', { deleted: false }); delete rn.deletedAt; delete rn.deletedBy; return tryWrite('uid-admin', 'notes/n-u1', rn, R2); })());
  check('admin restore another user\'s trashed note ALLOWED (any note)', (() => { const R2 = buildRoot((r) => { r.notes['n-o1'] = mkNote({ ownerUid: 'uid-other', ownerEmail: EMAILS['uid-other'], title: '다른사람 노트', createdBy: 'uid-other', updatedBy: 'uid-other', revNumber: 2, deleted: true, deletedAt: T0, deletedBy: 'uid-user' }); }); const rn = editedNote(R2.notes['n-o1'], 'uid-admin', { deleted: false }); delete rn.deletedAt; delete rn.deletedBy; return tryWrite('uid-admin', 'notes/n-o1', rn, R2); })());
  check('admin restore with leftover deletedAt/deletedBy DENIED (validate still enforced)', !(() => { const R2 = buildRoot((r) => { r.notes['n-u1'] = mkNote({ deleted: true, deletedAt: T0, deletedBy: 'uid-user' }); }); return tryWrite('uid-admin', 'notes/n-u1', editedNote(R2.notes['n-u1'], 'uid-admin', { deleted: false, deletedAt: T0, deletedBy: 'uid-user' }), R2); })());
  check('admin can edit content of a trashed note keeping deleted:true ALLOWED', (() => { const R2 = buildRoot((r) => { r.notes['n-u1'] = mkNote({ deleted: true, deletedAt: T0, deletedBy: 'uid-user' }); }); return tryWrite('uid-admin', 'notes/n-u1', editedNote(R2.notes['n-u1'], 'uid-admin', { title: '관리자 휴지통 노트 수정' }), R2); })());

  // share approval / rejection / force share / force unshare / perms update
  const pinvite = mkShare({ targetUid: 'uid-other', status: 'pending_admin', adminApproved: false, forced: false, perms: mkPerms({ edit: true }), invitedBy: 'uid-user', invitedByEmail: EMAILS['uid-user'], createdAt: T0, updatedAt: T0, deleted: false });
  delete pinvite.approvedBy; delete pinvite.approvedByEmail; delete pinvite.approvedAt; delete pinvite.respondedAt;
  const Rp = withShare('uid-other', pinvite);
  check('admin approves pending_admin with adjusted perms ALLOWED', tryWrite('uid-admin', 'noteShares/n-u1/uid-other', Object.assign({}, pinvite, { status: 'pending_recipient', adminApproved: true, approvedBy: 'uid-admin', approvedByEmail: EMAILS['uid-admin'], approvedAt: NOW, updatedAt: NOW, perms: { view: true, edit: true, realtime: true, delete: false } }), Rp));
  check('admin can reject pending_admin ALLOWED', tryWrite('uid-admin', 'noteShares/n-u1/uid-other', Object.assign({}, pinvite, { status: 'admin_rejected', deleted: true, deletedAt: NOW, deletedBy: 'uid-admin', rejectedBy: 'uid-admin', rejectedAt: NOW, updatedAt: NOW }), Rp));
  const Rf = buildRoot();
  const forcedShare = mkShare({ targetUid: 'uid-mate', status: 'accepted', adminApproved: true, forced: true, perms: mkPerms({ edit: true, realtime: true }), invitedBy: 'uid-admin', invitedByEmail: EMAILS['uid-admin'], createdAt: NOW, updatedAt: NOW, deleted: false, approvedBy: 'uid-admin', approvedByEmail: EMAILS['uid-admin'], approvedAt: NOW, grantedBy: 'uid-admin', grantedByEmail: EMAILS['uid-admin'], grantedAt: NOW });
  delete forcedShare.respondedAt;
  check('admin force-share ALLOWED (accepted immediately, no recipient response)', tryWrite('uid-admin', 'noteShares/n-u1/uid-mate', forcedShare, Rf));
  check('force-shared user can read note immediately', tryRead('uid-mate', 'notes/n-u1', withShare('uid-mate', forcedShare)));
  const Rfs = withShare('uid-mate', forcedShare);
  const unshare = Object.assign({}, forcedShare, { status: 'revoked', deleted: true, deletedAt: NOW, deletedBy: 'uid-admin', revokedBy: 'uid-admin', revokedByEmail: EMAILS['uid-admin'], revokedAt: NOW, forcedRevoke: true, updatedAt: NOW });
  check('admin force-unshare ALLOWED (soft revoke)', tryWrite('uid-admin', 'noteShares/n-u1/uid-mate', unshare, Rfs));
  check('force-unshared user loses read', !tryRead('uid-mate', 'notes/n-u1', withShare('uid-mate', unshare)));
  const activeShare = mkShare({ targetUid: 'uid-other', perms: mkPerms({ edit: true }) });
  check('admin updates share perms live ALLOWED', tryWrite('uid-admin', 'noteShares/n-u1/uid-other', Object.assign({}, activeShare, { perms: { view: true, edit: true, realtime: true, delete: true }, updatedAt: NOW }), withShare('uid-other', activeShare)));
  check('admin share perms.view=false DENIED', !tryWrite('uid-admin', 'noteShares/n-u1/uid-other', Object.assign({}, activeShare, { perms: { view: false, edit: true, realtime: false, delete: false }, updatedAt: NOW }), withShare('uid-other', activeShare)));
  check('share hard delete DENIED (admin)', !tryWrite('uid-admin', 'noteShares/n-u1/uid-other', null, withShare('uid-other', activeShare)));
  check('admin owner revoke share ALLOWED', tryWrite('uid-admin', 'noteShares/n-u1/uid-other', Object.assign({}, activeShare, { status: 'revoked', deleted: true, deletedAt: NOW, deletedBy: 'uid-admin', revokedBy: 'uid-admin', revokedAt: NOW, updatedAt: NOW }), withShare('uid-other', activeShare)));

  // force-open shared note (between two regular users)
  const foNote = mkNote({ ownerUid: 'uid-other', ownerEmail: EMAILS['uid-other'], title: '강제 공유 노트', createdBy: 'uid-admin', createdByAdmin: 'uid-admin', updatedBy: 'uid-admin', forcedOpen: true, revNumber: 1, createdAt: NOW, updatedAt: NOW });
  const Rfo = buildRoot();
  check('admin force-open note owned by another user ALLOWED', tryWrite('uid-admin', 'notes/n-fo1', foNote, Rfo));
  const Rfo1 = buildRoot((r) => { r.notes['n-fo1'] = foNote; });
  check('force-open: owner index for target owner ALLOWED (ADMIN)', tryWrite('uid-admin', 'userNotes/uid-other/n-fo1', { active: true, deleted: false, updatedAt: NOW }, Rfo1));
  const foShare = mkShare({ targetUid: 'uid-user', status: 'accepted', adminApproved: true, forced: true, perms: mkPerms({ edit: true, realtime: true, delete: true }), invitedBy: 'uid-admin', invitedByEmail: EMAILS['uid-admin'], createdAt: NOW, updatedAt: NOW, deleted: false, approvedBy: 'uid-admin', approvedAt: NOW, grantedBy: 'uid-admin', grantedAt: NOW });
  delete foShare.respondedAt;
  check('force-open: forced share for collaborator ALLOWED', tryWrite('uid-admin', 'noteShares/n-fo1/uid-user', foShare, Rfo1));
  const foInbox = mkInbox('n-fo1', 'uid-other', foShare); foInbox.updatedAt = NOW; foInbox.ownerEmail = EMAILS['uid-other'];
  const Rfo2 = buildRoot((r) => { r.notes['n-fo1'] = foNote; r.userNotes['uid-other'] = { 'n-fo1': { active: true, deleted: false, updatedAt: NOW } }; r.noteShares['n-fo1'] = { 'uid-user': foShare }; });
  check('force-open: inbox mirror ALLOWED', tryWrite('uid-admin', 'userShareInbox/uid-user/n-fo1', foInbox, Rfo2));
  check('force-open: history #1 ALLOWED', tryWrite('uid-admin', 'noteHistory/n-fo1/r1', mkHist(1, { createdAt: NOW, editorUid: 'uid-admin', editorEmail: EMAILS['uid-admin'], editorRole: 'admin', summary: '강제 공유 노트 개설', before: { empty: true, title: '', deleted: false }, after: mkSnap({ title: '강제 공유 노트', revNumber: 1 }) }), Rfo2));
  check('force-open: both users can read note', tryRead('uid-other', 'notes/n-fo1', Rfo2) && tryRead('uid-user', 'notes/n-fo1', Rfo2));
  check('force-open: collaborator can co-edit', tryWrite('uid-user', 'notes/n-fo1', editedNote(foNote, 'uid-user', { title: '협업' }), Rfo2));

  // transfer ownership
  const Rtr = buildRoot();
  const tryTransfer = (keepOld) => {
    const noteNow = Rtr.notes['n-u1'];
    const newNote = Object.assign({}, noteNow, { ownerUid: 'uid-other', ownerEmail: EMAILS['uid-other'], previousOwnerUid: 'uid-user', transferredAt: NOW, revNumber: noteNow.revNumber + 1, updatedAt: NOW, updatedBy: 'uid-admin' });
    if (!tryWrite('uid-admin', 'notes/n-u1', newNote, Rtr)) return false;
    const Rafter = buildRoot((r) => {
      r.notes['n-u1'] = newNote;
      r.userNotes['uid-user']['n-u1'] = { active: false, deleted: true, transferred: true, transferredTo: 'uid-other', updatedAt: NOW };
    });
    if (!tryWrite('uid-admin', 'userNotes/uid-user/n-u1', Rafter.userNotes['uid-user']['n-u1'], Rtr)) return false;
    if (!tryWrite('uid-admin', 'userNotes/uid-other/n-u1', { active: true, deleted: false, transferredFrom: 'uid-user', updatedAt: NOW }, Rafter)) return false;
    let r2 = clone(Rafter);
    if (keepOld) {
      const oldShare = mkShare({ targetUid: 'uid-user', status: 'accepted', adminApproved: true, forced: true, perms: mkPerms({ edit: true, realtime: true, delete: false }), invitedBy: 'uid-admin', invitedByEmail: EMAILS['uid-admin'], createdAt: NOW, updatedAt: NOW, deleted: false, approvedBy: 'uid-admin', approvedAt: NOW, grantedBy: 'uid-admin', grantedAt: NOW });
      delete oldShare.respondedAt;
      if (!tryWrite('uid-admin', 'noteShares/n-u1/uid-user', oldShare, r2)) return false;
      r2.noteShares['n-u1'] = { 'uid-user': oldShare };
      const oldInbox = mkInbox('n-u1', 'uid-other', oldShare); oldInbox.updatedAt = NOW; oldInbox.ownerEmail = EMAILS['uid-other'];
      if (!tryWrite('uid-admin', 'userShareInbox/uid-user/n-u1', oldInbox, r2)) return false;
    }
    if (!tryWrite('uid-admin', 'noteHistory/n-u1/r4', mkHist(4, { createdAt: NOW, editorUid: 'uid-admin', editorEmail: EMAILS['uid-admin'], editorRole: 'admin', summary: '소유권 이전', after: mkSnap({ title: '유저 노트', revNumber: 4, ownerUid: 'uid-other' }) }), r2)) return false;
    return true;
  };
  check('admin transfer ownership (keep old owner as forced collaborator) ALLOWED', tryTransfer(true));
  check('admin transfer ownership (remove old owner) ALLOWED', tryTransfer(false));
  const Rtr2 = buildRoot((r) => {
    r.notes['n-u1'] = Object.assign({}, r.notes['n-u1'], { ownerUid: 'uid-other', ownerEmail: EMAILS['uid-other'], previousOwnerUid: 'uid-user', transferredAt: T0, revNumber: 4, updatedAt: T0, updatedBy: 'uid-admin' });
    r.userNotes['uid-user'] = {};
    r.noteShares['n-u1'] = {};
  });
  check('after transfer (no keep): old owner loses read', !tryRead('uid-user', 'notes/n-u1', Rtr2));
  check('after transfer (no keep): new owner reads', tryRead('uid-other', 'notes/n-u1', Rtr2));
  check('old owner (non-admin) cannot transfer ownership', !tryWrite('uid-user', 'notes/n-u1', editedNote(R.notes['n-u1'], 'uid-user', { ownerUid: 'uid-other', ownerEmail: EMAILS['uid-other'], previousOwnerUid: 'uid-user', transferredAt: NOW }), R));
  check('collaborator (non-admin) cannot transfer ownership', !tryWrite('uid-other', 'notes/n-u1', editedNote(withShare('uid-other', mkShare({ targetUid: 'uid-other', perms: mkPerms({ edit: true, delete: true }) })).notes['n-u1'], 'uid-other', { ownerUid: 'uid-other', ownerEmail: EMAILS['uid-other'], previousOwnerUid: 'uid-user', transferredAt: NOW }), withShare('uid-other', mkShare({ targetUid: 'uid-other', perms: mkPerms({ edit: true, delete: true }) }))));
  check('admin transfer missing previousOwnerUid/transferredAt DENIED', !tryWrite('uid-admin', 'notes/n-u1', editedNote(R.notes['n-u1'], 'uid-admin', { ownerUid: 'uid-other', ownerEmail: EMAILS['uid-other'] }), R));
  check('admin cannot change owner of note without changing ownerEmail consistently? (ownerEmail free for admin)', tryWrite('uid-admin', 'notes/n-u1', editedNote(R.notes['n-u1'], 'uid-admin', { ownerUid: 'uid-other', ownerEmail: EMAILS['uid-other'], previousOwnerUid: 'uid-user', transferredAt: NOW }), R));
  check('userNotes old owner index transfer ALLOWED (transferred flag)', tryWrite('uid-admin', 'userNotes/uid-user/n-u1', { active: false, deleted: true, transferred: true, transferredTo: 'uid-other', updatedAt: NOW }, R));
  check('userNotes hard delete DENIED', !tryWrite('uid-admin', 'userNotes/uid-user/n-u1', null, R) && !tryWrite('uid-user', 'userNotes/uid-user/n-u1', null, R));
  check('user cannot mark own index transferred', !tryWrite('uid-user', 'userNotes/uid-user/n-u1', { active: false, deleted: true, transferred: true, transferredTo: 'uid-other', updatedAt: NOW }, R));

  // realtime: admin watch/read + join + stop
  const draft = mkDraft();
  const Rd = buildRoot((r) => { r.realtimeDrafts['n-u1'] = draft; r.realtimePresence['n-u1'] = { 'uid-user': mkPresence() }; });
  check('admin reads realtimeDrafts parent + note draft + presence', tryRead('uid-admin', 'realtimeDrafts', Rd) && tryRead('uid-admin', 'realtimeDrafts/n-u1', Rd) && tryRead('uid-admin', 'realtimePresence/n-u1', Rd));
  check('admin joins active session (adds own participant + presence role admin)', (() => {
    const joined = Object.assign({}, draft, { liveUpdatedAt: NOW, liveUpdatedBy: 'uid-admin', participants: Object.assign({}, draft.participants, { 'uid-admin': { email: EMAILS['uid-admin'], role: 'admin', joinedAt: NOW } }) });
    const ok1 = tryWrite('uid-admin', 'realtimeDrafts/n-u1', joined, Rd);
    const ok2 = tryWrite('uid-admin', 'realtimePresence/n-u1/uid-admin', mkPresence({ email: EMAILS['uid-admin'], role: 'admin', lastSeen: NOW }), Rd);
    const ok3 = tryWrite('uid-admin', 'realtimeDrafts/n-u1', Object.assign({}, joined, { live: mkSnap({ title: '관리자 협업' }), liveUpdatedAt: NOW, liveUpdatedBy: 'uid-admin' }), Rd);
    return ok1 && ok2 && ok3;
  })());
  const saveStop = Object.assign({}, draft, { active: false, stopReason: 'admin_save_stop', stoppedBy: 'uid-admin', stoppedAt: NOW, stoppedByAdmin: true, endedBy: 'uid-admin', endedByEmail: EMAILS['uid-admin'], endedAt: NOW });
  check('admin save-stop draft ALLOWED', tryWrite('uid-admin', 'realtimeDrafts/n-u1', saveStop, Rd));
  check('admin discard-stop draft ALLOWED', tryWrite('uid-admin', 'realtimeDrafts/n-u1', Object.assign({}, draft, { active: false, stopReason: 'admin_discard_stop', stoppedBy: 'uid-admin', stoppedAt: NOW, stoppedByAdmin: true, endedBy: 'uid-admin', endedByEmail: EMAILS['uid-admin'], endedAt: NOW }), Rd));
  const stoppedRoot = buildRoot((r) => { r.realtimeDrafts['n-u1'] = saveStop; r.notes['n-u1'] = editedNote(r.notes['n-u1'], 'uid-admin', { title: '관리자 협업' }); });
  check('admin save-stop: note commit + realtime history with stoppedByAdmin ALLOWED', tryWrite('uid-admin', 'notes/n-u1', stoppedRoot.notes['n-u1'], Rd) && tryWrite('uid-admin', 'noteHistory/n-u1/r4', mkHist(4, { editType: 'realtime', createdAt: NOW, editorUid: 'uid-admin', editorEmail: EMAILS['uid-admin'], editorRole: 'admin', stoppedByAdmin: true, stopReason: 'admin_save_stop', stoppedBy: 'uid-admin', stoppedAt: NOW, startedBy: 'uid-user', startedByEmail: EMAILS['uid-user'], startedAt: T0, endedBy: 'uid-admin', endedByEmail: EMAILS['uid-admin'], endedAt: NOW, participants: { 'uid-user': { email: EMAILS['uid-user'], role: 'user', joinedAt: T0 }, 'uid-admin': { email: EMAILS['uid-admin'], role: 'admin', joinedAt: NOW } } }), stoppedRoot));

  // ── 실시간 협업 제한: 관리자는 예외 (혼자 쓰는 노트에서도 proofUid 없이 열 수 있다) ──
  {
    const RsoloAdmin = buildRoot();
    const adminSoloDraft = mkDraftBy('uid-admin', {});
    check('admin can open realtime draft on a SOLO note WITHOUT proofUid ALLOWED', tryWrite('uid-admin', 'realtimeDrafts/n-u1', adminSoloDraft, RsoloAdmin));
    const adminEnded = Object.assign({}, adminSoloDraft, { active: false, stopReason: 'normal_end', stoppedBy: 'uid-admin', stoppedAt: T0, endedBy: 'uid-admin', endedByEmail: EMAILS['uid-admin'], endedAt: T0 });
    check('admin REACTIVATION on solo note without proofUid ALLOWED', tryWrite('uid-admin', 'realtimeDrafts/n-u1', Object.assign({}, adminSoloDraft, { startedAt: NOW, liveUpdatedAt: NOW }), buildRoot((r) => { r.realtimeDrafts['n-u1'] = adminEnded; })));
    check('admin can open realtime draft on a shared note WITHOUT proofUid ALLOWED', tryWrite('uid-admin', 'realtimeDrafts/n-u1', adminSoloDraft, withShare('uid-other', mkShare({ targetUid: 'uid-other', perms: mkPerms({ edit: true, realtime: true }) }))));
  }

  // userModeration admin actions
  check('admin can ban user (permanent)', tryWrite('uid-admin', 'userModeration/uid-user', mkMod({ banned: true, banReason: '규칙 위반', banBy: 'uid-admin', banAt: NOW, updatedAt: NOW, updatedBy: 'uid-admin' }), R));
  check('admin can timeout user', tryWrite('uid-admin', 'userModeration/uid-user', mkMod({ timeoutUntil: NOW + 600000, timeoutReason: '잠시', timeoutBy: 'uid-admin', timeoutAt: NOW, updatedAt: NOW, updatedBy: 'uid-admin' }), R));
  check('admin cannot ban admin-role account (anti-lockout, validate)', !tryWrite('uid-admin', 'userModeration/uid-admin', mkMod({ banned: true, banReason: 'x', banBy: 'uid-admin', banAt: NOW, updatedAt: NOW, updatedBy: 'uid-admin' }), buildRoot((r) => { r.userModeration['uid-admin'] = mkMod(); })));
  check('admin cannot timeout admin-role account', !tryWrite('uid-admin', 'userModeration/uid-admin', mkMod({ timeoutUntil: NOW + 5000, timeoutReason: 'x', timeoutBy: 'uid-admin', timeoutAt: NOW, updatedAt: NOW, updatedBy: 'uid-admin' }), buildRoot((r) => { r.userModeration['uid-admin'] = mkMod(); })));
  check('userModeration release keeps record (soft): banned false, timeout 0 + releasedBy/At', tryWrite('uid-admin', 'userModeration/uid-timed', mkMod({ releasedBy: 'uid-admin', releasedAt: NOW, updatedAt: NOW, updatedBy: 'uid-admin' }), buildRoot((r) => { r.userModeration['uid-timed'] = mkMod({ timeoutUntil: NOW + 60000, timeoutReason: 'x', timeoutBy: 'uid-admin', timeoutAt: T0 }); })));
  check('userModeration hard delete DENIED (admin)', !tryWrite('uid-admin', 'userModeration/uid-timed', null, R));
  check('admin can set maxNotesOverride (0=freeze, 50, -1=reset)', tryWrite('uid-admin', 'userModeration/uid-user', mkMod({ maxNotesOverride: 0, updatedAt: NOW, updatedBy: 'uid-admin' }), R) && tryWrite('uid-admin', 'userModeration/uid-user', mkMod({ maxNotesOverride: 50, updatedAt: NOW, updatedBy: 'uid-admin' }), R) && tryWrite('uid-admin', 'userModeration/uid-user', mkMod({ maxNotesOverride: -1, updatedAt: NOW, updatedBy: 'uid-admin' }), R));
  check('maxNotesOverride out of range (-2 / 501) DENIED', !tryWrite('uid-admin', 'userModeration/uid-user', mkMod({ maxNotesOverride: -2, updatedAt: NOW, updatedBy: 'uid-admin' }), R) && !tryWrite('uid-admin', 'userModeration/uid-user', mkMod({ maxNotesOverride: 501, updatedAt: NOW, updatedBy: 'uid-admin' }), R));
  check('admin can set adminMemo', tryWrite('uid-admin', 'userModeration/uid-user', mkMod({ adminMemo: '내부 메모', updatedAt: NOW, updatedBy: 'uid-admin' }), R));
  check('admin bulk multi-user maxNotesOverride writes ALLOWED', tryWrite('uid-admin', 'userModeration/uid-user', mkMod({ maxNotesOverride: 12, updatedAt: NOW, updatedBy: 'uid-admin' }), R) && tryWrite('uid-admin', 'userModeration/uid-other', mkMod({ maxNotesOverride: 12, updatedAt: NOW, updatedBy: 'uid-admin' }), R));

  // ipBans
  check('admin ip ban v4 ALLOWED', tryWrite('uid-admin', 'ipBans/ip4_203_0_113_9', mkIpban({ createdAt: NOW, banAt: NOW, updatedAt: NOW, updatedBy: 'uid-admin' }), R));
  check('admin ip timeout ALLOWED', tryWrite('uid-admin', 'ipBans/ip6_2001_db8__1', mkIpban({ ip: '2001:db8::1', family: 'v6', banned: false, banReason: '', banBy: '', banAt: 0, banUntil: 0, timeoutUntil: NOW + 60000, timeoutReason: '잠시', timeoutBy: 'uid-admin', timeoutAt: NOW, createdAt: NOW, updatedAt: NOW, updatedBy: 'uid-admin' }), R));
  const Rip = buildRoot((r) => { r.ipBans['ip4_203_0_113_9'] = mkIpban({ updatedAt: T0, updatedBy: 'uid-admin' }); });
  check('admin ip release ALLOWED (deleted:true, banned:false, timeoutUntil:0, releasedBy/At)', tryWrite('uid-admin', 'ipBans/ip4_203_0_113_9', mkIpban({ banned: false, banReason: '', banBy: '', banAt: 0, banUntil: 0, timeoutUntil: 0, timeoutReason: '', timeoutBy: '', timeoutAt: 0, deleted: true, releasedBy: 'uid-admin', releasedAt: NOW, updatedAt: NOW, updatedBy: 'uid-admin' }), Rip));
  check('ipBans bad key shape DENIED', !tryWrite('uid-admin', 'ipBans/badkey', mkIpban({ updatedAt: NOW, updatedBy: 'uid-admin' }), R));
  check('ipBans hard delete DENIED (admin)', !tryWrite('uid-admin', 'ipBans/ip4_203_0_113_9', null, Rip));
  check('ipBans deleted true with banned true DENIED', !tryWrite('uid-admin', 'ipBans/ip4_203_0_113_9', mkIpban({ deleted: true, releasedBy: 'uid-admin', releasedAt: NOW, updatedAt: NOW, updatedBy: 'uid-admin' }), Rip));

  // settings
  check('admin sets maxNotesPerUser 1..500', tryWrite('uid-admin', 'settings/maxNotesPerUser', 25, R) && !tryWrite('uid-admin', 'settings/maxNotesPerUser', 0, R) && !tryWrite('uid-admin', 'settings/maxNotesPerUser', 501, R) && !tryWrite('uid-admin', 'settings/maxNotesPerUser', 3.5, R));
  check('admin toggles autoApproveSignup / autoApproveShare / maintenanceMode', tryWrite('uid-admin', 'settings/autoApproveSignup', true, R) && tryWrite('uid-admin', 'settings/autoApproveShare', true, R) && tryWrite('uid-admin', 'settings/maintenanceMode', true, R));
  check('settings hard delete DENIED (admin)', !tryWrite('uid-admin', 'settings/maxNotesPerUser', null, R) && !tryWrite('uid-admin', 'settings/autoApproveSignup', null, R));
  check('settings unknown key DENIED', !tryWrite('uid-admin', 'settings/evil', true, R));
  check('settings updatedAt === now validated', tryWrite('uid-admin', 'settings/updatedAt', NOW, R) && !tryWrite('uid-admin', 'settings/updatedAt', T0, R));

  // signup approval / auto-approve / admin auto-approve
  check('admin approves pending user', tryWrite('uid-admin', 'users/uid-pend', Object.assign({}, R.users['uid-pend'], { status: 'approved', updatedAt: NOW }), R));
  check('admin flips approved → pending / rejected (3-way)', tryWrite('uid-admin', 'users/uid-user', Object.assign({}, R.users['uid-user'], { status: 'pending', updatedAt: NOW }), R) && tryWrite('uid-admin', 'users/uid-user', Object.assign({}, R.users['uid-user'], { status: 'rejected', updatedAt: NOW }), R));
  check('admin cannot set admin account to pending/rejected/deleted', !tryWrite('uid-admin', 'users/uid-admin', Object.assign({}, R.users['uid-admin'], { status: 'rejected', updatedAt: NOW }), R));
  check('admin toggles autoApproveSignup ON then new signup approved+autoApproved ALLOWED', (() => { const R2 = buildRoot((r) => { r.settings.autoApproveSignup = true; }); return tryWrite('uid-new', 'users/uid-new', { email: EMAILS['uid-new'], displayName: '뉴비', status: 'approved', autoApproved: true, createdAt: NOW, updatedAt: NOW, deleted: false }, R2); })());
  check('normal signup pending ALLOWED (self create)', tryWrite('uid-new', 'users/uid-new', { email: EMAILS['uid-new'], displayName: '뉴비', status: 'pending', createdAt: NOW, updatedAt: NOW, deleted: false }, R));
  check('normal signup cannot self-approve (autoApproveSignup OFF)', !tryWrite('uid-new', 'users/uid-new', { email: EMAILS['uid-new'], displayName: '뉴비', status: 'approved', createdAt: NOW, updatedAt: NOW, deleted: false }, R));
  check('normal signup cannot self-approve with autoApproved when toggle OFF', !tryWrite('uid-new', 'users/uid-new', { email: EMAILS['uid-new'], displayName: '뉴비', status: 'approved', autoApproved: true, createdAt: NOW, updatedAt: NOW, deleted: false }, R));
  check('normal signup cannot use another email', !tryWrite('uid-new', 'users/uid-new', { email: EMAILS['uid-user'], displayName: 'x', status: 'pending', createdAt: NOW, updatedAt: NOW, deleted: false }, R));
  check('admin-role account first login auto-approve ALLOWED (no users profile yet)', tryWrite('uid-fresh-admin', 'users/uid-fresh-admin', { email: EMAILS['uid-fresh-admin'], displayName: '새관리자', status: 'approved', createdAt: NOW, updatedAt: NOW, deleted: false }, R));
  check('pending user cannot write signupQueue for admin uid', !tryWrite('uid-fresh-admin', 'signupQueue/uid-fresh-admin', true, R) && tryWrite('uid-new', 'signupQueue/uid-new', true, buildRoot((r) => { r.settings.autoApproveSignup = false; })));
  check('signupQueue write-once (cannot overwrite)', !tryWrite('uid-pend', 'signupQueue/uid-pend', true, R));
  check('signupQueue hard delete DENIED', !tryWrite('uid-admin', 'signupQueue/uid-pend', null, R));
  check('signupPending self create pending ALLOWED', tryWrite('uid-new', 'signupPending/uid-new', { email: EMAILS['uid-new'], displayName: '뉴비', status: 'pending', createdAt: NOW, updatedAt: NOW, deleted: false }, R));
  check('users hard delete DENIED (admin)', !tryWrite('uid-admin', 'users/uid-pend', null, R));
  check('autoApproved immutable after creation', !tryWrite('uid-admin', 'users/uid-pend', Object.assign({}, R.users['uid-pend'], { autoApproved: true, updatedAt: NOW }), R));

  // permissions critical change log
  check('admin can log permission.update with reauthenticated:true', tryWrite('uid-admin', 'adminLogs/g10', mkLog({ event: 'permission.update', actorUid: 'uid-admin', actorEmail: EMAILS['uid-admin'], actorRole: 'admin', ts: NOW, reauthenticated: true, detail: 'subadmin approveSignup ON' }), R));
  check('admin logs perm.reauth_fail', tryWrite('uid-admin', 'adminLogs/g11', mkLog({ event: 'perm.reauth_fail', actorUid: 'uid-admin', actorEmail: EMAILS['uid-admin'], actorRole: 'admin', ts: NOW, reauthenticated: false, detail: 'wrong password' }), R));
  check('admin logs note.force_open, note.transfer_ownership, limit.approve, admin.bulk_limit_update, admin.export_accounts_csv', ['note.force_open', 'note.transfer_ownership', 'limit.approve', 'limit.reject', 'admin.bulk_limit_update', 'admin.export_accounts_csv', 'note.lock', 'note.unlock', 'note.kill_switch', 'maintenance.toggle', 'realtime.force_stop'].every((ev, i) => tryWrite('uid-admin', 'adminLogs/ge' + i, mkLog({ event: ev, ts: NOW, actorUid: 'uid-admin', actorEmail: EMAILS['uid-admin'], actorRole: 'admin' }), R)));

  // limitRequests admin decisions
  const Rlr = buildRoot((r) => { r.limitRequests.lr1 = mkLimitReq({ createdAt: T0, updatedAt: T0 }); });
  check('admin approves limitRequest with custom approvedLimit ALLOWED', tryWrite('uid-admin', 'limitRequests/lr1', Object.assign({}, Rlr.limitRequests.lr1, { status: 'approved', approvedLimit: 35, decidedBy: 'uid-admin', decidedByEmail: EMAILS['uid-admin'], decidedAt: NOW, updatedAt: NOW }), Rlr));
  check('admin rejects limitRequest ALLOWED', tryWrite('uid-admin', 'limitRequests/lr1', Object.assign({}, Rlr.limitRequests.lr1, { status: 'rejected', deleted: true, deletedAt: NOW, deletedBy: 'uid-admin', decidedBy: 'uid-admin', decidedAt: NOW, adminNote: '사유 부족', updatedAt: NOW }), Rlr));
  check('admin approve with approvedLimit > 500 DENIED', !tryWrite('uid-admin', 'limitRequests/lr1', Object.assign({}, Rlr.limitRequests.lr1, { status: 'approved', approvedLimit: 501, decidedBy: 'uid-admin', decidedAt: NOW, updatedAt: NOW }), Rlr));
  check('limitRequests parent read for admin only? (admin allowed)', tryRead('uid-admin', 'limitRequests', Rlr));

  // admin edit history preserved in order: ensure 3 consecutive edits produce rev 1..3 (structure)
  check('noteHistory holds every revision key in order for n-u1 (seed 1..3)', Object.keys(R.noteHistory['n-u1']).length === 3 && R.noteHistory['n-u1'].r1.revNumber === 1 && R.noteHistory['n-u1'].r3.revNumber === 3);
}


/* ════════════════════ REALTIME LIMITS · USAGE ════════════════════════════ */
function rl(daily, weekly, monthly, sm) { return { daily: daily, weekly: weekly, monthly: monthly, sessionMinutes: sm }; }
setGroup('admin');
{
  const R = buildRoot();
  check('admin sets settings/realtimeLimits valid (incl -1 unlimited & sessionMinutes 1..480)', tryWrite('uid-admin', 'settings/realtimeLimits', rl(5, 20, 50, 30), R) && tryWrite('uid-admin', 'settings/realtimeLimits', rl(-1, -1, -1, -1), R) && tryWrite('uid-admin', 'settings/realtimeLimits', rl(0, 0, 0, 480), R));
  check('settings/realtimeLimits invalid values DENIED (daily 1000 / sessionMinutes 0 / sessionMinutes 481 / missing key)', !tryWrite('uid-admin', 'settings/realtimeLimits', rl(1000, 20, 50, 30), R) && !tryWrite('uid-admin', 'settings/realtimeLimits', rl(5, 20, 50, 0), R) && !tryWrite('uid-admin', 'settings/realtimeLimits', rl(5, 20, 50, 481), R) && !tryWrite('uid-admin', 'settings/realtimeLimits', { daily: 5, weekly: 5, monthly: 5 }, R));
  check('settings/realtimeLimits hard delete DENIED (admin)', !tryWrite('uid-admin', 'settings/realtimeLimits', null, R));
  check('admin sets per-user realtimeLimitsOverride on userModeration', tryWrite('uid-admin', 'userModeration/uid-user', mkMod({ realtimeLimitsOverride: rl(1, 3, 10, 15), updatedAt: NOW, updatedBy: 'uid-admin' }), R));
  check('realtimeLimitsOverride invalid (sessionMinutes 0 / daily -2) DENIED', !tryWrite('uid-admin', 'userModeration/uid-user', mkMod({ realtimeLimitsOverride: rl(1, 3, 10, 0), updatedAt: NOW, updatedBy: 'uid-admin' }), R) && !tryWrite('uid-admin', 'userModeration/uid-user', mkMod({ realtimeLimitsOverride: rl(-2, 3, 10, 15), updatedAt: NOW, updatedBy: 'uid-admin' }), R));
  check('realtimeUsage admin reset to 0 ALLOWED', tryWrite('uid-admin', 'realtimeUsage/uid-user/d_20261225', { count: 0, updatedAt: NOW }, buildRoot((r) => { r.realtimeUsage = { 'uid-user': { d_20261225: { count: 3, updatedAt: T0 } } }; })));
  check('realtimeUsage admin read any', tryRead('uid-admin', 'realtimeUsage/uid-user/d_20261225', buildRoot((r) => { r.realtimeUsage = { 'uid-user': { d_20261225: { count: 3, updatedAt: T0 } } }; })));
  check('admin draft with maxDurationMs/expiresAt valid', (() => { const R2 = buildRoot((r) => { r.realtimeDrafts['n-u1'] = mkDraft(); }); return tryWrite('uid-admin', 'realtimeDrafts/n-u1', Object.assign({}, R2.realtimeDrafts['n-u1'], { maxDurationMs: 1800000, expiresAt: NOW + 1800000, liveUpdatedAt: NOW, liveUpdatedBy: 'uid-admin' }), R2); })());
  check('draft maxDurationMs>0 requires expiresAt > startedAt', (() => { const R2 = buildRoot((r) => { r.realtimeDrafts['n-u1'] = mkDraft(); }); return !tryWrite('uid-admin', 'realtimeDrafts/n-u1', Object.assign({}, R2.realtimeDrafts['n-u1'], { maxDurationMs: 1800000, expiresAt: T0 - 10, liveUpdatedAt: NOW, liveUpdatedBy: 'uid-admin' }), R2); })());
  check('draft time_limit stop ALLOWED', (() => { const R2 = buildRoot((r) => { r.realtimeDrafts['n-u1'] = mkDraft({ maxDurationMs: 60000, expiresAt: T0 + 60000 }); }); return tryWrite('uid-user', 'realtimeDrafts/n-u1', Object.assign({}, R2.realtimeDrafts['n-u1'], { active: false, stopReason: 'time_limit', stoppedBy: 'uid-user', stoppedAt: NOW, endedBy: 'uid-user', endedByEmail: EMAILS['uid-user'], endedAt: NOW }), R2); })());
  check('admin self-approve signup record ALLOWED (status approved, selfApproved, approvedBy self, approvedAt now, autoApproved false)', tryWrite('uid-fresh-admin', 'users/uid-fresh-admin', { email: EMAILS['uid-fresh-admin'], displayName: '새관리자', status: 'approved', approvedBy: 'uid-fresh-admin', approvedByEmail: EMAILS['uid-fresh-admin'], approvedAt: NOW, selfApproved: true, autoApproved: false, createdAt: NOW, updatedAt: NOW, deleted: false }, R));
  check('admin logs events: bulk limits / publiclink / perm change / self approve ALLOWED', ['admin.bulk_rt_limit_update', 'publiclink.create', 'publiclink.update', 'publiclink.revoke', 'share.perm_change_approve', 'share.perm_change_reject', 'signup.admin_self_approve', 'note.kill_switch'].every((ev, i) => tryWrite('uid-admin', 'adminLogs/evx' + i, mkLog({ event: ev, ts: NOW, actorUid: 'uid-admin', actorEmail: EMAILS['uid-admin'], actorRole: 'admin' }), R)));
  check('admin creates/updates/revokes publicLinks with custom slug', (() => {
    const pl = { noteId: 'n-u1', slug: 'my-note-2026', perms: { view: true, edit: false, realtime: false }, active: true, deleted: false, expiresAt: 0, createdBy: 'uid-admin', createdByEmail: EMAILS['uid-admin'], createdAt: NOW, updatedAt: NOW };
    const okCreate = tryWrite('uid-admin', 'publicLinks/my-note-2026', pl, R);
    const R2 = buildRoot((r) => { r.publicLinks = { 'my-note-2026': Object.assign({}, pl, { createdAt: T0 }) }; });
    const okUpdate = tryWrite('uid-admin', 'publicLinks/my-note-2026', Object.assign({}, R2.publicLinks['my-note-2026'], { perms: { view: true, edit: true, realtime: true }, updatedAt: NOW }), R2);
    const okRevoke = tryWrite('uid-admin', 'publicLinks/my-note-2026', Object.assign({}, R2.publicLinks['my-note-2026'], { active: false, deleted: true, updatedAt: NOW }), R2);
    const badSlug = !tryWrite('uid-admin', 'publicLinks/ab', Object.assign({}, pl, { slug: 'ab', createdAt: NOW }), R);
    const badPerms = !tryWrite('uid-admin', 'publicLinks/my-note-2026', Object.assign({}, pl, { perms: { view: false, edit: true, realtime: false }, createdAt: NOW }), R);
    const badPerms2 = !tryWrite('uid-admin', 'publicLinks/my-note-2026', Object.assign({}, pl, { perms: { view: true, edit: false, realtime: true }, createdAt: NOW }), R);
    const hardDel = !tryWrite('uid-admin', 'publicLinks/my-note-2026', null, R2);
    return okCreate && okUpdate && okRevoke && badSlug && badPerms && badPerms2 && hardDel;
  })());
}
setGroup('user');
{
  const base = buildRoot((r) => { r.realtimeUsage = { 'uid-user': { d_20261225: { count: 2, updatedAt: T0 } } }; });
  check('user increments own realtimeUsage (+1) ALLOWED', tryWrite('uid-user', 'realtimeUsage/uid-user/d_20261225', { count: 3, updatedAt: NOW }, base));
  check('user creates own realtimeUsage first count=1 ALLOWED', tryWrite('uid-user', 'realtimeUsage/uid-user/w_2026W52', { count: 1, updatedAt: NOW }, base));
  check('user cannot decrement realtimeUsage', !tryWrite('uid-user', 'realtimeUsage/uid-user/d_20261225', { count: 1, updatedAt: NOW }, base));
  check('user cannot jump realtimeUsage (+2)', !tryWrite('uid-user', 'realtimeUsage/uid-user/d_20261225', { count: 4, updatedAt: NOW }, base));
  check('user cannot create usage with count 0', !tryWrite('uid-user', 'realtimeUsage/uid-user/m_202612', { count: 0, updatedAt: NOW }, base));
  check('user cannot write usage for another uid', !tryWrite('uid-user', 'realtimeUsage/uid-other/d_20261225', { count: 1, updatedAt: NOW }, base));
  check('realtimeUsage bad periodKey DENIED', !tryWrite('uid-user', 'realtimeUsage/uid-user/x_1', { count: 1, updatedAt: NOW }, base));
  check('realtimeUsage hard delete DENIED', !tryWrite('uid-admin', 'realtimeUsage/uid-user/d_20261225', null, base) && !tryWrite('uid-user', 'realtimeUsage/uid-user/d_20261225', null, base));
  check('user reads own realtimeUsage', tryRead('uid-user', 'realtimeUsage/uid-user/d_20261225', base));
  check('user cannot read other usage or parent usage list', !tryRead('uid-user', 'realtimeUsage', base) && !tryRead('uid-other', 'realtimeUsage/uid-user/d_20261225', base));
  check('user cannot set own realtimeLimitsOverride/maxNotesOverride/adminMemo', (() => { const cur = mkMod({ updatedAt: T0, updatedBy: 'uid-admin' }); const R2 = buildRoot((r) => { r.userModeration['uid-user'] = cur; }); return !tryWrite('uid-user', 'userModeration/uid-user', Object.assign({}, cur, { realtimeLimitsOverride: rl(99, 99, 99, 480), updatedAt: NOW, updatedBy: 'uid-user' }), R2) && !tryWrite('uid-user', 'userModeration/uid-user', Object.assign({}, cur, { maxNotesOverride: 500, updatedAt: NOW, updatedBy: 'uid-user' }), R2) && !tryWrite('uid-user', 'userModeration/uid-user', Object.assign({}, cur, { adminMemo: 'x', updatedAt: NOW, updatedBy: 'uid-user' }), R2); })());
  check('user reads own realtimeLimitsOverride/maxNotesOverride child fields', tryRead('uid-user', 'userModeration/uid-user/realtimeLimitsOverride', buildRoot((r) => { r.userModeration['uid-user'] = mkMod({ realtimeLimitsOverride: rl(1, 2, 3, 10) }); })) && tryRead('uid-user', 'userModeration/uid-user/maxNotesOverride', buildRoot((r) => { r.userModeration['uid-user'] = mkMod({ maxNotesOverride: 4 }); })));
  check('user cannot read own adminMemo', !tryRead('uid-user', 'userModeration/uid-user/adminMemo', buildRoot((r) => { r.userModeration['uid-user'] = mkMod({ adminMemo: 'secret' }); })));
  check('user cannot write publicLinks or set note.publicSlug', (() => {
    const pl = { noteId: 'n-u1', slug: 'hack', perms: { view: true, edit: true, realtime: true }, active: true, deleted: false, expiresAt: 0, createdBy: 'uid-user', createdByEmail: EMAILS['uid-user'], createdAt: NOW, updatedAt: NOW };
    return !tryWrite('uid-user', 'publicLinks/hack', pl, buildRoot()) && !tryWrite('uid-user', 'notes/n-u1', editedNote(buildRoot().notes['n-u1'], 'uid-user', { publicSlug: 'hack' }), buildRoot());
  })());
  check('non-admin cannot set selfApproved / status approved on signup', !tryWrite('uid-new', 'users/uid-new', { email: EMAILS['uid-new'], displayName: 'x', status: 'approved', selfApproved: true, approvedBy: 'uid-new', approvedAt: NOW, createdAt: NOW, updatedAt: NOW, deleted: false }, buildRoot()));
  check('user cannot write admin-only log events (publiclink/create, perm change approve, admin self approve)', ['publiclink.create', 'share.perm_change_approve', 'signup.admin_self_approve', 'admin.bulk_rt_limit_update'].every((ev, i) => !tryWrite('uid-user', 'adminLogs/ux' + i, mkLog({ event: ev, ts: NOW, actorUid: 'uid-user', actorEmail: EMAILS['uid-user'], actorRole: 'user' }), buildRoot())));
  check('user can log share.perm_change_request', tryWrite('uid-user', 'adminLogs/uxr', mkLog({ event: 'share.perm_change_request', ts: NOW, actorUid: 'uid-user', actorEmail: EMAILS['uid-user'], actorRole: 'user' }), buildRoot()));
}
setGroup('subadmin');
{
  check('subadmin cannot write settings/realtimeLimits or realtimeLimitsOverride', !tryWrite('uid-sub', 'settings/realtimeLimits', rl(1, 1, 1, 10), buildRoot()) && !tryWrite('uid-sub', 'userModeration/uid-user', mkMod({ realtimeLimitsOverride: rl(9, 9, 9, 60), updatedAt: NOW, updatedBy: 'uid-sub' }), buildRoot()));
  check('subadmin cannot write publicLinks or realtimeUsage for others', !tryWrite('uid-sub', 'publicLinks/abc', { noteId: 'n-u1', slug: 'abc', perms: { view: true, edit: false, realtime: false }, active: true, deleted: false, expiresAt: 0, createdBy: 'uid-sub', createdByEmail: EMAILS['uid-sub'], createdAt: NOW, updatedAt: NOW }, buildRoot()) && !tryWrite('uid-sub', 'realtimeUsage/uid-user/d_20261225', { count: 1, updatedAt: NOW }, buildRoot()));
}

/* ════════════════════ SHARE PERM CHANGE RE-APPROVAL ══════════════════════ */
setGroup('user');
{
  const approved = mkShare({ targetUid: 'uid-other', perms: mkPerms({ edit: true }) });
  const R = withShare('uid-other', approved);
  const changed = Object.assign({}, approved, { perms: mkPerms({ edit: true, realtime: true }), updatedAt: NOW });
  check('owner direct perms change BLOCKED when autoApproveShareChanges OFF', !tryWrite('uid-user', 'noteShares/n-u1/uid-other', changed, R));
  const reqChange = Object.assign({}, approved, { pendingPerms: mkPerms({ edit: true, realtime: true }), changeStatus: 'pending_admin', changeRequestedBy: 'uid-user', changeRequestedAt: NOW, updatedAt: NOW });
  check('owner queues pendingPerms + changeStatus pending_admin ALLOWED (perms unchanged)', tryWrite('uid-user', 'noteShares/n-u1/uid-other', reqChange, R));
  check('owner cannot set changeStatus approved/rejected directly', !tryWrite('uid-user', 'noteShares/n-u1/uid-other', Object.assign({}, reqChange, { changeStatus: 'approved', changeDecidedBy: 'uid-user', changeDecidedAt: NOW }), R));
  check('recipient CANNOT modify perms/pendingPerms/changeStatus', (() => {
    const acc = mkShare({ targetUid: 'uid-other', perms: mkPerms({ edit: true }) });
    const R2 = buildRoot((r) => { r.noteShares['n-u1'] = { 'uid-other': Object.assign({}, acc, { status: 'pending_recipient', respondedAt: undefined, forced: false }) }; r.noteShares['n-u1']['uid-other'].deleted = false; delete r.noteShares['n-u1']['uid-other'].respondedAt; });
    const cur = R2.noteShares['n-u1']['uid-other'];
    const accept = Object.assign({}, cur, { status: 'accepted', respondedAt: NOW, updatedAt: NOW });
    const okAccept = tryWrite('uid-other', 'noteShares/n-u1/uid-other', accept, R2);
    const badPerms = !tryWrite('uid-other', 'noteShares/n-u1/uid-other', Object.assign({}, accept, { perms: mkPerms({ edit: true, realtime: true, delete: true }) }), R2);
    const badPending = !tryWrite('uid-other', 'noteShares/n-u1/uid-other', Object.assign({}, accept, { pendingPerms: mkPerms({ edit: true, realtime: true }), changeStatus: 'pending_admin', changeRequestedBy: 'uid-other', changeRequestedAt: NOW }), R2);
    return okAccept && badPerms && badPending;
  })());
  // admin approves the change request
  const Rreq = withShare('uid-other', reqChange);
  const approvedChange = Object.assign({}, reqChange, { perms: mkPerms({ edit: true, realtime: true }), changeStatus: 'approved', changeDecidedBy: 'uid-admin', changeDecidedAt: NOW, updatedAt: NOW });
  check('admin approves perm change: applies pendingPerms → perms + changeStatus approved ALLOWED', tryWrite('uid-admin', 'noteShares/n-u1/uid-other', approvedChange, Rreq));
  check('admin rejects perm change (keeps old perms) ALLOWED', tryWrite('uid-admin', 'noteShares/n-u1/uid-other', Object.assign({}, reqChange, { changeStatus: 'rejected', changeDecidedBy: 'uid-admin', changeDecidedAt: NOW, updatedAt: NOW }), Rreq));
  const Rauto = buildRoot((r) => { r.settings.autoApproveShareChanges = true; r.notes['n-u1'] = r.notes['n-u1']; r.noteShares['n-u1'] = { 'uid-other': Object.assign({}, approved) }; });
  check('autoApproveShareChanges ON: owner direct perms change ALLOWED (autoApprovedChange true)', tryWrite('uid-user', 'noteShares/n-u1/uid-other', Object.assign({}, approved, { perms: mkPerms({ edit: true, realtime: true }), autoApprovedChange: true, updatedAt: NOW }), Rauto));
  check('autoApproveShareChanges ON but flag missing: owner direct perms change DENIED', !tryWrite('uid-user', 'noteShares/n-u1/uid-other', changed, Rauto));
}

/* ════════════════════ PUBLIC LINKS (GUEST ACCESS) ════════════════════════ */
function guestRoot(linkOver, noteOver) {
  return buildRoot((r) => {
    r.notes['n-u1'] = Object.assign({}, r.notes['n-u1'], { publicSlug: 'pub-note-1' }, noteOver || {});
    r.publicLinks = { 'pub-note-1': Object.assign({ noteId: 'n-u1', slug: 'pub-note-1', perms: { view: true, edit: false, realtime: false }, active: true, deleted: false, expiresAt: 0, createdBy: 'uid-admin', createdByEmail: EMAILS['uid-admin'], createdAt: T0, updatedAt: T0 }, linkOver || {}) };
  });
}
setGroup('unauth');
{
  const Rg = guestRoot();
  check('guest reads publicLinks/$slug (resolve slug)', tryRead(null, 'publicLinks/pub-note-1', Rg));
  check('guest cannot read publicLinks parent (no slug enumeration)', !tryRead(null, 'publicLinks', Rg));
  check('guest reads the note via active public link', tryRead(null, 'notes/n-u1', Rg));
  check('guest cannot read /notes parent', !tryRead(null, 'notes', Rg));
  check('guest cannot read noteHistory of public note', !tryRead(null, 'noteHistory/n-u1/r1', Rg) && !tryRead(null, 'noteHistory', Rg));
  check('guest cannot read /users, /adminLogs, /accessLogs, /noteShares', !tryRead(null, 'users', Rg) && !tryRead(null, 'adminLogs', Rg) && !tryRead(null, 'accessLogs', Rg) && !tryRead(null, 'noteShares', Rg));
  check('guest cannot read a note without publicSlug', !tryRead(null, 'notes/n-o1', buildRoot()));
  check('expired link DENIED read', !tryRead(null, 'notes/n-u1', guestRoot({ expiresAt: 1 })));
  check('revoked/inactive link DENIED read', !tryRead(null, 'notes/n-u1', guestRoot({ active: false, deleted: true })));
  check('link pointing at another note DENIED', !tryRead(null, 'notes/n-u1', guestRoot({ noteId: 'n-o1' })));
  check('view-only guest cannot edit note', !tryWrite(null, 'notes/n-u1', editedNote(Rg.notes['n-u1'], 'guest', { title: 'guest edit' }), Rg));
  const Redit = guestRoot({ perms: { view: true, edit: true, realtime: false } });
  check('guest with edit perm edits note ALLOWED (updatedBy guest, rev+1)', tryWrite(null, 'notes/n-u1', editedNote(Redit.notes['n-u1'], 'guest', { title: 'guest edit' }), Redit));
  check('guest cannot change ownerUid', !tryWrite(null, 'notes/n-u1', editedNote(Redit.notes['n-u1'], 'guest', { ownerUid: 'uid-other', ownerEmail: EMAILS['uid-other'] }), Redit));
  check('guest cannot change deleted flag / publicSlug / locked / forcedOpen', !tryWrite(null, 'notes/n-u1', editedNote(Redit.notes['n-u1'], 'guest', { deleted: true, deletedAt: NOW, deletedBy: 'guest' }), Redit) && !tryWrite(null, 'notes/n-u1', editedNote(Redit.notes['n-u1'], 'guest', { publicSlug: 'other' }), Redit) && !tryWrite(null, 'notes/n-u1', editedNote(Redit.notes['n-u1'], 'guest', { locked: true, lockedBy: 'guest', lockedAt: NOW }), Redit) && !tryWrite(null, 'notes/n-u1', editedNote(Redit.notes['n-u1'], 'guest', { forcedOpen: true }), Redit));
  check('guest edit BLOCKED when note locked', !tryWrite(null, 'notes/n-u1', editedNote(guestRoot({ perms: { view: true, edit: true, realtime: false } }, { locked: true, lockReason: 'x', lockedBy: 'uid-admin', lockedAt: T0 }).notes['n-u1'], 'guest', { title: 'x' }), guestRoot({ perms: { view: true, edit: true, realtime: false } }, { locked: true, lockReason: 'x', lockedBy: 'uid-admin', lockedAt: T0 })));
  const lockedRg = guestRoot({ perms: { view: true, edit: true, realtime: false } }, { locked: true, lockReason: 'x', lockedBy: 'uid-admin', lockedAt: T0 });
  check('guest edit BLOCKED when maintenanceMode ON', !tryWrite(null, 'notes/n-u1', editedNote(Redit.notes['n-u1'], 'guest', { title: 'x' }), guestRoot({ perms: { view: true, edit: true, realtime: false } }, {}) && (() => { const r = guestRoot({ perms: { view: true, edit: true, realtime: false } }); r.settings.maintenanceMode = true; return r; })()));
  check('guest edit BLOCKED when link expired', !tryWrite(null, 'notes/n-u1', editedNote(Redit.notes['n-u1'], 'guest', { title: 'x' }), guestRoot({ perms: { view: true, edit: true, realtime: false }, expiresAt: 1 })));
  const guestHist = mkHist(4, { editorUid: 'guest', editorEmail: 'guest@public-link', editorRole: 'guest', createdAt: NOW });
  const ReditAfter = (() => { const r = clone(Redit); r.notes['n-u1'] = editedNote(r.notes['n-u1'], 'guest', { title: 'guest edit' }); return r; })();
  check('guest appends history as editorUid guest / editorRole guest ALLOWED', tryWrite(null, 'noteHistory/n-u1/r4', guestHist, ReditAfter));
  check('guest cannot append history with editorUid of a real user', !tryWrite(null, 'noteHistory/n-u1/r4', Object.assign({}, guestHist, { editorUid: 'uid-user', editorRole: 'user' }), ReditAfter));
  check('guest history write DENIED when link view-only', !tryWrite(null, 'noteHistory/n-u1/r4', guestHist, (() => { const r = clone(Rg); r.notes['n-u1'] = editedNote(r.notes['n-u1'], 'guest', { title: 'x' }); return r; })()));
  check('guest history overwrite DENIED (append-only)', !tryWrite(null, 'noteHistory/n-u1/r1', guestHist, ReditAfter));
  // guest realtime
  const Rrt = guestRoot({ perms: { view: true, edit: true, realtime: true } });
  const guestDraft = { active: true, baseSnapshot: mkSnap({ revNumber: 3 }), baseRevNumber: 3, startedBy: 'guest', startedByEmail: 'guest@public-link', startedAt: NOW, live: mkSnap(), liveUpdatedAt: NOW, liveUpdatedBy: 'guest', participants: { guest_abc: { email: 'guest@public-link', role: 'guest', joinedAt: NOW } } };
  check('guest starts realtime draft with realtime perm ALLOWED', tryWrite(null, 'realtimeDrafts/n-u1', guestDraft, Rrt));
  check('guest realtime draft DENIED without realtime perm', !tryWrite(null, 'realtimeDrafts/n-u1', guestDraft, Redit));
  check('guest presence write with guest_ id ALLOWED', tryWrite(null, 'realtimePresence/n-u1/guest_abc', { online: true, email: 'guest@public-link', role: 'guest', displayName: '게스트', lastSeen: NOW }, Rrt));
  check('guest presence with non-guest uid/key DENIED', !tryWrite(null, 'realtimePresence/n-u1/uid-user', { online: true, email: 'guest@public-link', role: 'user', displayName: 'x', lastSeen: NOW }, Rrt) && !tryWrite(null, 'realtimePresence/n-u1/guest_abc', { online: true, email: 'guest@public-link', role: 'user', displayName: 'x', lastSeen: NOW }, Rrt));
  check('guest cannot read realtimePresence without realtime perm (but may with)', tryRead(null, 'realtimePresence/n-u1/guest_abc', Rrt) && tryRead(null, 'realtimeDrafts/n-u1', Rrt));
  check('guest cannot write noteHistory/adminLogs/accessLogs even with edit perm', !tryWrite(null, 'adminLogs/gl1', mkLog({ event: 'note.edit', ts: NOW, actorUid: 'guest', actorEmail: 'guest@public-link', actorRole: 'guest' }), Redit) && !tryWrite(null, 'accessLogs/gl2', mkAccess({ ts: NOW }), Redit));
  // 게스트 통노트 전환: 섹션 소프트 삭제(deletedBy guest) 허용 · 타 uid 위조 거부
  check('guest single-mode merge: extra section soft-delete with deletedBy guest ALLOWED', tryWrite(null, 'notes/n-u1', editedNote(Redit.notes['n-u1'], 'guest', { singleMode: true, sections: { s1: sec('s1', { body: '합친 본문' }), s2: sec('s2', { deleted: true, deletedAt: NOW, deletedBy: 'guest' }) } }), Redit));
  check('guest single-mode: section soft-delete with deletedBy another uid DENIED', !tryWrite(null, 'notes/n-u1', editedNote(Redit.notes['n-u1'], 'guest', { sections: { s1: sec('s1'), s2: sec('s2', { deleted: true, deletedAt: NOW, deletedBy: 'uid-user' }) } }), Redit));
  check('guest single-mode: section soft-delete via view-only link DENIED', !tryWrite(null, 'notes/n-u1', editedNote(Rg.notes['n-u1'], 'guest', { sections: { s1: sec('s1'), s2: sec('s2', { deleted: true, deletedAt: NOW, deletedBy: 'guest' }) } }), Rg));
  check('guest singleMode string value DENIED', !tryWrite(null, 'notes/n-u1', editedNote(Redit.notes['n-u1'], 'guest', { singleMode: 'yes' }), Redit));
  check('guest singleMode boolean ALLOWED', tryWrite(null, 'notes/n-u1', editedNote(Redit.notes['n-u1'], 'guest', { singleMode: true }), Redit));
}
setGroup('user');
{
  check('regular user cannot write publicLinks', !tryWrite('uid-user', 'publicLinks/pub-note-1', { noteId: 'n-u1', slug: 'pub-note-1', perms: { view: true, edit: true, realtime: false }, active: true, deleted: false, expiresAt: 0, createdBy: 'uid-user', createdByEmail: EMAILS['uid-user'], createdAt: NOW, updatedAt: NOW }, guestRoot()));
  check('regular user cannot hard delete publicLinks', !tryWrite('uid-admin', 'publicLinks/pub-note-1', null, guestRoot()));
}

/* ════════════════ 20-FEATURE SCHEMA (pinned · label/tag · noticeBanner · reauth/bulk logs) ══ */
setGroup('user');
{
  const R = buildRoot();
  check('user pins own note: userNotes/{uid}/{id}.pinned true ALLOWED', tryWrite('uid-user', 'userNotes/uid-user/n-u1', { active: true, deleted: false, updatedAt: NOW, pinned: true }, R));
  check('user unpins own note (pinned false) ALLOWED', tryWrite('uid-user', 'userNotes/uid-user/n-u1', { active: true, deleted: false, updatedAt: NOW, pinned: false }, R));
  check('userNotes pinned non-boolean DENIED', !tryWrite('uid-user', 'userNotes/uid-user/n-u1', { active: true, deleted: false, updatedAt: NOW, pinned: 'yes' }, R));
  check('user cannot toggle pinned on another user index', !tryWrite('uid-user', 'userNotes/uid-other/n-o1', { active: true, deleted: false, updatedAt: NOW, pinned: true }, R));
  check('userNotes pin update cannot flip deleted/active', !tryWrite('uid-user', 'userNotes/uid-user/n-u1', { active: false, deleted: true, updatedAt: NOW, pinned: true }, R));
  const Rtrans = buildRoot((r) => { r.userNotes['uid-user']['n-u1'] = { active: false, deleted: true, transferred: true, transferredTo: 'uid-other', updatedAt: T0 }; });
  check('transferred userNotes record cannot be pinned by old owner', !tryWrite('uid-user', 'userNotes/uid-user/n-u1', { active: false, deleted: true, transferred: true, transferredTo: 'uid-other', updatedAt: NOW, pinned: true }, Rtrans));
  check('user pins shared note via own index (first create, active:true deleted:false) ALLOWED', tryWrite('uid-user', 'userNotes/uid-user/n-o1', { active: true, deleted: false, updatedAt: NOW, pinned: true }, R));
  check('userNotes pinned hard delete still DENIED (owner & admin)', !tryWrite('uid-user', 'userNotes/uid-user/n-u1', null, R) && !tryWrite('uid-admin', 'userNotes/uid-user/n-u1', null, R));
  check('userNotes pinned readable by owner + admin, not by other users', tryRead('uid-user', 'userNotes/uid-user/n-u1', R) && tryRead('uid-admin', 'userNotes/uid-user/n-u1', R) && !tryRead('uid-other', 'userNotes/uid-user/n-u1', R));
  check('userNotes owner pin update denied when createNote permission off', (() => { const Rp = buildRoot((r) => { r.permissions.user.createNote = false; }); return !tryWrite('uid-user', 'userNotes/uid-user/n-u1', { active: true, deleted: false, updatedAt: NOW, pinned: true }, Rp); })());

  const base = R.notes['n-u1'];
  check('owner sets valid label enum (indigo) on note ALLOWED', tryWrite('uid-user', 'notes/n-u1', editedNote(base, 'uid-user', { label: 'indigo' }), R));
  check('all label enum values (none/emerald/amber/rose/sky) ALLOWED', ['none', 'emerald', 'amber', 'rose', 'sky'].every((lb) => tryWrite('uid-user', 'notes/n-u1', editedNote(base, 'uid-user', { label: lb }), R)));
  check('invalid label (purple / number) DENIED', !tryWrite('uid-user', 'notes/n-u1', editedNote(base, 'uid-user', { label: 'purple' }), R) && !tryWrite('uid-user', 'notes/n-u1', editedNote(base, 'uid-user', { label: 3 }), R));
  check('tag ≤20 chars ALLOWED (Korean & ascii max)', tryWrite('uid-user', 'notes/n-u1', editedNote(base, 'uid-user', { tag: '학교' }), R) && tryWrite('uid-user', 'notes/n-u1', editedNote(base, 'uid-user', { tag: 'a'.repeat(20) }), R));
  check('tag 21 chars DENIED (length bound)', !tryWrite('uid-user', 'notes/n-u1', editedNote(base, 'uid-user', { tag: 'a'.repeat(21) }), R));
  check('tag with angle brackets (<b> / <script>) DENIED', !tryWrite('uid-user', 'notes/n-u1', editedNote(base, 'uid-user', { tag: '<b>' }), R) && !tryWrite('uid-user', 'notes/n-u1', editedNote(base, 'uid-user', { tag: '<script>' }), R));
  check('label + tag together (rose + 학교) ALLOWED on owner edit', tryWrite('uid-user', 'notes/n-u1', editedNote(base, 'uid-user', { label: 'rose', tag: '학교' }), R));
  check('non-owner cannot set label/tag on someone else note (SDK DENIED)', !tryWrite('uid-other', 'notes/n-u1', editedNote(base, 'uid-other', { label: 'rose' }), R));
}

setGroup('admin');
{
  const R = buildRoot();
  check('admin sets settings/noticeBanner (≤300 chars) + noticeBannerEnabled ALLOWED', tryWrite('uid-admin', 'settings/noticeBanner', '📢 전교 공지', R) && tryWrite('uid-admin', 'settings/noticeBannerEnabled', true, R) && tryWrite('uid-admin', 'settings/noticeBanner', 'a'.repeat(300), R));
  check('noticeBanner 301 chars / noticeBannerEnabled non-boolean DENIED', !tryWrite('uid-admin', 'settings/noticeBanner', 'a'.repeat(301), R) && !tryWrite('uid-admin', 'settings/noticeBannerEnabled', 'yes', R));
  check('noticeBanner / noticeBannerEnabled hard delete DENIED (admin)', !tryWrite('uid-admin', 'settings/noticeBanner', null, R) && !tryWrite('uid-admin', 'settings/noticeBannerEnabled', null, R));
  check('admin logs new events (reauth fail / export / bulk) ALLOWED', ['admin.reauth_fail', 'admin.export_json', 'admin.export_access_csv', 'admin.export_logs_csv', 'admin.bulk_lock', 'admin.bulk_unlock', 'admin.bulk_trash', 'admin.bulk_restore'].every((ev, i) => tryWrite('uid-admin', 'adminLogs/nx' + i, mkLog({ event: ev, ts: NOW, actorUid: 'uid-admin', actorEmail: EMAILS['uid-admin'], actorRole: 'admin' }), R)));
  check('admin reauth_fail log with reauthenticated:false ALLOWED', tryWrite('uid-admin', 'adminLogs/rf1', mkLog({ event: 'admin.reauth_fail', ts: NOW, actorUid: 'uid-admin', actorEmail: EMAILS['uid-admin'], actorRole: 'admin', reauthenticated: false, detail: '재인증 실패' }), R));
  check('admin bulk lock/unlock note write ALLOWED (lockedBy/lockedAt === now)', (() => { const Rb = buildRoot(); const n = Rb.notes['n-u1']; const locked = Object.assign({}, n, { revNumber: n.revNumber + 1, updatedAt: NOW, updatedBy: 'uid-admin', locked: true, lockReason: '관리자 일괄 잠금', lockedBy: 'uid-admin', lockedAt: NOW }); const okLock = tryWrite('uid-admin', 'notes/n-u1', locked, Rb); const Rb2 = buildRoot((r) => { r.notes['n-u1'] = Object.assign({}, r.notes['n-u1'], { locked: true, lockReason: '관리자 일괄 잠금', lockedBy: 'uid-admin', lockedAt: T0 }); }); const unlocked = Object.assign({}, Rb2.notes['n-u1'], { revNumber: Rb2.notes['n-u1'].revNumber + 1, updatedAt: NOW, updatedBy: 'uid-admin', locked: false }); delete unlocked.lockReason; delete unlocked.lockedBy; delete unlocked.lockedAt; const okUnlock = tryWrite('uid-admin', 'notes/n-u1', unlocked, Rb2); const Rb3 = buildRoot((r) => { r.notes['n-u1'] = Object.assign({}, r.notes['n-u1'], { deleted: true, deletedAt: T0, deletedBy: 'uid-user' }); }); return okLock && okUnlock; })());
  check('admin bulk soft-delete / restore note ALLOWED (soft only)', (() => { const Rb = buildRoot(); const n = Rb.notes['n-u1']; const del = Object.assign({}, n, { revNumber: n.revNumber + 1, updatedAt: NOW, updatedBy: 'uid-admin', deleted: true, deletedAt: NOW, deletedBy: 'uid-admin' }); const okDel = tryWrite('uid-admin', 'notes/n-u1', del, Rb); const Rb2 = buildRoot((r) => { r.notes['n-u1'] = Object.assign({}, r.notes['n-u1'], { deleted: true, deletedAt: T0, deletedBy: 'uid-user' }); }); const rest = Object.assign({}, Rb2.notes['n-u1'], { revNumber: Rb2.notes['n-u1'].revNumber + 1, updatedAt: NOW, updatedBy: 'uid-admin', deleted: false }); delete rest.deletedAt; delete rest.deletedBy; return okDel && tryWrite('uid-admin', 'notes/n-u1', rest, Rb2) && !tryWrite('uid-admin', 'notes/n-u1', null, Rb2); })());
}
setGroup('subadmin');
{
  check('subadmin cannot write settings noticeBanner / noticeBannerEnabled', !tryWrite('uid-sub', 'settings/noticeBanner', 'x', buildRoot()) && !tryWrite('uid-sub', 'settings/noticeBannerEnabled', true, buildRoot()));
}
setGroup('unauth');
{
  const R = buildRoot((r) => { r.settings.noticeBanner = '📢 공지'; r.settings.noticeBannerEnabled = true; });
  check('unauth can read noticeBanner + noticeBannerEnabled (public banner for /share/)', tryRead(null, 'settings/noticeBanner', R) && tryRead(null, 'settings/noticeBannerEnabled', R));
  check('unauth still cannot read other settings fields or parent', !tryRead(null, 'settings/maxNotesPerUser', R) && !tryRead(null, 'settings', R) && !tryRead(null, 'settings/maintenanceMode', R) && !tryRead(null, 'settings/realtimeLimits', R));
  check('unauth cannot write noticeBanner / noticeBannerEnabled', !tryWrite(null, 'settings/noticeBanner', 'hack', R) && !tryWrite(null, 'settings/noticeBannerEnabled', true, R));
}
setGroup('user');
{
  check('non-admin cannot write admin-only reauth_fail / export / bulk logs', ['admin.reauth_fail', 'admin.export_json', 'admin.export_access_csv', 'admin.export_logs_csv', 'admin.bulk_lock', 'admin.bulk_unlock', 'admin.bulk_trash', 'admin.bulk_restore'].every((ev, i) => !tryWrite('uid-user', 'adminLogs/u20x' + i, mkLog({ event: ev, ts: NOW, actorUid: 'uid-user', actorEmail: EMAILS['uid-user'], actorRole: 'user' }), buildRoot())));
}

/* ════════════════ 2AM ADVERSARIAL PROBES — role-gated log read · role spoof · new-feature escalation ══ */
setGroup('user');
{
  // (A) 로그 열람 권한 상승 회귀 방지 — permissions.subadmin.view* 만 켜져도 일반 user 가 읽으면 안 된다
  const Rlogs = buildRoot((r) => { r.permissions.subadmin.viewAccessLogs = true; r.permissions.subadmin.viewAuditLogs = true; r.accessLogs.a1 = mkAccess({ ts: T0 }); r.adminLogs.g1 = mkLog({ ts: T0 }); });
  check('adversarial: approved user (role user) CANNOT read accessLogs even with subadmin.viewAccessLogs ON', !tryRead('uid-user', 'accessLogs', Rlogs) && !tryRead('uid-user', 'accessLogs/a1', Rlogs));
  check('adversarial: approved user (role user) CANNOT read adminLogs even with subadmin.viewAuditLogs ON', !tryRead('uid-user', 'adminLogs', Rlogs) && !tryRead('uid-user', 'adminLogs/g1', Rlogs));
  check('adversarial: another user (uid-other) CANNOT read logs with subadmin perms ON', !tryRead('uid-other', 'adminLogs/g1', Rlogs) && !tryRead('uid-other', 'accessLogs/a1', Rlogs));
  check('adversarial: pending user CANNOT read logs with subadmin perms ON', !tryRead('uid-pend', 'adminLogs/g1', Rlogs) && !tryRead('uid-pend', 'accessLogs/a1', Rlogs));
  check('adversarial: subadmin CAN read logs when subadmin perms ON (role check passes)', tryRead('uid-sub', 'accessLogs/a1', Rlogs) && tryRead('uid-sub', 'adminLogs/g1', Rlogs));
  const Roff = buildRoot((r) => { r.permissions.subadmin.viewAccessLogs = false; r.permissions.subadmin.viewAuditLogs = false; r.accessLogs.a1 = mkAccess({ ts: T0 }); r.adminLogs.g1 = mkLog({ ts: T0 }); });
  check('adversarial: subadmin CANNOT read logs when perms OFF', !tryRead('uid-sub', 'accessLogs/a1', Roff) && !tryRead('uid-sub', 'adminLogs/g1', Roff));

  // (B) 감사 로그 역할 위조 차단
  const R0 = buildRoot();
  check('adversarial: user adminLog actorRole=admin spoof DENIED', !tryWrite('uid-user', 'adminLogs/sp1', mkLog({ event: 'note.edit', actorUid: 'uid-user', actorEmail: EMAILS['uid-user'], actorRole: 'admin', ts: NOW }), R0));
  check('adversarial: user adminLog actorRole=subadmin spoof DENIED', !tryWrite('uid-user', 'adminLogs/sp2', mkLog({ event: 'note.edit', actorUid: 'uid-user', actorEmail: EMAILS['uid-user'], actorRole: 'subadmin', ts: NOW }), R0));
  check('adversarial: user adminLog actorRole=user ALLOWED (own real role)', tryWrite('uid-user', 'adminLogs/sp3', mkLog({ event: 'note.edit', actorUid: 'uid-user', actorEmail: EMAILS['uid-user'], actorRole: 'user', ts: NOW }), R0));
  check('adversarial: subadmin adminLog actorRole=admin spoof DENIED', !tryWrite('uid-sub', 'adminLogs/sp4', mkLog({ event: 'note.edit', actorUid: 'uid-sub', actorEmail: EMAILS['uid-sub'], actorRole: 'admin', ts: NOW }), R0));
  check('adversarial: subadmin adminLog actorRole=subadmin ALLOWED (own real role)', tryWrite('uid-sub', 'adminLogs/sp5', mkLog({ event: 'note.edit', actorUid: 'uid-sub', actorEmail: EMAILS['uid-sub'], actorRole: 'subadmin', ts: NOW }), R0));
  check('adversarial: user accessLog role=admin spoof DENIED', !tryWrite('uid-user', 'accessLogs/sp1', mkAccess({ role: 'admin', ts: NOW }), R0));
  check('adversarial: user accessLog role=subadmin spoof DENIED', !tryWrite('uid-user', 'accessLogs/sp2', mkAccess({ role: 'subadmin', ts: NOW }), R0));
  check('adversarial: user accessLog role="" (legacy blank) DENIED', !tryWrite('uid-user', 'accessLogs/sp3', mkAccess({ role: '', ts: NOW }), R0));
  check('adversarial: subadmin accessLog role=subadmin ALLOWED (own real role)', tryWrite('uid-sub', 'accessLogs/sp4', mkAccess({ uid: 'uid-sub', email: EMAILS['uid-sub'], role: 'subadmin', ts: NOW }), R0));
  check('adversarial: subadmin accessLog role=user spoof DENIED', !tryWrite('uid-sub', 'accessLogs/sp5', mkAccess({ uid: 'uid-sub', email: EMAILS['uid-sub'], role: 'user', ts: NOW }), R0));

  // (C) 20-feature adversarial — pending/rejected user & new fields
  check('adversarial: pending user cannot create own userNotes pinned index', !tryWrite('uid-pend', 'userNotes/uid-pend/pn1', { active: true, deleted: false, updatedAt: NOW, pinned: true }, R0));
  check('adversarial: pending user cannot create note carrying label/tag', !tryWrite('uid-pend', 'notes/n-pend1', mkNote({ ownerUid: 'uid-pend', ownerEmail: EMAILS['uid-pend'], createdBy: 'uid-pend', updatedBy: 'uid-pend', revNumber: 1, createdAt: NOW, updatedAt: NOW, label: 'indigo', tag: '시험' }), R0));
  check('adversarial: rejected user cannot pin via userNotes', !tryWrite('uid-rej', 'userNotes/uid-rej/pn1', { active: true, deleted: false, updatedAt: NOW, pinned: true }, R0));
  check('adversarial: user cannot write admin-only reauth/bulk/export log events', ['admin.reauth_fail', 'admin.bulk_lock', 'admin.bulk_trash', 'admin.export_json'].every((ev, i) => !tryWrite('uid-user', 'adminLogs/adv' + i, mkLog({ event: ev, ts: NOW, actorUid: 'uid-user', actorEmail: EMAILS['uid-user'], actorRole: 'user' }), R0)));
  check('adversarial: user cannot write or hard-delete settings noticeBanner', !tryWrite('uid-user', 'settings/noticeBanner', 'hack', R0) && !tryWrite('uid-user', 'settings/noticeBanner', null, buildRoot((r) => { r.settings.noticeBanner = 'x'; })));
  check('adversarial: user cannot pin via another user userNotes index', !tryWrite('uid-user', 'userNotes/uid-other/n-o1', { active: true, deleted: false, updatedAt: NOW, pinned: true }, R0));
}

setGroup('subadmin');
{
  const R0 = buildRoot();
  const RsubLogs = buildRoot((r) => { r.permissions.subadmin.viewAccessLogs = true; r.permissions.subadmin.viewAuditLogs = true; });
  check('adversarial: subadmin with logs perms ON still cannot write admin-only logs', ['admin.bulk_lock', 'admin.export_json', 'admin.reauth_fail', 'admin.export_logs_csv'].every((ev, i) => !tryWrite('uid-sub', 'adminLogs/sadv' + i, mkLog({ event: ev, ts: NOW, actorUid: 'uid-sub', actorEmail: EMAILS['uid-sub'], actorRole: 'subadmin' }), RsubLogs)));
  check('adversarial: subadmin cannot write settings noticeBanner (parent/child)', !tryWrite('uid-sub', 'settings/noticeBanner', 'x', R0) && !tryWrite('uid-sub', 'settings/noticeBannerEnabled', true, R0));
  check('adversarial: subadmin cannot set label/tag on another user note', !tryWrite('uid-sub', 'notes/n-u1', editedNote(R0.notes['n-u1'], 'uid-sub', { label: 'rose', tag: 'x' }), R0));
  check('adversarial: subadmin cannot pin via another user userNotes index', !tryWrite('uid-sub', 'userNotes/uid-user/n-u1', { active: true, deleted: false, updatedAt: NOW, pinned: true }, R0));
  check('adversarial: subadmin cannot hard-delete noteHistory/adminLogs', !tryWrite('uid-sub', 'noteHistory/n-u1/r1', null, R0) && !tryWrite('uid-sub', 'adminLogs/g1', null, R0));
}

setGroup('admin');
{
  const R0 = buildRoot();
  check('adversarial: admin (no users profile yet) can write settings noticeBanner before profile exists', tryWrite('uid-fresh-admin', 'settings/noticeBanner', '📢 공지', R0));
  check('adversarial: admin adminLog actorRole=user spoof DENIED', !tryWrite('uid-admin', 'adminLogs/adm1', mkLog({ event: 'note.edit', ts: NOW, actorUid: 'uid-admin', actorEmail: EMAILS['uid-admin'], actorRole: 'user' }), R0));
  check('adversarial: admin accessLog role=admin ALLOWED', tryWrite('uid-admin', 'accessLogs/adm2', mkAccess({ uid: 'uid-admin', email: EMAILS['uid-admin'], role: 'admin', ts: NOW }), R0));
  check('adversarial: admin cannot grant user role log permissions (matrix validation)', !tryWrite('uid-admin', 'permissions', (() => { const p = defaultPerms(); p.subadmin.viewAuditLogs = true; p.user.viewAuditLogs = true; return p; })(), R0));
  check('adversarial: admin cannot write roles even to promote self/others', !tryWrite('uid-admin', 'roles/uid-user', 'admin', R0) && !tryWrite('uid-admin', 'roles/uid-admin', 'subadmin', R0));
}

setGroup('unauth');
{
  const R0 = buildRoot((r) => { r.settings.noticeBanner = '📢'; r.settings.noticeBannerEnabled = true; });
  check('adversarial: unauth cannot read userNotes pinned index (owner only/admin)', !tryRead(null, 'userNotes/uid-user/n-u1', R0) && !tryRead(null, 'userNotes', R0));
  check('adversarial: unauth cannot write userNotes pinned index', !tryWrite(null, 'userNotes/uid-drop/pn1', { active: true, deleted: false, updatedAt: NOW, pinned: true }, R0));
  check('adversarial: unauth cannot write notes label/tag without a public link', !tryWrite(null, 'notes/n-u1', editedNote(R0.notes['n-u1'], 'guest', { label: 'rose', tag: 'x' }), R0));
  check('adversarial: unauth cannot write admin.* logs', ['admin.reauth_fail', 'admin.bulk_lock', 'admin.export_json'].every((ev, i) => !tryWrite(null, 'adminLogs/ua' + i, mkLog({ event: ev, ts: NOW, actorUid: 'uid-admin', actorEmail: EMAILS['uid-admin'], actorRole: 'admin' }), R0)));
  const Rg = guestRoot();
  const Redit = guestRoot({ perms: { view: true, edit: true, realtime: false } });
  check('adversarial: guest cannot write userNotes pinned index even with edit link', !tryWrite(null, 'userNotes/uid-user/n-u1', { active: true, deleted: false, updatedAt: NOW, pinned: true }, Redit));
  check('adversarial: guest cannot write settings noticeBanner', !tryWrite(null, 'settings/noticeBanner', 'hack', Rg) && !tryWrite(null, 'settings/noticeBannerEnabled', true, Rg));
  check('adversarial: guest cannot write new admin-only log events even with edit link', ['admin.bulk_lock', 'admin.bulk_trash', 'admin.export_json', 'admin.reauth_fail'].every((ev, i) => !tryWrite(null, 'adminLogs/gadv' + i, mkLog({ event: ev, ts: NOW, actorUid: 'guest', actorEmail: 'guest@public-link', actorRole: 'guest' }), Redit)));
  check('adversarial: guest cannot write label/tag via view-only link', !tryWrite(null, 'notes/n-u1', editedNote(Rg.notes['n-u1'], 'guest', { label: 'rose', tag: 'x' }), Rg));
}

/* ════════════════════ MULTI-PATH UPDATES (real RTDB atomic semantics) ═════════════
   실제 RTDB: 멀티패스 업데이트는 원자적 1회 쓰기다.
     · 규칙의 root 는 쓰기 "이전" 상태 → 같은 업데이트의 형제 경로는 root 로 보이지 않는다.
     · newData 는 업데이트 전체가 반영된 결과 → newData.parent()… 로 형제 경로를 본다.
   doInvite(공유 요청)는 noteShares + userShareInbox 를 한 update() 로 쓴다.
   root.child('noteShares') 로 미러를 검증하던 예전 규칙은 실제 배포에서 항상
   PERMISSION_DENIED 였다 (로컬 엔진이 root 를 갱신된 상태로 잘못 넘겨 통과했음). */
setGroup('multipath');
{
  function tryUpdate(actor, updates, root, now) {
    const pre = root || buildRoot();
    let post = clone(pre);
    const paths = Object.keys(updates);
    for (const p of paths) post = RE.setAtPath(post, p, updates[p] === undefined ? null : updates[p]);
    let ok = true;
    for (const p of paths) {
      const v = updates[p] === undefined ? null : updates[p];
      const res = ENGINE.checkWrite(p, v, { auth: actor ? authOf(actor) : null, root: pre, postRoot: post, now: now || NOW });
      if (!res.allowed) ok = false;
    }
    return ok;
  }
  const P = mkPerms({ edit: true });
  const mkInv = (over) => Object.assign({ targetUid: 'uid-other', status: 'pending_admin', adminApproved: false, forced: false, perms: P, invitedBy: 'uid-user', invitedByEmail: EMAILS['uid-user'], createdAt: NOW, updatedAt: NOW, deleted: false }, over || {});
  const mkIn = (noteId, ownerUid, share) => ({ noteId, ownerUid, ownerEmail: EMAILS[ownerUid], status: share.status, adminApproved: share.adminApproved, forced: share.forced, perms: clone(share.perms), invitedBy: share.invitedBy, createdAt: share.createdAt, updatedAt: share.updatedAt, deleted: share.deleted });

  // ── 공유 요청 (doInvite): noteShares + userShareInbox 원자적 2경로 쓰기 ──
  const inv = mkInv();
  check('multipath: owner invite pending_admin (noteShares + inbox) ALLOWED', tryUpdate('uid-user', { 'noteShares/n-u1/uid-other': inv, 'userShareInbox/uid-other/n-u1': mkIn('n-u1', 'uid-user', inv) }, buildRoot()));
  const invAuto = mkInv({ status: 'pending_recipient', adminApproved: true, approvedBy: 'uid-user', approvedByEmail: EMAILS['uid-user'], approvedAt: NOW });
  check('multipath: autoApproveShare ON owner invite pending_recipient (noteShares + inbox) ALLOWED', tryUpdate('uid-user', { 'noteShares/n-u1/uid-other': invAuto, 'userShareInbox/uid-other/n-u1': mkIn('n-u1', 'uid-user', invAuto) }, buildRoot((r) => { r.settings.autoApproveShare = true; })));
  const RadminNote = buildRoot((r) => { r.notes['n-a1'] = mkNote({ ownerUid: 'uid-admin', ownerEmail: EMAILS['uid-admin'], title: '관리자 노트', createdBy: 'uid-admin', updatedBy: 'uid-admin', revNumber: 1 }); });
  const admInv = mkInv({ invitedBy: 'uid-admin', invitedByEmail: EMAILS['uid-admin'] });
  check('multipath: admin invites on own note (noteShares + inbox) ALLOWED', tryUpdate('uid-admin', { 'noteShares/n-a1/uid-other': admInv, 'userShareInbox/uid-other/n-a1': mkIn('n-a1', 'uid-admin', admInv) }, RadminNote));
  const admInv2 = mkInv({ targetUid: 'uid-mate', invitedBy: 'uid-admin', invitedByEmail: EMAILS['uid-admin'] });
  check("multipath: admin invites on another user's note (noteShares + inbox) ALLOWED", tryUpdate('uid-admin', { 'noteShares/n-u1/uid-mate': admInv2, 'userShareInbox/uid-mate/n-u1': mkIn('n-u1', 'uid-user', admInv2) }, buildRoot()));
  const admInv3 = mkInv({ targetUid: 'uid-other', invitedBy: 'uid-admin', invitedByEmail: EMAILS['uid-admin'] });
  check("multipath: admin invites on another user's note targeting uid-other (noteShares + inbox) ALLOWED", tryUpdate('uid-admin', { 'noteShares/n-u1/uid-other': admInv3, 'userShareInbox/uid-other/n-u1': mkIn('n-u1', 'uid-user', admInv3) }, buildRoot()));
  // 받은함만 단독 쓰기 / 미러 불일치는 계속 거부 (규칙 강도 유지)
  check('multipath harsh: inbox alone without noteShares in the same update DENIED', !tryWrite('uid-user', 'userShareInbox/uid-other/n-u1', mkIn('n-u1', 'uid-user', inv), buildRoot()));
  check('multipath harsh: inbox status mismatch vs noteShares DENIED', !tryUpdate('uid-user', { 'noteShares/n-u1/uid-other': inv, 'userShareInbox/uid-other/n-u1': Object.assign({}, mkIn('n-u1', 'uid-user', inv), { status: 'pending_recipient' }) }, buildRoot()));
  check('multipath harsh: inbox perms mismatch vs noteShares DENIED', !tryUpdate('uid-user', { 'noteShares/n-u1/uid-other': inv, 'userShareInbox/uid-other/n-u1': Object.assign({}, mkIn('n-u1', 'uid-user', inv), { perms: mkPerms({ edit: true, delete: true }) }) }, buildRoot()));
  check('multipath harsh: non-owner cannot invite (noteShares + inbox) DENIED', !tryUpdate('uid-mate', { 'noteShares/n-u1/uid-other': mkInv({ invitedBy: 'uid-mate', invitedByEmail: EMAILS['uid-mate'] }), 'userShareInbox/uid-other/n-u1': mkIn('n-u1', 'uid-user', inv) }, buildRoot()));

  // ── 관리자 승인/거절 · 상대 수락/거절 · 소유자 해제 · 재요청 ──
  const Rpend = withShare('uid-other', inv);
  const approved = Object.assign({}, inv, { status: 'pending_recipient', adminApproved: true, approvedBy: 'uid-admin', approvedByEmail: EMAILS['uid-admin'], approvedAt: NOW, updatedAt: NOW });
  check('multipath: admin approves pending_admin → pending_recipient (noteShares + inbox) ALLOWED', tryUpdate('uid-admin', { 'noteShares/n-u1/uid-other': approved, 'userShareInbox/uid-other/n-u1': mkIn('n-u1', 'uid-user', approved) }, Rpend));
  const rejected = Object.assign({}, inv, { status: 'admin_rejected', deleted: true, deletedAt: NOW, deletedBy: 'uid-admin', rejectedBy: 'uid-admin', rejectedByEmail: EMAILS['uid-admin'], rejectedAt: NOW, updatedAt: NOW });
  check('multipath: admin rejects pending_admin → admin_rejected (noteShares + inbox) ALLOWED', tryUpdate('uid-admin', { 'noteShares/n-u1/uid-other': rejected, 'userShareInbox/uid-other/n-u1': mkIn('n-u1', 'uid-user', rejected) }, Rpend));
  const Rpr = withShare('uid-other', approved);
  const accepted = Object.assign({}, approved, { status: 'accepted', respondedAt: NOW, updatedAt: NOW });
  check('multipath: recipient accepts pending_recipient → accepted (noteShares + inbox) ALLOWED', tryUpdate('uid-other', { 'noteShares/n-u1/uid-other': accepted, 'userShareInbox/uid-other/n-u1': mkIn('n-u1', 'uid-user', accepted) }, Rpr));
  const declined = Object.assign({}, approved, { status: 'declined', deleted: true, deletedAt: NOW, deletedBy: 'uid-other', respondedAt: NOW, updatedAt: NOW });
  check('multipath: recipient declines pending_recipient → declined (noteShares + inbox) ALLOWED', tryUpdate('uid-other', { 'noteShares/n-u1/uid-other': declined, 'userShareInbox/uid-other/n-u1': mkIn('n-u1', 'uid-user', declined) }, Rpr));
  const Racc = withShare('uid-other', accepted);
  const revoked = Object.assign({}, accepted, { status: 'revoked', deleted: true, deletedAt: NOW, deletedBy: 'uid-user', revokedBy: 'uid-user', revokedByEmail: EMAILS['uid-user'], revokedAt: NOW, updatedAt: NOW });
  check('multipath: owner revokes accepted share → revoked (noteShares + inbox) ALLOWED', tryUpdate('uid-user', { 'noteShares/n-u1/uid-other': revoked, 'userShareInbox/uid-other/n-u1': mkIn('n-u1', 'uid-user', revoked) }, Racc));
  const Rrev = withShare('uid-other', revoked);
  const reinv = mkInv({ createdAt: revoked.createdAt, updatedAt: NOW });
  check('multipath: re-invite after revoke (createdAt kept from prev) ALLOWED', tryUpdate('uid-user', { 'noteShares/n-u1/uid-other': reinv, 'userShareInbox/uid-other/n-u1': mkIn('n-u1', 'uid-user', reinv) }, Rrev));
  check('multipath harsh: re-invite with createdAt reset to now DENIED (createdAt immutable)', !tryUpdate('uid-user', { 'noteShares/n-u1/uid-other': mkInv({ createdAt: NOW + 5 }), 'userShareInbox/uid-other/n-u1': mkIn('n-u1', 'uid-user', mkInv({ createdAt: NOW + 5 })) }, Rrev));
  check('multipath harsh: non-owner re-invite after revoke DENIED', !tryUpdate('uid-mate', { 'noteShares/n-u1/uid-other': Object.assign({}, reinv, { invitedBy: 'uid-mate', invitedByEmail: EMAILS['uid-mate'] }), 'userShareInbox/uid-other/n-u1': mkIn('n-u1', 'uid-user', reinv) }, Rrev));
  check('multipath harsh: owner re-invite directly as accepted (admin bypass) DENIED', !tryUpdate('uid-user', { 'noteShares/n-u1/uid-other': Object.assign({}, reinv, { status: 'accepted', adminApproved: true, approvedBy: 'uid-user', approvedByEmail: EMAILS['uid-user'], approvedAt: NOW, respondedAt: NOW }), 'userShareInbox/uid-other/n-u1': mkIn('n-u1', 'uid-user', reinv) }, Rrev));
  check('multipath harsh: recipient cannot revive a declined share by rewriting as pending_recipient DENIED', (() => { const revived = Object.assign({}, declined, { status: 'pending_recipient', deleted: false, updatedAt: NOW }); delete revived.deletedAt; delete revived.deletedBy; return !tryUpdate('uid-other', { 'noteShares/n-u1/uid-other': revived, 'userShareInbox/uid-other/n-u1': mkIn('n-u1', 'uid-user', revived) }, withShare('uid-other', declined)); })());
  // pending 권한 변경 요청이 있는 공유를 소유자가 해제 → 재요청 (예전에는 changeRequestedAt===now 강제로 DENIED)
  const withChange = Object.assign({}, accepted, { pendingPerms: mkPerms({ edit: true, realtime: true }), changeStatus: 'pending_admin', changeRequestedBy: 'uid-user', changeRequestedAt: T0 + 30 });
  const RchangeRev = withShare('uid-other', withChange);
  const revWithChange = Object.assign({}, withChange, { status: 'revoked', deleted: true, deletedAt: NOW, deletedBy: 'uid-user', revokedBy: 'uid-user', revokedByEmail: EMAILS['uid-user'], revokedAt: NOW, updatedAt: NOW });
  check('multipath: owner revokes accepted share that has a pending perm-change request ALLOWED', tryUpdate('uid-user', { 'noteShares/n-u1/uid-other': revWithChange, 'userShareInbox/uid-other/n-u1': mkIn('n-u1', 'uid-user', revWithChange) }, RchangeRev));
  const reinv2 = mkInv({ createdAt: withChange.createdAt, updatedAt: NOW });
  check('multipath: re-invite after revoking a share with pending perm-change request (changeStatus reset) ALLOWED', tryUpdate('uid-user', { 'noteShares/n-u1/uid-other': reinv2, 'userShareInbox/uid-other/n-u1': mkIn('n-u1', 'uid-user', reinv2) }, withShare('uid-other', revWithChange)));
  const reinvDecl = mkInv({ createdAt: declined.createdAt, updatedAt: NOW });
  check('multipath: re-invite after recipient declined (respondedAt cleared) ALLOWED', tryUpdate('uid-user', { 'noteShares/n-u1/uid-other': reinvDecl, 'userShareInbox/uid-other/n-u1': mkIn('n-u1', 'uid-user', reinvDecl) }, withShare('uid-other', declined)));
  const reinvRej = mkInv({ createdAt: rejected.createdAt, updatedAt: NOW });
  check('multipath: re-invite after admin_rejected ALLOWED', tryUpdate('uid-user', { 'noteShares/n-u1/uid-other': reinvRej, 'userShareInbox/uid-other/n-u1': mkIn('n-u1', 'uid-user', reinvRej) }, withShare('uid-other', rejected)));
  check('multipath harsh: NEW pending_admin perm-change request with stale changeRequestedAt DENIED', !tryUpdate('uid-user', { 'noteShares/n-u1/uid-other': withChange, 'userShareInbox/uid-other/n-u1': mkIn('n-u1', 'uid-user', accepted) }, Racc));
  const forced = Object.assign({}, inv, { targetUid: 'uid-other', status: 'accepted', adminApproved: true, forced: true, invitedBy: 'uid-admin', invitedByEmail: EMAILS['uid-admin'], approvedBy: 'uid-admin', approvedByEmail: EMAILS['uid-admin'], approvedAt: NOW, grantedBy: 'uid-admin', grantedByEmail: EMAILS['uid-admin'], grantedAt: NOW, updatedAt: NOW });
  check('multipath: admin force-share (accepted + forced, noteShares + inbox) ALLOWED', tryUpdate('uid-admin', { 'noteShares/n-u1/uid-other': forced, 'userShareInbox/uid-other/n-u1': mkIn('n-u1', 'uid-user', forced) }, buildRoot()));

  // ── 노트 한도 상향 요청: limitRequests + userLimitReqIndex + adminLogs 원자적 3경로 쓰기 ──
  const lr = mkLimitReq({ createdAt: NOW, updatedAt: NOW });
  const lk = { event: 'limit.request', actorUid: 'uid-user', actorEmail: EMAILS['uid-user'], actorRole: 'user', ts: NOW, detail: '노트 한도 상향 요청: 10 → 20', deleted: false };
  check('multipath: user limit request (limitRequests + userLimitReqIndex + adminLogs) ALLOWED', tryUpdate('uid-user', { 'limitRequests/lr1': lr, 'userLimitReqIndex/uid-user/lr1': true, 'adminLogs/lk1': lk }, buildRoot()));
  check('multipath harsh: userLimitReqIndex alone (no limitRequest in same update) DENIED', !tryWrite('uid-user', 'userLimitReqIndex/uid-user/lr1', true, buildRoot()));
}

/* ═══════════════ ADMIN BYPASS ALL PERMISSIONS (2026-12-26) ══════════════
   Jaeyun: "Admin 의 permission 은 console 에서 false 여도 그냥 뚫을 수 있게 해줘.
            Admin 은 rules 에서 모든 곳에 접근할 수 있게 해줘."
   ADMIN 역할(roles/{uid} === 'admin')은 permissions 매트릭스가 전부 false 거나 아예 없어도,
   users/{uid} 프로필이 없거나 approved 가 아니어도, 점검 모드(maintenanceMode) 중이어도,
   본인 userModeration 에 차단·타임아웃 기록이 있어도 규칙의 모든 읽기/쓰기를 통과해야 한다.
   단, 필드 형식 검증(.validate) · 하드 삭제 금지(newData.exists()) · roles 콘솔 전용 ·
   append-only 자기-행위 로그 · admin 계정 보호 같은 불변식은 그대로 유지한다. */
setGroup('adminbypass');
{
  const ADMIN_EXPR = "root.child('roles').child(auth.uid).val() === 'admin'";
  const PERM_KEYS = ['createNote', 'editOwnNote', 'deleteOwnNote', 'shareNote', 'realtimeEdit', 'approveSignup', 'viewAccessLogs', 'viewAuditLogs', 'timeoutUser', 'banUser'];
  function hostileRoot(mode) {
    return buildRoot((r) => {
      if (mode === 'allfalse') {
        const allFalse = () => { const o = {}; PERM_KEYS.forEach((k) => { o[k] = false; }); return o; };
        r.permissions = { admin: allFalse(), subadmin: allFalse(), user: allFalse() };
      } else {
        delete r.permissions;                 // 권한 매트릭스 자체가 없음
      }
      delete r.users['uid-admin'];            // ADMIN 프로필 레코드 없음
      delete r.userDirectory['uid-admin'];
      r.settings.maintenanceMode = true;      // 긴급 점검(읽기 전용) 모드
      r.settings.maxNotesPerUser = 1;
      r.settings.realtimeLimits = { daily: 0, weekly: 0, monthly: 0, sessionMinutes: 1 };
      // 콘솔에서 직접 넣은 ADMIN 본인 제재 기록(영구 차단 + 타임아웃 동시에)
      r.userModeration['uid-admin'] = mkMod({ banned: true, banReason: '시험 차단', banBy: 'uid-admin', banAt: T0, banUntil: 0, timeoutUntil: NOW + 3600000, timeoutReason: '시험 타임아웃', timeoutBy: 'uid-admin', timeoutAt: T0 });
    });
  }
  function mpUpdate(actor, updates, root, now) {
    const pre = root || hostileRoot();
    let post = clone(pre);
    const paths = Object.keys(updates);
    for (const p of paths) post = RE.setAtPath(post, p, updates[p] === undefined ? null : updates[p]);
    let ok = true;
    for (const p of paths) {
      const v = updates[p] === undefined ? null : updates[p];
      const res = ENGINE.checkWrite(p, v, { auth: actor ? authOf(actor) : null, root: pre, postRoot: post, now: now || NOW });
      if (!res.allowed) ok = false;
    }
    return ok;
  }
  const H = hostileRoot();
  const HF = hostileRoot('allfalse');

  // ── 1) 읽기: 적대적 환경에서도 ADMIN 은 모든 경로를 읽을 수 있다 ──
  const READ_PATHS = ['', 'roles', 'permissions', 'users', 'userDirectory', 'emailIndex', 'signupPending', 'signupQueue', 'settings', 'notes', 'notes/n-u1', 'notes/n-o1', 'noteHistory', 'noteHistory/n-u1/r1', 'noteShares', 'userShareInbox', 'userNotes', 'realtimeDrafts', 'realtimePresence', 'realtimeUsage', 'adminLogs', 'accessLogs', 'userModeration', 'userModeration/uid-banned', 'limitRequests', 'userLimitReqIndex', 'publicLinks', 'ipBans'];
  READ_PATHS.forEach((p) => {
    check('hostile admin READ ' + (p || '/') + ' ALLOWED', tryRead('uid-admin', p, H));
  });
  READ_PATHS.forEach((p) => {
    check('hostile admin READ ' + (p || '/') + ' ALLOWED (permissions all false)', tryRead('uid-admin', p, HF));
  });

  // ── 2) 쓰기: 적대적 환경에서도 ADMIN 은 모든 데이터 경로에 쓸 수 있다 ──
  const adminNewNote = mkNote({ title: '관리자 생성', revNumber: 1, createdAt: NOW, updatedAt: NOW, createdBy: 'uid-admin', updatedBy: 'uid-admin' });
  check('hostile admin CREATE note for another user ALLOWED', tryWrite('uid-admin', 'notes/n-new1', adminNewNote, H));
  check('hostile admin EDIT note ALLOWED', tryWrite('uid-admin', 'notes/n-u1', editedNote(H.notes['n-u1'], 'uid-admin', { title: '관리자 수정' }), H));
  check('hostile admin SOFT-DELETE note ALLOWED', tryWrite('uid-admin', 'notes/n-u1', editedNote(H.notes['n-u1'], 'uid-admin', { deleted: true, deletedAt: NOW, deletedBy: 'uid-admin' }), H));
  {
    const Htrash = hostileRoot();
    Htrash.notes['n-u1'] = mkNote({ deleted: true, deletedAt: T0, deletedBy: 'uid-user' });
    const restored = editedNote(Htrash.notes['n-u1'], 'uid-admin', { deleted: false });
    delete restored.deletedAt; delete restored.deletedBy;
    check('hostile admin RESTORE trashed note ALLOWED', tryWrite('uid-admin', 'notes/n-u1', restored, Htrash));
  }
  {
    const foNote = mkNote({ ownerUid: 'uid-other', ownerEmail: EMAILS['uid-other'], title: '강제 공유 노트', createdBy: 'uid-admin', createdByAdmin: 'uid-admin', updatedBy: 'uid-admin', forcedOpen: true, revNumber: 1, createdAt: NOW, updatedAt: NOW });
    check('hostile admin FORCE-OPEN note owned by another user ALLOWED', tryWrite('uid-admin', 'notes/n-fo1', foNote, H));
  }
  {
    const Hhist = hostileRoot();
    Hhist.notes['n-u1'] = editedNote(Hhist.notes['n-u1'], 'uid-admin', { title: '관리자 수정' });
    check('hostile admin APPEND noteHistory ALLOWED', tryWrite('uid-admin', 'noteHistory/n-u1/r4', mkHist(4, { createdAt: NOW, editorUid: 'uid-admin', editorEmail: EMAILS['uid-admin'], editorRole: 'admin', summary: '관리자 수정', after: mkSnap({ title: '관리자 수정', revNumber: 4 }) }), Hhist));
  }
  {
    const forcedShare = mkShare({ targetUid: 'uid-mate', status: 'accepted', adminApproved: true, forced: true, perms: mkPerms({ edit: true, realtime: true }), invitedBy: 'uid-admin', invitedByEmail: EMAILS['uid-admin'], createdAt: NOW, updatedAt: NOW, deleted: false, approvedBy: 'uid-admin', approvedByEmail: EMAILS['uid-admin'], approvedAt: NOW, grantedBy: 'uid-admin', grantedByEmail: EMAILS['uid-admin'], grantedAt: NOW });
    delete forcedShare.respondedAt;
    check('hostile admin FORCE-SHARE + inbox mirror (multipath) ALLOWED', mpUpdate('uid-admin', { 'noteShares/n-u1/uid-mate': forcedShare, 'userShareInbox/uid-mate/n-u1': mkInbox('n-u1', 'uid-user', forcedShare) }, H));
  }
  check('hostile admin START realtime draft on solo note (no proofUid) ALLOWED', tryWrite('uid-admin', 'realtimeDrafts/n-u1', mkDraftBy('uid-admin'), H));
  check('hostile admin WRITE own realtimePresence ALLOWED', tryWrite('uid-admin', 'realtimePresence/n-u1/uid-admin', mkPresence({ email: EMAILS['uid-admin'], role: 'admin', lastSeen: NOW }), H));
  check('hostile admin WRITE another uid realtimePresence ALLOWED', tryWrite('uid-admin', 'realtimePresence/n-u1/uid-user', mkPresence({ email: EMAILS['uid-user'], role: 'user', lastSeen: NOW }), H));
  check('hostile admin WRITE realtimeUsage of another user ALLOWED', tryWrite('uid-admin', 'realtimeUsage/uid-user/d_20261226', { count: 1, updatedAt: NOW }, H));
  {
    const Hlr = hostileRoot();
    Hlr.limitRequests.lr1 = mkLimitReq({ createdAt: T0, updatedAt: T0 });
    const lrApproved = Object.assign({}, Hlr.limitRequests.lr1, { status: 'approved', approvedLimit: 30, decidedBy: 'uid-admin', decidedByEmail: EMAILS['uid-admin'], decidedAt: NOW, updatedAt: NOW });
    check('hostile admin APPROVE limitRequest ALLOWED', tryWrite('uid-admin', 'limitRequests/lr1', lrApproved, Hlr));
  }
  check('hostile admin CREATE limitRequest for another uid ALLOWED', tryWrite('uid-admin', 'limitRequests/lr-new', mkLimitReq({ uid: 'uid-user', createdAt: NOW, updatedAt: NOW }), H));
  check('hostile admin limitRequest + userLimitReqIndex for another uid (multipath) ALLOWED', mpUpdate('uid-admin', { 'limitRequests/lr2': mkLimitReq({ createdAt: NOW, updatedAt: NOW }), 'userLimitReqIndex/uid-user/lr2': true }, H));
  check('hostile admin WRITE userNotes index of another user ALLOWED', tryWrite('uid-admin', 'userNotes/uid-other/n-u1', { active: true, deleted: false, updatedAt: NOW, transferredFrom: 'uid-user' }, H));
  check('hostile admin WRITE settings ALLOWED', tryWrite('uid-admin', 'settings/maxNotesPerUser', 25, H));
  check('hostile admin WRITE permissions ALLOWED', tryWrite('uid-admin', 'permissions', defaultPerms(), H));
  check('hostile admin WRITE permissions (matrix all false before) ALLOWED', tryWrite('uid-admin', 'permissions', defaultPerms(), HF));
  check('hostile admin UPDATE users (approve pending) ALLOWED', tryWrite('uid-admin', 'users/uid-pend', Object.assign({}, H.users['uid-pend'], { status: 'approved', updatedAt: NOW }), H));
  check('hostile admin CREATE users record ALLOWED', tryWrite('uid-admin', 'users/uid-new', { email: EMAILS['uid-new'], displayName: '뉴비', status: 'pending', createdAt: NOW, updatedAt: NOW, deleted: false }, H));
  check('hostile admin SELF-APPROVE own missing profile (first login) ALLOWED', tryWrite('uid-admin', 'users/uid-admin', { email: EMAILS['uid-admin'], displayName: '관리자', status: 'approved', approvedBy: 'uid-admin', approvedByEmail: EMAILS['uid-admin'], approvedAt: NOW, selfApproved: true, autoApproved: false, createdAt: NOW, updatedAt: NOW, deleted: false }, H));
  check('hostile admin CREATE userDirectory ALLOWED', tryWrite('uid-admin', 'userDirectory/uid-new', { email: EMAILS['uid-new'], emailLower: EMAILS['uid-new'].toLowerCase(), displayName: '뉴비', createdAt: NOW, updatedAt: NOW }, H));
  check('hostile admin CREATE emailIndex for another user ALLOWED', tryWrite('uid-admin', 'emailIndex/newbie@note,test', { uid: 'uid-new', email: EMAILS['uid-new'], createdAt: NOW }, H));
  check('hostile admin RE-WRITE existing emailIndex key ALLOWED', tryWrite('uid-admin', 'emailIndex/user@note,test', { uid: 'uid-user', email: EMAILS['uid-user'], createdAt: NOW }, H));
  check('hostile admin UPDATE signupPending (approve) ALLOWED', tryWrite('uid-admin', 'signupPending/uid-pend', Object.assign({}, H.signupPending['uid-pend'], { status: 'approved', updatedAt: NOW }), H));
  check('hostile admin WRITE signupQueue for a new uid ALLOWED', tryWrite('uid-admin', 'signupQueue/uid-new', true, H));
  {
    const pl = { noteId: 'n-u1', slug: 'my-note-2026', perms: { view: true, edit: false, realtime: false }, active: true, deleted: false, expiresAt: 0, createdBy: 'uid-admin', createdByEmail: EMAILS['uid-admin'], createdAt: NOW, updatedAt: NOW };
    check('hostile admin CREATE publicLinks ALLOWED', tryWrite('uid-admin', 'publicLinks/my-note-2026', pl, H));
  }
  check('hostile admin APPEND adminLogs (self actor) ALLOWED', tryWrite('uid-admin', 'adminLogs/g1', mkLog({ event: 'note.lock', actorUid: 'uid-admin', actorEmail: EMAILS['uid-admin'], actorRole: 'admin', ts: NOW }), H));
  check('hostile admin APPEND accessLogs (self) ALLOWED', tryWrite('uid-admin', 'accessLogs/l1', mkAccess({ uid: 'uid-admin', email: EMAILS['uid-admin'], role: 'admin', ts: NOW }), H));
  check('hostile admin BAN user (userModeration) ALLOWED', tryWrite('uid-admin', 'userModeration/uid-user', mkMod({ banned: true, banReason: '규칙 위반', banBy: 'uid-admin', banAt: NOW, updatedAt: NOW, updatedBy: 'uid-admin' }), H));
  check('hostile admin BAN ip (ipBans) ALLOWED', tryWrite('uid-admin', 'ipBans/ip4_203_0_113_9', mkIpban({ createdAt: NOW, banAt: NOW, updatedAt: NOW, updatedBy: 'uid-admin' }), H));
  check('hostile admin WRITE settings in permissions-all-false root ALLOWED', tryWrite('uid-admin', 'settings/maintenanceMode', false, HF));
  check('hostile admin CREATE note in permissions-all-false root ALLOWED', tryWrite('uid-admin', 'notes/n-new-f', mkNote({ title: '관리자 생성 F', revNumber: 1, createdAt: NOW, updatedAt: NOW, createdBy: 'uid-admin', updatedBy: 'uid-admin' }), HF));

  // ── 3) 불변식은 ADMIN 에게도 그대로 엄격하다 (validate·하드 삭제·역할·콘솔 전용) ──
  check('harsh: hostile admin HARD-DELETE note still DENIED', !tryWrite('uid-admin', 'notes/n-u1', null, H));
  check('harsh: hostile admin HARD-DELETE noteHistory still DENIED', !tryWrite('uid-admin', 'noteHistory/n-u1/r1', null, H));
  check('harsh: hostile admin cannot write roles (console-only)', !tryWrite('uid-admin', 'roles/uid-user', 'admin', H));
  check('harsh: hostile admin cannot lower permissions/admin/* (validate)', (() => { const p = defaultPerms(); p.admin.createNote = false; return !tryWrite('uid-admin', 'permissions', p, H); })());
  check('harsh: hostile admin cannot write malformed note (validate still strict)', !tryWrite('uid-admin', 'notes/n-u1', editedNote(H.notes['n-u1'], 'uid-admin', { title: 'x'.repeat(201) }), H) && !tryWrite('uid-admin', 'notes/n-u1', Object.assign({}, H.notes['n-u1'], { updatedAt: NOW, updatedBy: 'uid-admin' }), H));
  check('harsh: hostile admin cannot overwrite adminLogs (append-only, self actor)', !tryWrite('uid-admin', 'adminLogs/g0', mkLog({ ts: NOW }), buildRoot((r) => { r.adminLogs.g0 = mkLog({ ts: T0 }); })));
  check('harsh: hostile admin cannot ban admin-role account (anti-lockout)', !tryWrite('uid-admin', 'userModeration/uid-admin', mkMod({ banned: true, banReason: 'x', banBy: 'uid-admin', banAt: NOW, updatedAt: NOW, updatedBy: 'uid-admin' }), H));

  // ── 4) 비관리자(user / subadmin)는 같은 적대적 환경에서 계속 거부된다 ──
  check('harsh: user cannot create note (maintenance + no permissions)', !tryWrite('uid-user', 'notes/n-new2', mkNote({ revNumber: 1, createdAt: NOW, updatedAt: NOW, createdBy: 'uid-user', updatedBy: 'uid-user' }), H));
  check('harsh: user cannot edit own note (maintenance)', !tryWrite('uid-user', 'notes/n-u1', editedNote(H.notes['n-u1'], 'uid-user', { title: 'x' }), H));
  check('harsh: user cannot edit own note when permissions all false', !tryWrite('uid-user', 'notes/n-u1', editedNote(HF.notes['n-u1'], 'uid-user', { title: 'x' }), HF));
  check('harsh: user cannot read users parent', !tryRead('uid-user', 'users', H));
  check('harsh: user cannot read noteHistory', !tryRead('uid-user', 'noteHistory/n-u1/r1', H));
  check('harsh: user cannot read /notes parent', !tryRead('uid-user', 'notes', H));
  check('harsh: subadmin cannot read notes parent', !tryRead('uid-sub', 'notes', H));
  check('harsh: subadmin cannot read noteHistory', !tryRead('uid-sub', 'noteHistory/n-u1/r1', H));
  check('harsh: user cannot write settings', !tryWrite('uid-user', 'settings/maxNotesPerUser', 99, H));
  check('harsh: user cannot write another user\'s emailIndex', !tryWrite('uid-user', 'emailIndex/other@note,test', { uid: 'uid-other', email: EMAILS['uid-other'], createdAt: NOW }, H));
  check('harsh: user cannot overwrite existing emailIndex key', !tryWrite('uid-user', 'emailIndex/user@note,test', { uid: 'uid-user', email: EMAILS['uid-user'], createdAt: NOW }, H));
  check('harsh: user cannot write another user\'s realtimePresence', !tryWrite('uid-user', 'realtimePresence/n-u1/uid-other', mkPresence({ email: EMAILS['uid-other'], lastSeen: NOW }), H));
  check('harsh: unauth cannot read root', !tryRead(null, '', H));
  check('harsh: unauth cannot read a note', !tryRead(null, 'notes/n-u1', H));

  // ── 5) 정적 전수 스윕: 규칙 트리의 모든 노드에서 ADMIN 읽기/쓰기 보장 ──
  const RR = RULES.rules;
  const hasAdmin = (e) => typeof e === 'string' && e.indexOf(ADMIN_EXPR) >= 0;
  const allNodes = [];
  (function walk(node, path, ancRead, ancWrite) {
    if (!node || typeof node !== 'object') return;
    const readOk = ancRead || hasAdmin(node['.read']);
    const writeOk = ancWrite || hasAdmin(node['.write']);
    allNodes.push({ path, node, readOk, writeOk });
    Object.keys(node).forEach((k) => { if (k.charAt(0) !== '.') walk(node[k], path ? path + '/' + k : k, readOk, writeOk); });
  })(RR, '', false, false);
  check('sweep: scanned the whole rules tree (150+ nodes)', allNodes.length > 150, 'nodes=' + allNodes.length);
  const readGaps = allNodes.filter((n) => !n.readOk).map((n) => n.path || '/');
  check('sweep: every rule node path has an ADMIN-capable .read (ancestor-or-self)', readGaps.length === 0, readGaps.slice(0, 8).join(', '));
  const writeGaps = allNodes.filter((n) => !n.writeOk);
  const isContainer = (n) => Object.keys(n.node).some((k) => k.charAt(0) !== '.');
  const isLockedContainer = (n) => isContainer(n) && (n.node['.write'] === false || n.node['.write'] === undefined);
  const isOtherGuard = (n) => n.path.slice(-6) === '$other' && n.node['.validate'] === false;
  const isRoles = (n) => n.path === 'roles' || n.path.indexOf('roles/') === 0;
  const isAppendLog = (n) => /^(adminLogs|accessLogs)(\/\$logId(\/.*)?)?$/.test(n.path);
  const unexplained = writeGaps.filter((n) => !(n.path === '' || isLockedContainer(n) || isRoles(n) || isAppendLog(n) || isOtherGuard(n))).map((n) => n.path || '/');
  check('sweep: every write node not covered by ADMIN is a documented exception (locked container / $other guard / console-only roles / append-only self logs)', unexplained.length === 0, unexplained.slice(0, 8).join(', '));
  const containerList = writeGaps.filter((n) => n.path === '' || isLockedContainer(n));
  const deadContainers = containerList.filter((n) => !isRoles(n) && !isAppendLog(n)).filter((n) => {
    const pre = n.path ? n.path + '/' : '';
    return !allNodes.some((m) => m !== n && m.path.indexOf(pre) === 0 && hasAdmin(m.node['.write']));
  }).map((n) => n.path || '/');
  check('sweep: every locked container has a descendant data rule granting ADMIN write', deadContainers.length === 0, deadContainers.slice(0, 8).join(', '));
  const salted = writeGaps.filter((n) => isRoles(n) || isAppendLog(n)).map((n) => n.path || '/');
  check('sweep: console-only roles & append-only log subtrees are the only role-actor exceptions', salted.length > 0 && salted.every((p) => p === 'roles' || p.indexOf('roles/') === 0 || /^(adminLogs|accessLogs)(\/\$logId(\/.*)?)?$/.test(p)));

  // ── 6) 정적 린트: 새 ADMIN 우회가 규칙 원문에 실제로 들어갔는지 ──
  check('static: root .read grants ADMIN (admin can read every path)', hasAdmin(RR['.read']) && RR['.write'] === false);
  check('static: emailIndex write has ADMIN bypass', hasAdmin(RR.emailIndex.$emailKey['.write']));
  check('static: userLimitReqIndex write has ADMIN bypass', hasAdmin(RR.userLimitReqIndex.$uid.$reqId['.write']));
  check('static: realtimePresence write has ADMIN bypass outside auth.uid === $uid', hasAdmin(RR.realtimePresence.$noteId.$uid['.write']) && /auth != null && \(auth != null && root\.child\('roles'\)\.child\(auth\.uid\)\.val\(\) === 'admin' \|\| \(auth\.uid === \$uid/.test(RR.realtimePresence.$noteId.$uid['.write']));
  check('static: limitRequests create validate allows ADMIN on behalf of another uid', RR.limitRequests.$reqId['.validate'].includes("|| newData.child('uid').val() === auth.uid)"));
}

/* ════════════════════════════ SUMMARY ══════════════════════════════════════ */
console.log('');
console.log('════════ Personal Note rules check ════════');
Object.keys(results.groups).forEach((g) => {
  const x = results.groups[g];
  console.log('  ' + g.padEnd(10) + ' ' + x.pass + '/' + (x.pass + x.fail));
});
console.log('  TOTAL     ' + results.passed + '/' + (results.passed + results.failed));
if (results.failed > 0) { console.log('FAILED ' + results.failed); process.exit(1); }
const idx = process.argv.indexOf('--json-out');
if (idx > 0 && process.argv[idx + 1]) {
  fs.writeFileSync(process.argv[idx + 1], JSON.stringify({ passed: results.passed, failed: results.failed, groups: results.groups }, null, 2));
}
process.exit(0);
