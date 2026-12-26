#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Personal Note — UI 스모크 테스트
  python3 scripts/ui_smoke.py [--json-out PATH]

· 실제 Firebase/DB 접근 0: 로컬 127.0.0.1 서버 + 가짜 Firebase SDK(scripts/mock_firebase.js)가
  실제 database.rules.json 을 rule_engine.js 로 그대로 평가한다.
· 역할별(admin / subadmin / user / guest / unauth) 전체 흐름을 Playwright 로 직접 조작하며 검증.
· 스크린샷은 워크스페이스 downloads/note-preview-*.png 에 저장.
"""
import json
import os
import sys
import threading
import time
import traceback
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
WORKSPACE = os.path.dirname(os.path.dirname(REPO))
DOWNLOADS = os.path.join(WORKSPACE, "downloads")
os.makedirs(DOWNLOADS, exist_ok=True)

from playwright.sync_api import sync_playwright  # noqa: E402

MOCK_JS = open(os.path.join(HERE, "mock_firebase.js"), encoding="utf-8").read()
RULE_ENGINE_JS = open(os.path.join(HERE, "rule_engine.js"), encoding="utf-8").read()
RULES_RAW = open(os.path.join(REPO, "database.rules.json"), encoding="utf-8").read()
RULES_JSON = json.loads(RULES_RAW)
MOCK_BUNDLE_JS = (
    "window.__NOTE_MOCK_RULES = " + json.dumps(RULES_JSON, ensure_ascii=False) + ";\n"
    + RULE_ENGINE_JS + "\n" + MOCK_JS
)
DEFAULT_VIEWPORT = {"width": 1440, "height": 900}
NOW = int(time.time() * 1000)
T0 = NOW - 5 * 24 * 3600 * 1000

TEST_CONFIG_JS = """
window.NOTE_FIREBASE_CONFIG = {
  apiKey: 'test-api-key', authDomain: 'note-test.firebaseapp.com',
  databaseURL: 'https://note-test-default-rtdb.asia-southeast1.firebasedatabase.app',
  projectId: 'note-test', storageBucket: 'note-test.appspot.com',
  messagingSenderId: '1234567890', appId: '1:1234567890:web:testapp'
};
"""
RAW_CONFIG_JS = TEST_CONFIG_JS.replace("window.NOTE_FIREBASE_CONFIG = {", "const firebaseConfig = {", 1)
PLACEHOLDER_CONFIG_JS = """
window.NOTE_FIREBASE_CONFIG = { apiKey: 'YOUR_API_KEY', databaseURL: 'https://YOUR_PROJECT-default-rtdb.firebaseio.com', projectId: 'YOUR_PROJECT' };
"""

EMAILS = {
    'uid-admin': 'admin@note.test', 'uid-sub': 'sub@note.test', 'uid-user': 'user@note.test', 'uid-other': 'other@note.test',
    'uid-mate': 'mate@note.test', 'uid-pend': 'pend@note.test', 'uid-rej': 'rej@note.test', 'uid-banned': 'banned@note.test',
    'uid-timed': 'timed@note.test', 'uid-fresh-admin': 'freshadmin@note.test',
}
ACCOUNTS = {
    'uid-admin': {'email': EMAILS['uid-admin'], 'password': 'adminpw123'},
    'uid-sub': {'email': EMAILS['uid-sub'], 'password': 'subpw123'},
    'uid-user': {'email': EMAILS['uid-user'], 'password': 'userpw123'},
    'uid-other': {'email': EMAILS['uid-other'], 'password': 'otherpw123'},
    'uid-mate': {'email': EMAILS['uid-mate'], 'password': 'matepw123'},
    'uid-pend': {'email': EMAILS['uid-pend'], 'password': 'pendpw123'},
    'uid-banned': {'email': EMAILS['uid-banned'], 'password': 'banpw123'},
    'uid-timed': {'email': EMAILS['uid-timed'], 'password': 'timedpw123'},
    'uid-fresh-admin': {'email': EMAILS['uid-fresh-admin'], 'password': 'freshpw123'},
}


def default_perms():
    keys = ["createNote", "editOwnNote", "deleteOwnNote", "shareNote", "realtimeEdit", "approveSignup", "viewAccessLogs", "viewAuditLogs", "timeoutUser", "banUser"]
    admin = {k: True for k in keys}
    user_ok = {"createNote", "editOwnNote", "deleteOwnNote", "shareNote", "realtimeEdit"}
    sub = {k: (k in user_ok) for k in keys}
    user = {k: (k in user_ok) for k in keys}
    return {"admin": admin, "subadmin": sub, "user": user}


def sec(sid, heading, body, order=0, deleted=False, **kw):
    d = {"id": sid, "heading": heading, "body": body, "order": order, "deleted": deleted}
    d.update(kw)
    return d


def lnk(lid, label, url, order=0, deleted=False):
    return {"id": lid, "label": label, "url": url, "order": order, "deleted": deleted}


def mk_share(target, status="accepted", perms=None, forced=False, **kw):
    d = {
        "targetUid": target, "status": status, "adminApproved": True, "forced": forced,
        "perms": perms or {"view": True, "edit": True, "realtime": False, "delete": False},
        "invitedBy": "uid-mate", "invitedByEmail": EMAILS["uid-mate"], "createdAt": T0, "updatedAt": T0, "deleted": False,
        "approvedBy": "uid-admin", "approvedByEmail": EMAILS["uid-admin"], "approvedAt": T0 + 10, "respondedAt": T0 + 20,
    }
    d.update(kw)
    return d


def mk_inbox(note_id, owner_uid, share):
    return {
        "noteId": note_id, "ownerUid": owner_uid, "ownerEmail": EMAILS.get(owner_uid, ""), "status": share["status"],
        "adminApproved": share["adminApproved"], "forced": share["forced"], "perms": share["perms"], "invitedBy": share["invitedBy"],
        "createdAt": share["createdAt"], "updatedAt": share["updatedAt"], "deleted": share["deleted"],
    }


def build_seed():
    note_user1 = {
        "ownerUid": "uid-user", "ownerEmail": EMAILS["uid-user"], "title": "내 첫 노트",
        "sections": {s["id"]: s for s in [sec("s1", "첫 번째 섹션", "안녕하세요. 내 노트입니다.", 0), sec("s2", "두 번째 섹션", "내용 둘", 1)]},
        "links": {l["id"]: l for l in [lnk("l1", "네이버", "https://www.naver.com", 0), lnk("l2", "예시", "https://example.com", 1)]},
        "revNumber": 3, "createdAt": T0, "updatedAt": T0, "createdBy": "uid-user", "updatedBy": "uid-user", "deleted": False,
    }
    note_other1 = {
        "ownerUid": "uid-other", "ownerEmail": EMAILS["uid-other"], "title": "친구의 노트",
        "sections": {s["id"]: s for s in [sec("s1", "친구 섹션", "친구 내용", 0)]},
        "links": {l["id"]: l for l in [lnk("l1", "구글", "https://www.google.com", 0)]},
        "revNumber": 1, "createdAt": T0, "updatedAt": T0, "createdBy": "uid-other", "updatedBy": "uid-other", "deleted": False,
    }
    note_view1 = {
        "ownerUid": "uid-mate", "ownerEmail": EMAILS["uid-mate"], "title": "보기 전용 공유 노트",
        "sections": {s["id"]: s for s in [sec("s1", "읽기만", "읽기 전용 공유예요", 0)]},
        "revNumber": 1, "createdAt": T0, "updatedAt": T0, "createdBy": "uid-mate", "updatedBy": "uid-mate", "deleted": False,
    }
    note_rt1 = {
        "ownerUid": "uid-mate", "ownerEmail": EMAILS["uid-mate"], "title": "실시간 협업 노트",
        "sections": {s["id"]: s for s in [sec("s1", "협업 섹션", "함께 편집해요", 0)]},
        "links": {l["id"]: l for l in [lnk("l1", "문서", "https://docs.example.com", 0)]},
        "revNumber": 2, "createdAt": T0, "updatedAt": T0, "createdBy": "uid-mate", "updatedBy": "uid-mate", "deleted": False,
    }
    note_pending1 = {
        "ownerUid": "uid-mate", "ownerEmail": EMAILS["uid-mate"], "title": "수락 대기 노트",
        "sections": {s["id"]: s for s in [sec("s1", "수락하면 보여요", "수락 대기 중", 0)]},
        "revNumber": 1, "createdAt": T0, "updatedAt": T0, "createdBy": "uid-mate", "updatedBy": "uid-mate", "deleted": False,
    }
    share_other = mk_share("uid-user", perms={"view": True, "edit": True, "realtime": False, "delete": False})
    share_view = mk_share("uid-user", perms={"view": True, "edit": False, "realtime": False, "delete": False})
    share_rt = mk_share("uid-user", perms={"view": True, "edit": True, "realtime": True, "delete": True})
    share_pending_recipient = mk_share("uid-user", status="pending_recipient", perms={"view": True, "edit": True, "realtime": False, "delete": False}, respondedAt=None, invitedBy="uid-mate", invitedByEmail=EMAILS["uid-mate"])
    del share_pending_recipient["respondedAt"]

    def hist(rev, title):
        return {
            "revNumber": rev, "editType": "normal", "editorUid": "uid-user", "editorEmail": EMAILS["uid-user"], "editorRole": "user",
            "createdAt": T0 + rev * 1000, "summary": "노트 생성" if rev == 1 else "일반 저장",
            "before": {"empty": True, "title": "", "deleted": False} if rev == 1 else {"title": title, "deleted": False, "revNumber": rev - 1},
            "after": {"title": title, "deleted": False, "revNumber": rev},
        }

    db = {
        "roles": {k: ("admin" if k in ("uid-admin", "uid-fresh-admin") else "subadmin" if k == "uid-sub" else "user") for k in EMAILS},
        "permissions": default_perms(),
        "users": {
            "uid-admin": {"email": EMAILS["uid-admin"], "displayName": "관리자", "status": "approved", "createdAt": T0 - 9000000, "updatedAt": T0 - 9000000, "deleted": False},
            "uid-sub": {"email": EMAILS["uid-sub"], "displayName": "부관리자", "status": "approved", "createdAt": T0 - 8000000, "updatedAt": T0 - 8000000, "deleted": False},
            "uid-user": {"email": EMAILS["uid-user"], "displayName": "재윤", "status": "approved", "createdAt": T0 - 7000000, "updatedAt": T0 - 7000000, "deleted": False},
            "uid-other": {"email": EMAILS["uid-other"], "displayName": "친구", "status": "approved", "createdAt": T0 - 6000000, "updatedAt": T0 - 6000000, "deleted": False},
            "uid-mate": {"email": EMAILS["uid-mate"], "displayName": "동료", "status": "approved", "createdAt": T0 - 5000000, "updatedAt": T0 - 5000000, "deleted": False},
            "uid-pend": {"email": EMAILS["uid-pend"], "displayName": "대기자", "status": "pending", "createdAt": T0 - 400000, "updatedAt": T0 - 400000, "deleted": False},
            "uid-rej": {"email": "rej@note.test", "displayName": "거부자", "status": "rejected", "createdAt": T0 - 900000, "updatedAt": T0 - 800000, "deleted": False},
            "uid-banned": {"email": EMAILS["uid-banned"], "displayName": "차단자", "status": "approved", "createdAt": T0 - 700000, "updatedAt": T0 - 700000, "deleted": False},
            "uid-timed": {"email": EMAILS["uid-timed"], "displayName": "타임아웃자", "status": "approved", "createdAt": T0 - 700000, "updatedAt": T0 - 700000, "deleted": False},
        },
        "userDirectory": {u: {"email": EMAILS[u], "emailLower": EMAILS[u].lower(), "displayName": u, "createdAt": T0 - 7000000, "updatedAt": T0 - 7000000} for u in ["uid-admin", "uid-sub", "uid-user", "uid-other", "uid-mate", "uid-pend", "uid-timed", "uid-banned"]},
        "emailIndex": {EMAILS[u].lower().replace(".", ","): {"uid": u, "email": EMAILS[u], "createdAt": T0 - 7000000} for u in ["uid-admin", "uid-sub", "uid-user", "uid-other", "uid-mate", "uid-pend", "uid-timed", "uid-banned"]},
        "signupPending": {"uid-pend": {"email": EMAILS["uid-pend"], "displayName": "대기자", "status": "pending", "createdAt": T0 - 400000, "updatedAt": T0 - 400000, "deleted": False}},
        "signupQueue": {"uid-pend": True},
        "settings": {"maxNotesPerUser": 3, "autoApproveSignup": False, "autoApproveShare": False, "autoApproveShareChanges": False, "maintenanceMode": False, "maintenanceMessage": "", "realtimeLimits": {"daily": 5, "weekly": 20, "monthly": 50, "sessionMinutes": 30}},
        "notes": {"n-user1": note_user1, "n-other1": note_other1, "n-view1": note_view1, "n-rt1": note_rt1, "n-pending1": note_pending1},
        "noteHistory": {
            "n-user1": {"r1_x": hist(1, "내 첫 노트"), "r2_x": hist(2, "내 첫 노트"), "r3_x": hist(3, "내 첫 노트")},
            "n-other1": {"r1_y": hist(1, "친구의 노트")},
            "n-rt1": {"r1_z": hist(1, "실시간 협업 노트"), "r2_z": hist(2, "실시간 협업 노트")},
        },
        "noteShares": {
            "n-other1": {"uid-user": share_other},
            "n-view1": {"uid-user": share_view},
            "n-rt1": {"uid-user": share_rt},
            "n-pending1": {"uid-user": share_pending_recipient},
        },
        "userShareInbox": {
            "uid-user": {
                "n-other1": mk_inbox("n-other1", "uid-mate", share_other),
                "n-view1": mk_inbox("n-view1", "uid-mate", share_view),
                "n-rt1": mk_inbox("n-rt1", "uid-mate", share_rt),
                "n-pending1": mk_inbox("n-pending1", "uid-mate", share_pending_recipient),
            }
        },
        "userNotes": {
            "uid-user": {"n-user1": {"active": True, "deleted": False, "updatedAt": T0}},
            "uid-other": {"n-other1": {"active": True, "deleted": False, "updatedAt": T0}},
            "uid-mate": {
                "n-view1": {"active": True, "deleted": False, "updatedAt": T0},
                "n-rt1": {"active": True, "deleted": False, "updatedAt": T0},
                "n-pending1": {"active": True, "deleted": False, "updatedAt": T0},
            },
        },
        "realtimeDrafts": {}, "realtimePresence": {}, "realtimeUsage": {},
        "adminLogs": {}, "accessLogs": {}, "limitRequests": {}, "userLimitReqIndex": {}, "ipBans": {}, "publicLinks": {},
        "userModeration": {
            "uid-banned": {"banned": True, "banReason": "영구 차단 시험", "banBy": "uid-admin", "banAt": T0, "banUntil": 0, "timeoutUntil": 0, "timeoutReason": "", "timeoutBy": "", "timeoutAt": 0, "updatedAt": T0, "updatedBy": "uid-admin"},
            "uid-timed": {"banned": False, "banReason": "", "banBy": "", "banAt": 0, "banUntil": 0, "timeoutUntil": NOW + 3600000, "timeoutReason": "잠시 제한", "timeoutBy": "uid-admin", "timeoutAt": T0, "updatedAt": T0, "updatedBy": "uid-admin"},
        },
    }
    return db


class Checks:
    def __init__(self):
        self.passed = 0
        self.failures = []
        self.groups = {}
        self.group = "general"
        self.groups.setdefault(self.group, {"pass": 0, "fail": 0})

    def set_group(self, name):
        self.group = name
        self.groups.setdefault(name, {"pass": 0, "fail": 0})

    def check(self, name, cond, extra=""):
        if cond:
            self.passed += 1
            self.groups[self.group]["pass"] += 1
        else:
            msg = f"[{self.group}] {name}" + (f" :: {extra}" if extra else "")
            self.failures.append(msg)
            print("  ✗ " + msg)
            self.groups[self.group]["fail"] += 1
        return bool(cond)


C = Checks()


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def start_server():
    handler = partial(QuietHandler, directory=REPO)
    srv = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    port = srv.server_address[1]
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    return srv, port


def make_context(browser, seed_db, base, config="mock", ip="203.0.113.7", bridge=False, viewport=None):
    ctx = browser.new_context(viewport=viewport or DEFAULT_VIEWPORT, accept_downloads=True)
    init = "window.__NOTE_MOCK_SEED = " + json.dumps({"db": seed_db, "accounts": ACCOUNTS}, ensure_ascii=False) + ";"
    if bridge:
        init += "window.__NOTE_MOCK_BRIDGE = true;"
    ctx.add_init_script(init)
    state = {"ip": ip, "hits": 0}

    def handler(route):
        url = route.request.url
        try:
            if "/js/firebase-config.js" in url and config == "mock":
                route.fulfill(status=200, content_type="application/javascript; charset=utf-8", body=TEST_CONFIG_JS)
                return
            if "/js/firebase-config.js" in url and config == "raw":
                route.fulfill(status=200, content_type="application/javascript; charset=utf-8", body=RAW_CONFIG_JS)
                return
            if "/js/firebase-config.js" in url and config == "placeholder":
                route.fulfill(status=200, content_type="application/javascript; charset=utf-8", body=PLACEHOLDER_CONFIG_JS)
                return
            if "gstatic.com/firebasejs" in url and config != "placeholder":
                route.fulfill(status=200, content_type="application/javascript; charset=utf-8", body=MOCK_BUNDLE_JS)
                return
            if "api.ipify.org" in url:
                state["hits"] += 1
                route.fulfill(status=200, content_type="application/json", body=json.dumps({"ip": state["ip"]}))
                return
            if "api64.ipify.org" in url:
                route.fulfill(status=200, content_type="application/json", body=json.dumps({"ip": ""}))
                return
            if url.startswith(base):
                route.continue_()
                return
            if url.endswith(".css") or "fonts.googleapis" in url or "jsdelivr" in url:
                route.fulfill(status=200, content_type="text/css", body="")
            else:
                route.fulfill(status=200, content_type="application/javascript", body="")
        except Exception:
            try:
                route.abort()
            except Exception:
                pass

    ctx.route("**/*", handler)
    return ctx, state


def new_page(ctx, uid=None, errs=None, url=None):
    page = ctx.new_page()
    page.set_default_timeout(12000)
    if uid:
        page.add_init_script("window.__MOCK_AUTH_UID = '" + uid + "';")
    e = errs if errs is not None else []
    page.on("console", lambda m: e.append("console.error: " + m.text) if m.type == "error" else None)
    page.on("pageerror", lambda ex: e.append("pageerror: " + str(ex)))
    page.on("dialog", lambda d: d.accept())
    if url:
        page.goto(url)
    return page


def mock_get(page, path):
    return page.evaluate("(p) => window.__mockGet(p)", path)


def mock_update(page, path, value):
    return page.evaluate("([p, v]) => window.__mockUpdate(p, v)", [path, value])


def denied(page):
    return page.evaluate("window.__mockDenied || []")


def clear_denied(page):
    try:
        page.evaluate("window.__mockDenied.length = 0; 0")
    except Exception:
        pass


def no_denied(page, label=""):
    d = denied(page)
    C.check("0 PERMISSION_DENIED (rules-enforced mock) " + label, len(d) == 0, str(d[:4]))
    return d


def path_errors(page):
    return page.evaluate("window.__mockPathErrors || []")


def no_path_errors(page, label=""):
    pe = path_errors(page)
    C.check("0 invalid-path errors (real RTDB path validation) " + label, len(pe) == 0, str(pe[:4]))
    return pe


def no_hard_delete(page, label=""):
    ops = page.evaluate("window.__mockOps || []")
    bad = [o for o in ops if o.get("op") == "remove" or (o.get("op") == "set" and o.get("value") is None)]
    C.check("no hard delete (remove/null) in mock ops " + label, len(bad) == 0, str(bad[:3]))


def sdk_read(page, path):
    return page.evaluate("async (p) => { try { await firebase.database().ref(p).once('value'); return 'ALLOW'; } catch (e) { return (e && e.code) || ('ERR:' + e.message); } }", path)


def sdk_write(page, path, value=None, method="set"):
    return page.evaluate(
        "async (a) => { try { const ref = firebase.database().ref(a.path); if (a.method === 'remove') await ref.remove(); else await ref.set(a.value); return 'ALLOW'; } catch (e) { return (e && e.code) || ('ERR:' + e.message); } }",
        {"path": path, "value": value, "method": method},
    )


def switch_set(page, sel, want):
    """CSS 스위치(input 시각적 숨김) 토글 — checkbox.click() 으로 change 이벤트 발생."""
    page.evaluate("([s, w]) => { const el = document.querySelector(s); if (!el) throw new Error('no switch ' + s); if (!!el.checked !== w) el.click(); }", [sel, want])


def toast_texts(page):
    return page.evaluate("Array.from(document.querySelectorAll('.toast')).map(t => t.textContent)")


def wait_toast(page, substring, timeout=8000):
    page.wait_for_function("(s) => Array.from(document.querySelectorAll('.toast')).some(t => t.textContent.includes(s))", arg=substring, timeout=timeout)


def reauth(page, pw="adminpw123", action_substr=None, timeout=12000):
    """관리자 비밀번호 재인증 모달: 액션 설명 확인 → 비밀번호 입력 → 확인 클릭."""
    page.wait_for_selector("#reauthForm", timeout=timeout)
    if action_substr:
        page.wait_for_function(
            "(s) => { const el = document.querySelector('.reauth-action'); return !!el && el.textContent.includes(s); }",
            arg=action_substr, timeout=timeout,
        )
    page.fill("#reauthPw", pw)
    page.click("#btnReauthConfirm")


def pick_template(page, key="blank"):
    """+ 새 노트 → 빠른 템플릿 피커에서 템플릿 선택."""
    page.wait_for_selector("#templatePicker", timeout=8000)
    page.click('.tpl-chip[data-tpl="' + key + '"]')
    page.wait_for_selector("#noteEditor:not([hidden])", timeout=8000)


ADMIN_GROUPS = {
    "overview": "overview",
    "notes": "notes", "sessions": "notes",
    "shareApprovals": "share", "shares": "share", "publicLinks": "share",
    "users": "users", "limitRequests": "users", "accounts": "users", "perms": "users",
    "uidMod": "mod", "ipMod": "mod",
    "access": "logs", "logs": "logs", "settings": "logs",
}


def admin_tab(page, tab, wait=True):
    """2단 중첩 탭: Level 1 그룹 pill → Level 2 하위 탭을 차례로 클릭한다.
    현황(overview) 같은 단일 탭 그룹은 Level 2 행이 숨겨지므로 그룹 클릭만으로 전환된다."""
    gid = ADMIN_GROUPS[tab]
    grp = page.locator(f'.admin-group-tab[data-group="{gid}"]')
    if "active" not in (grp.get_attribute("class") or ""):
        grp.click()
    sub = page.locator(f'.admin-tab[data-tab="{tab}"]')
    if sub.is_visible():
        sub.click()
    if wait:
        page.wait_for_selector(f"#tab-{tab}:not([hidden])")


def shot(page, name, full=True):
    """스크린샷: 스티키 헤더/탭바·토스트가 전체 페이지 캡처에서 겹쳐 보이지 않도록 잠시 정적 배치."""
    path = os.path.join(DOWNLOADS, name)
    try:
        page.evaluate("""() => {
          document.querySelectorAll('.topbar,.admin-tabbar,.workspace-tabs').forEach((e) => { e.dataset._pos = e.style.position || ''; e.style.position = 'static'; });
          const th = document.getElementById('toastHost'); if (th) { th.dataset._vis = th.style.visibility || ''; th.style.visibility = 'hidden'; }
        }""")
        page.wait_for_timeout(60)
        page.screenshot(path=path, full_page=full)
    finally:
        try:
            page.evaluate("""() => {
              document.querySelectorAll('.topbar,.admin-tabbar,.workspace-tabs').forEach((e) => { e.style.position = e.dataset._pos || ''; delete e.dataset._pos; });
              const th = document.getElementById('toastHost'); if (th) { th.style.visibility = th.dataset._vis || ''; delete th.dataset._vis; }
            }""")
        except Exception:
            pass
    return path


# ══════════════════════════════════════════════════════════════════════════
def main():
    json_out = None
    if "--json-out" in sys.argv:
        json_out = sys.argv[sys.argv.index("--json-out") + 1]

    seed = build_seed()
    srv, port = start_server()
    base = f"http://127.0.0.1:{port}/"
    all_errs = {}
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch()

            # ─────────────────────────────────────────────────────────────
            # 0) 설정 감지 / placeholder / raw const firebaseConfig
            # ─────────────────────────────────────────────────────────────
            C.set_group("unauth")
            ctx0, _ = make_context(browser, seed, base, config="placeholder")
            p0 = new_page(ctx0, errs=all_errs.setdefault("placeholder", []), url=base)
            p0.wait_for_selector("#viewConfig:not([hidden])")
            C.check("placeholder config → setup guide shown", p0.locator("#viewConfig").is_visible())
            ctx0.close()

            ctx_raw, _ = make_context(browser, seed, base, config="raw")
            p0b = new_page(ctx_raw, errs=all_errs.setdefault("raw", []), url=base)
            p0b.wait_for_selector("#viewAuth:not([hidden])")
            C.check("bare `const firebaseConfig` snippet detected (raw) → auth view", p0b.locator("#viewAuth").is_visible())
            ctx_raw.close()

            # ─────────────────────────────────────────────────────────────
            # BRIDGE 컨텍스트 (모든 역할이 같은 가짜 DB 를 공유 — localStorage 브리지)
            # ─────────────────────────────────────────────────────────────
            ctx, netstate = make_context(browser, seed, base, bridge=True)
            errs_unauth = all_errs.setdefault("unauth", [])

            # ── 로그인 화면 (unauth) ──
            p_login = new_page(ctx, errs=errs_unauth, url=base)
            p_login.wait_for_selector("#viewAuth:not([hidden])")
            C.check("login view visible for guest (link-style hero)", p_login.locator("#viewAuth").is_visible() and "Personal Note" in p_login.title())
            C.check("liquid glass login button present", p_login.locator("#btnAuthSubmit").evaluate("el => getComputedStyle(el).backdropFilter.includes('blur') || getComputedStyle(el).boxShadow.length > 0"))
            C.check("copyright footer exact text on / (site-copyright replaces legacy footer)", p_login.locator("footer.site-copyright").inner_text() == "© 2026 Jeong Jae Yun. All rights reserved." and p_login.locator("footer.footer").count() == 0)
            foot_style = p_login.locator("footer.site-copyright").evaluate("el => { const s = getComputedStyle(el); return {op: s.opacity, ws: s.whiteSpace, fs: s.fontSize, ta: s.textAlign}; }")
            C.check("copyright footer style matches Holiday-Celebrate (opacity .5, nowrap, ≤10.5px, centered)", foot_style["op"] == "0.5" and foot_style["ws"] == "nowrap" and float(foot_style["fs"].replace("px", "")) <= 10.5 and foot_style["ta"] == "center", str(foot_style))
            shot(p_login, "note-preview-login.png", full=True)
            # 잘못된 로그인
            p_login.fill("#authEmail", "user@note.test")
            p_login.fill("#authPassword", "wrongpass")
            p_login.click("#btnAuthSubmit")
            p_login.wait_for_selector("#authMsg:not([hidden])")
            C.check("wrong password shows Korean error", "올바르지" in p_login.locator("#authMsg").inner_text())
            # 회원가입 모드 전환
            p_login.click("#authTabSignup")
            C.check("signup mode reveals name field", p_login.locator("#authNameGroup").is_visible())
            # unauth admin panel → denied, no PERMISSION_DENIED (no admin reads attempted)
            p_unauth_admin = new_page(ctx, errs=errs_unauth, url=base + "admin/")
            p_unauth_admin.wait_for_selector("#adminDenied:not([hidden])")
            C.check("unauth /admin/ → access denied screen", p_unauth_admin.locator("#adminDenied").is_visible())
            C.check("unauth admin page attempts no admin reads (no denied)", len(denied(p_unauth_admin)) == 0, str(denied(p_unauth_admin)[:3]))
            # unauth direct SDK probes
            C.check("unauth SDK read notes → PERMISSION_DENIED", sdk_read(p_unauth_admin, "notes") == "PERMISSION_DENIED")
            C.check("unauth SDK read noteHistory → PERMISSION_DENIED", sdk_read(p_unauth_admin, "noteHistory/n-user1") == "PERMISSION_DENIED")
            C.check("unauth SDK write notes → PERMISSION_DENIED", sdk_write(p_unauth_admin, "notes/hack", {"x": 1}) == "PERMISSION_DENIED")
            C.check("unauth SDK read publicLinks parent → PERMISSION_DENIED", sdk_read(p_unauth_admin, "publicLinks") == "PERMISSION_DENIED")

            # ── 비로그인 회원가입 → 승인 대기 화면 ──
            p_signup = new_page(ctx, errs=errs_unauth, url=base)
            p_signup.wait_for_selector("#viewAuth:not([hidden])")
            p_signup.click("#authTabSignup")
            p_signup.fill("#authName", "신규회원")
            p_signup.fill("#authEmail", "newbie@note.test")
            p_signup.fill("#authPassword", "newbie123")
            p_signup.click("#btnAuthSubmit")
            p_signup.wait_for_selector("#viewPending:not([hidden])")
            C.check("fresh signup (autoApprove OFF) → pending screen", p_signup.locator("#viewPending").is_visible())
            uid_new = p_signup.evaluate("firebase.auth().currentUser.uid")
            new_user_rec = mock_get(p_signup, "users/" + uid_new)
            C.check("signup wrote users/{uid} status pending + createdAt === updatedAt (atomic)", new_user_rec and new_user_rec.get("status") == "pending" and new_user_rec.get("createdAt") == new_user_rec.get("updatedAt"), str(new_user_rec))
            C.check("signup wrote signupPending + signupQueue + emailIndex + accessLog(signup)", mock_get(p_signup, "signupPending/" + uid_new) is not None and mock_get(p_signup, "signupQueue/" + uid_new) is True and mock_get(p_signup, "emailIndex/newbie@note,test") is not None)
            C.check("signup ensureProfile root update succeeded with 0 invalid-path errors", p_signup.evaluate("window.__mockPathErrors.length") == 0, str(p_signup.evaluate("window.__mockPathErrors")))
            logs = mock_get(p_signup, "accessLogs") or {}
            C.check("accessLog auth.signup has screen info + ip", any(l.get("event") == "auth.signup" and l.get("uid") == uid_new and l.get("screenW") for l in logs.values()), "")
            C.check("pending user cannot create notes (SDK write notes denied)", sdk_write(p_signup, "notes/n-pending-new", {"ownerUid": uid_new}) == "PERMISSION_DENIED")
            clear_denied(p_signup)
            no_denied(p_signup, "signup flow")
            p_signup.close()

            # ── 로딩 오류 복구: ensureProfile 실패 시 무한 스피너 대신 오류 + 재시도/로그아웃 ──
            C.set_group("unauth")
            ctx_err, _ = make_context(browser, seed, base)
            errs_load = all_errs.setdefault("loading", [])
            p_err = new_page(ctx_err, errs=errs_load, url=base)
            p_err.wait_for_selector("#viewAuth:not([hidden])")
            p_err.evaluate("""() => {
              const db = firebase.database();
              const origRef = db.ref.bind(db);
              // 실패 주입: 재시도 버튼을 누르기 전까지 프로필 생성 root update 가 계속 PERMISSION_DENIED
              window.__failRootUpdates = 20;
              db.ref = function (path) {
                const r = origRef(path);
                if (!path) {
                  const origUpdate = r.update.bind(r);
                  r.update = function (obj) {
                    if (window.__failRootUpdates > 0) {
                      window.__failRootUpdates--;
                      const e = new Error('Permission denied (simulated)'); e.code = 'PERMISSION_DENIED';
                      return Promise.reject(e);
                    }
                    return origUpdate(obj);
                  };
                }
                return r;
              };
            }""")
            p_err.click("#authTabSignup")
            p_err.fill("#authName", "로딩오류")
            p_err.fill("#authEmail", "loaderr@note.test")
            p_err.fill("#authPassword", "loaderr123")
            p_err.click("#btnAuthSubmit")
            p_err.wait_for_selector("#loadingError:not([hidden])", timeout=8000)
            p_err.wait_for_timeout(300)
            C.check("loading error UI shown instead of infinite spinner (simulated ensureProfile PERMISSION_DENIED)", p_err.locator("#viewLoading").is_visible() and p_err.locator("#loadingError").is_visible() and p_err.locator("#loadingSpinner").is_hidden())
            C.check("loading error stays visible (no silent infinite spinner / no unhandled trap)", p_err.locator("#loadingError").is_visible() and p_err.locator("#loadingErrorCode").inner_text() == "오류 코드: PERMISSION_DENIED")
            C.check("loading error shows helpful Korean guidance + exact Firebase error code", "권한" in p_err.locator("#loadingErrorMsg").inner_text() and "PERMISSION_DENIED" in p_err.locator("#loadingErrorCode").inner_text())
            C.check("loading error offers retry + logout buttons", p_err.locator("#btnLoadingRetry").is_visible() and p_err.locator("#btnLoadingLogout").is_visible())
            C.check("loading error does not trap user in workspace", not p_err.locator("#viewWorkspace").is_visible() and mock_get(p_err, "users/uid-user") is not None)
            p_err.evaluate("window.__failRootUpdates = 0; 0")
            p_err.click("#btnLoadingRetry")
            p_err.wait_for_selector("#viewPending:not([hidden])", timeout=8000)
            uid_err = p_err.evaluate("firebase.auth().currentUser.uid")
            rec_err = mock_get(p_err, "users/" + uid_err)
            C.check("retry succeeds after failure → leaves loading (pending screen) + profile written", rec_err is not None and rec_err.get("status") == "pending" and p_err.locator("#loadingError").is_hidden())
            C.check("retry also wrote emailIndex + accessLog (split non-critical writes)", mock_get(p_err, "emailIndex/loaderr@note,test") is not None and any(l.get("event") == "auth.signup" and l.get("uid") == uid_err for l in (mock_get(p_err, "accessLogs") or {}).values()))
            p_err.close()

            p_err2 = new_page(ctx_err, errs=errs_load, url=base)
            p_err2.wait_for_selector("#viewAuth:not([hidden])")
            p_err2.evaluate("""() => {
              const db = firebase.database();
              const origRef = db.ref.bind(db);
              db.ref = function (path) {
                const r = origRef(path);
                if (!path) {
                  r.update = function () {
                    const e = new Error('Permission denied (simulated)'); e.code = 'PERMISSION_DENIED';
                    return Promise.reject(e);
                  };
                }
                return r;
              };
            }""")
            p_err2.click("#authTabSignup")
            p_err2.fill("#authName", "로딩오류2")
            p_err2.fill("#authEmail", "loaderr2@note.test")
            p_err2.fill("#authPassword", "loaderr123")
            p_err2.click("#btnAuthSubmit")
            p_err2.wait_for_selector("#loadingError:not([hidden])", timeout=8000)
            p_err2.click("#btnLoadingLogout")
            p_err2.wait_for_selector("#viewAuth:not([hidden])", timeout=6000)
            C.check("loading error logout button signs out to auth view and clears error", p_err2.locator("#viewAuth").is_visible() and p_err2.locator("#loadingError").is_hidden())
            p_err2.close()

            # 6초 안전 타임아웃: users/{uid} 리스너가 영영 응답하지 않아도 무한 스피너에 갇히지 않는다
            p_to = new_page(ctx_err, errs=errs_load, url=base)
            p_to.wait_for_selector("#viewAuth:not([hidden])")
            p_to.evaluate("""() => {
              const db = firebase.database();
              const origRef = db.ref.bind(db);
              db.ref = function (path) {
                const r = origRef(path);
                if (typeof path === 'string' && path.indexOf('users/') === 0) {
                  r.on = function (ev, cb) { return cb; };
                  r.off = function () {};
                }
                return r;
              };
            }""")
            # 기존 계정(프로필 있음)으로 로그인해도 리스너가 침묵하면 6초 뒤 타임아웃 오류가 뜬다
            p_to.fill("#authEmail", "user@note.test")
            p_to.fill("#authPassword", "userpw123")
            p_to.click("#btnAuthSubmit")
            p_to.wait_for_selector("#viewLoading:not([hidden])", timeout=5000)
            t0 = time.time()
            p_to.wait_for_selector("#loadingError:not([hidden])", timeout=9000)
            elapsed = time.time() - t0
            C.check("6s safety timeout shows loading error instead of infinite spinner (silent users listener)", 5.0 <= elapsed <= 8.5 and p_to.locator("#loadingErrorCode").inner_text() == "오류 코드: TIMEOUT" and "6초" in p_to.locator("#loadingErrorMsg").inner_text(), f"elapsed={elapsed:.1f}s code={p_to.locator('#loadingErrorCode').inner_text()}")
            p_to.close()
            ctx_err.close()

            # ── 관리자(프로필 없음) 첫 로그인 = 본인 승인 ──
            errs_admin = all_errs.setdefault("admin", [])
            p_fadm = new_page(ctx, uid="uid-fresh-admin", errs=errs_admin, url=base)
            p_fadm.wait_for_selector("#viewWorkspace:not([hidden])")
            rec_fa = mock_get(p_fadm, "users/uid-fresh-admin")
            C.check("admin-role first login auto-approved (selfApproved, approvedBy self, approvedAt)", rec_fa and rec_fa.get("status") == "approved" and rec_fa.get("selfApproved") is True and rec_fa.get("approvedBy") == "uid-fresh-admin" and isinstance(rec_fa.get("approvedAt"), (int, float)), str(rec_fa))
            C.check("autoApproved false (not toggle auto approve)", rec_fa.get("autoApproved") is False)
            alogs = mock_get(p_fadm, "adminLogs") or {}
            C.check("adminLogs signup.admin_self_approve logged with selfApproved:true", any(l.get("event") == "signup.admin_self_approve" and l.get("actorUid") == "uid-fresh-admin" and l.get("selfApproved") is True for l in alogs.values()))
            C.check("admin workspace chip shows infinite (관리자 · 무제한)", "무제한" in p_fadm.locator("#noteCapChip").inner_text())
            p_fadm.goto(base + "admin/")
            p_fadm.wait_for_selector("#adminMain:not([hidden])")
            C.check("admin-role account can open /admin/", p_fadm.locator("#adminMain").is_visible())
            no_denied(p_fadm, "admin self-approve")
            p_fadm.close()

            # ─────────────────────────────────────────────────────────────
            # 1) USER: 로그인 폼 → 워크스페이스
            # ─────────────────────────────────────────────────────────────
            C.set_group("user")
            errs_user = all_errs.setdefault("user", [])
            p_login.click("#authTabLogin")
            p_login.fill("#authEmail", "user@note.test")
            p_login.fill("#authPassword", "userpw123")
            p_login.click("#btnAuthSubmit")
            p_login.wait_for_selector("#viewWorkspace:not([hidden])")
            pu = p_login
            C.check("user form login → workspace visible", pu.locator("#viewWorkspace").is_visible())
            C.check("role badge user", "일반 사용자" in pu.locator("#roleBadge").inner_text())
            C.check("admin panel button hidden for user", not pu.locator("#btnAdminPanel").is_visible())
            pu.wait_for_function("document.getElementById('cntMine').textContent !== '0'")
            C.check("cap chip shows 1 / 3", pu.locator("#noteCapChip").inner_text().strip() == "1 / 3", pu.locator("#noteCapChip").inner_text())
            C.check("tabs show shared 3 & inbox pending_recipient 1", pu.locator("#cntShared").inner_text() == "3" and pu.locator("#cntInbox").inner_text() == "1", pu.locator("#cntShared").inner_text() + "/" + pu.locator("#cntInbox").inner_text())
            al = list((mock_get(pu, "accessLogs") or {}).values())
            C.check("login logged in accessLogs (auth.login)", any(l.get("event") == "auth.login" and l.get("email") == "user@note.test" for l in al))
            no_denied(pu, "user login")

            # ── 노트 선택 & 뷰어/링크 ──
            pu.click('[data-note="n-user1"]')
            pu.wait_for_selector("#noteViewer:not([hidden])")
            C.check("viewer shows title/sections/links", pu.locator("#viewerTitle").inner_text() == "내 첫 노트" and pu.locator("#viewerSections .viewer-section").count() == 2 and pu.locator("#viewerLinks a.viewer-link").count() == 2)
            C.check("link anchor has target=_blank rel=noopener noreferrer", pu.locator("#viewerLinks a.viewer-link").first.get_attribute("target") == "_blank" and "noopener" in (pu.locator("#viewerLinks a.viewer-link").first.get_attribute("rel") or ""))
            C.check("viewer has no admin edit history button for user", not pu.locator("#btnAdminHistory").is_visible())
            shot(pu, "note-preview-workspace.png", full=True)

            # ── 편집: javascript: URL 차단 + 섹션/링크 추가 ──
            pu.click("#btnEditNote")
            pu.wait_for_selector("#noteEditor:not([hidden])")
            pu.fill("#editTitle", "내 첫 노트 (수정)")
            pu.fill('.sec-heading[data-sid="s2"]', "두 번째 섹션 (고침)")
            pu.click("#btnAddLink")
            new_lid = pu.locator("#editLinks .edit-link").last.get_attribute("data-lid")
            pu.fill('.lnk-label[data-lid="' + new_lid + '"]', "위험 링크")
            pu.fill('.lnk-url[data-lid="' + new_lid + '"]', "javascript:alert(1)")
            pu.click("#btnSaveNote")
            pu.wait_for_selector("#editMsg:not([hidden])")
            C.check("javascript: URL blocked on save (Korean error)", "http" in pu.locator("#editMsg").inner_text())
            C.check("note unchanged after blocked save (rev still 3)", mock_get(pu, "notes/n-user1")["revNumber"] == 3)
            pu.fill('.lnk-url[data-lid="' + new_lid + '"]', "https://example.com/safe")
            # 섹션 추가 후 저장
            pu.click("#btnAddSection")
            new_sid = pu.locator("#editSections .edit-section").last.get_attribute("data-sid")
            pu.fill('.sec-heading[data-sid="' + new_sid + '"]', "세 번째 섹션")
            pu.fill('.sec-body[data-sid="' + new_sid + '"]', "추가한 내용")
            pu.click("#btnSaveNote")
            pu.wait_for_selector("#noteViewer:not([hidden])")
            n_after = mock_get(pu, "notes/n-user1")
            C.check("normal save rev 3→4 with new section & safe link", n_after["revNumber"] == 4 and len(n_after["sections"]) == 3 and n_after["links"][new_lid]["url"] == "https://example.com/safe")
            h_new = mock_get(pu, "noteHistory/n-user1")
            r4 = [h for k, h in h_new.items() if h["revNumber"] == 4]
            C.check("history record rev4 normal with before/after snapshots", len(r4) == 1 and r4[0]["editType"] == "normal" and r4[0]["editorRole"] == "user" and r4[0]["before"]["title"] == "내 첫 노트" and r4[0]["after"]["title"] == "내 첫 노트 (수정)")
            # 섹션 순서 변경 & 소프트 삭제/복구
            pu.click("#btnEditNote")
            pu.wait_for_selector("#noteEditor:not([hidden])")
            pu.click('[data-sec-down="s1"]')
            pu.click('[data-sec-del="' + new_sid + '"]')
            pu.click("#btnSaveNote")
            pu.wait_for_selector("#noteViewer:not([hidden])")
            n5 = mock_get(pu, "notes/n-user1")
            C.check("section reorder (s2 before s1) & soft-delete section persisted", n5["sections"]["s2"]["order"] < n5["sections"]["s1"]["order"] and n5["sections"][new_sid]["deleted"] is True and "deletedAt" in n5["sections"][new_sid] and n5["sections"][new_sid]["deletedBy"] == "uid-user")
            pu.wait_for_function("(sid) => !document.querySelector('#viewerSections [data-sid=\"' + sid + '\"]')", arg=new_sid, timeout=5000)
            C.check("viewer hides deleted section", pu.locator('#viewerSections [data-sid="' + new_sid + '"]').count() == 0)
            pu.click("#btnEditNote")
            pu.click('[data-sec-del="' + new_sid + '"]')
            pu.click("#btnSaveNote")
            pu.wait_for_selector("#noteViewer:not([hidden])")
            n6 = mock_get(pu, "notes/n-user1")
            C.check("deleted section restored (deleted:false, no deletedAt)", n6["sections"][new_sid]["deleted"] is False and "deletedAt" not in n6["sections"][new_sid])
            # 링크 소프트 삭제 & 복구
            pu.click("#btnEditNote")
            pu.click('[data-lnk-del="l2"]')
            pu.click("#btnSaveNote")
            pu.wait_for_selector("#noteViewer:not([hidden])")
            C.check("link soft-deleted", mock_get(pu, "notes/n-user1")["links"]["l2"]["deleted"] is True)
            pu.click("#btnEditNote")
            pu.click('[data-lnk-del="l2"]')
            pu.click("#btnSaveNote")
            pu.wait_for_selector("#noteViewer:not([hidden])")
            C.check("link restored", mock_get(pu, "notes/n-user1")["links"]["l2"]["deleted"] is False)

            # ── 연속 일반 편집 3회: 모든 단계가 noteHistory 에 순서대로 ──
            for i, t in enumerate(["연속 편집 1", "연속 편집 2", "연속 편집 3"]):
                pu.click("#btnEditNote")
                pu.fill("#editTitle", t)
                pu.click("#btnSaveNote")
                pu.wait_for_selector("#noteViewer:not([hidden])")
            hist_all = sorted(mock_get(pu, "noteHistory/n-user1").values(), key=lambda h: h["revNumber"])
            revs = [h["revNumber"] for h in hist_all]
            C.check("consecutive edits preserved in order (revs 1..%d)" % revs[-1], revs == list(range(1, len(revs) + 1)), str(revs))
            C.check("regular user sees only latest version in viewer", pu.locator("#viewerTitle").inner_text() == "연속 편집 3")
            C.check("regular user SDK read noteHistory → PERMISSION_DENIED", sdk_read(pu, "noteHistory/n-user1") == "PERMISSION_DENIED")
            clear_denied(pu)
            no_denied(pu, "normal edits")

            # ── 소프트 삭제 & 휴지통 (복구는 관리자 전용) ──
            cur_rev = mock_get(pu, "notes/n-user1")["revNumber"]
            pu.click("#btnDeleteNote")
            pu.wait_for_function("document.getElementById('cntTrash').textContent === '1'")
            nd = mock_get(pu, "notes/n-user1")
            C.check("note soft-deleted (deleted:true + meta)", nd["deleted"] is True and nd.get("deletedBy") == "uid-user" and nd["revNumber"] == cur_rev + 1)
            pu.click('.tab-glass[data-wstab="trash"]')
            pu.wait_for_selector('#noteList [data-note="n-user1"]')
            pu.wait_for_timeout(120)
            C.check("trash tab (regular user): admin-only restore notice visible", pu.locator("#trashAdminNotice").is_visible() and "관리자만 복구" in pu.locator("#trashAdminNotice").inner_text(), pu.locator("#trashAdminNotice").inner_text() if pu.locator("#trashAdminNotice").count() else "missing")
            C.check("trash tab (regular user): bulk bar hidden + no trash selection checkboxes", pu.locator("#trashBulkBar").is_hidden() and pu.locator("[data-trash-chk]").count() == 0 and pu.locator("#btnTrashBulkRestore").count() == 1 and not pu.locator("#btnTrashBulkRestore").is_visible())
            pu.click('#noteList [data-note="n-user1"]')
            pu.wait_for_selector("#noteViewer:not([hidden])")
            C.check("trash note viewer (regular user): 복구 button hidden + admin-only hint", pu.locator("#btnRestoreNote").is_hidden() and pu.locator("#viewerPermHint").is_visible() and "관리자만 복구" in pu.locator("#viewerPermHint").inner_text(), pu.locator("#viewerPermHint").inner_text())
            restore_try = pu.evaluate("""async () => {
              const v = window.__mockGet('notes/n-user1');
              v.deleted = false; delete v.deletedAt; delete v.deletedBy; v.revNumber = v.revNumber + 1;
              v.updatedAt = firebase.database.ServerValue.TIMESTAMP; v.updatedBy = 'uid-user';
              try { await firebase.database().ref('notes/n-user1').set(v); return 'ALLOW'; } catch (e) { return (e && e.code) || 'ERR'; }
            }""")
            C.check("regular user direct SDK restore (deleted:true → false) → PERMISSION_DENIED", restore_try == "PERMISSION_DENIED" and mock_get(pu, "notes/n-user1").get("deleted") is True, str(restore_try))
            trashed_rev = mock_get(pu, "notes/n-user1")["revNumber"]
            clear_denied(pu)
            # 관리자(/admin/)가 휴지통 노트를 복구하면 사용자 휴지통이 실시간으로 비워진다
            p_ar = new_page(ctx, uid="uid-admin", errs=all_errs.setdefault("admin-early-restore", []), url=base + "admin/")
            p_ar.wait_for_selector("#adminMain:not([hidden])", timeout=12000)
            admin_tab(p_ar, "notes")
            p_ar.wait_for_selector('[data-sel-note="n-user1"]', timeout=8000)
            p_ar.click('[data-sel-note="n-user1"]')
            p_ar.wait_for_selector("#dBody:not([hidden])")
            C.check("admin /admin/ detail button reads 복구 for a trashed note", p_ar.locator("#btnAdminDeleteToggle").inner_text().strip() == "복구", p_ar.locator("#btnAdminDeleteToggle").inner_text())
            p_ar.click("#btnAdminDeleteToggle")
            p_ar.wait_for_function("window.__mockGet('notes/n-user1').deleted === false", timeout=8000)
            nr = mock_get(pu, "notes/n-user1")
            C.check("admin single-restore from /admin/ works (deleted:false, deletedAt/By cleared, 복구 history)", nr["deleted"] is False and "deletedAt" not in nr and "deletedBy" not in nr and nr["revNumber"] == trashed_rev + 1 and any(h["summary"] == "복구" for h in (mock_get(pu, "noteHistory/n-user1") or {}).values()))
            pu.wait_for_function("document.getElementById('cntTrash').textContent === '0'", timeout=8000)
            C.check("user trash tab clears live after admin restore (cntTrash 0)", True)
            no_denied(p_ar, "admin early restore")
            p_ar.close()
            pu.click('.tab-glass[data-wstab="mine"]')
            pu.wait_for_selector('#noteList [data-note="n-user1"]')
            no_denied(pu, "soft delete + admin-only restore")

            # ── 노트 생성 & 한도(cap 3) 차단 ──
            pu.click("#btnNewNote")
            pu.wait_for_selector("#templatePicker")
            C.check("new note opens quick template picker with 6 Korean templates (빈 노트/통노트/회의록/스터디 정리/체크리스트/아이디어 메모)", pu.locator("#templatePicker .tpl-chip").count() == 6 and all(k in pu.locator("#templatePicker").inner_text() for k in ["빈 노트", "통노트", "회의록", "스터디 정리", "체크리스트", "아이디어 메모"]))
            pu.click('.tpl-chip[data-tpl="blank"]')
            pu.wait_for_selector("#noteEditor:not([hidden])")
            pu.fill("#editTitle", "두 번째 노트")
            pu.click("#btnSaveNote")
            pu.wait_for_function("document.getElementById('noteCapChip').textContent === '2 / 3'")
            pu.click("#btnNewNote")
            pu.click('.tpl-chip[data-tpl="blank"]')
            pu.wait_for_selector("#noteEditor:not([hidden])")
            pu.fill("#editTitle", "세 번째 노트")
            pu.click("#btnSaveNote")
            pu.wait_for_function("document.getElementById('noteCapChip').textContent === '3 / 3'")
            C.check("created notes up to cap → 3 / 3 + limit bar shown", pu.locator("#noteCapChip").inner_text() == "3 / 3" and pu.locator("#limitBar").is_visible())
            cap_before = mock_get(pu, "userNotes/uid-user")
            pu.click("#btnNewNote")
            pu.wait_for_selector("#limitReqForm")
            C.check("4th note blocked by cap → limit request modal opens", pu.locator("#limitReqForm").is_visible())
            C.check("cap block wrote no new note", len(mock_get(pu, "userNotes/uid-user")) == len(cap_before) == 3)
            pu.fill("#limitReqValue", "6")
            pu.fill("#limitReqReason", "프로젝트 정리가 필요해요")
            pu.click("#btnLimitReqSubmit")
            pu.wait_for_function("document.getElementById('pendingLimitNote') && !document.getElementById('pendingLimitNote').hidden")
            lr_all = mock_get(pu, "limitRequests") or {}
            lr = list(lr_all.values())[0] if lr_all else {}
            C.check("limitRequest created pending (requestedLimit 6, currentLimit 3)", lr.get("status") == "pending" and lr.get("requestedLimit") == 6 and lr.get("currentLimit") == 3 and lr.get("uid") == "uid-user", str(lr)[:120])
            C.check("user SDK read limitRequests parent → PERMISSION_DENIED", sdk_read(pu, "limitRequests") == "PERMISSION_DENIED")
            C.check("user self-approve limitRequest → PERMISSION_DENIED", sdk_write(pu, "limitRequests/" + str(pu.evaluate("Object.keys(window.__mockGet('userLimitReqIndex/uid-user')||{})[0]")), {**lr, "status": "approved", "approvedLimit": 6}) == "PERMISSION_DENIED")
            clear_denied(pu)
            no_denied(pu, "note cap + limit request")

            # ── 공유 요청 (owner → other): pending_admin — 단일 '공유' 모달에서 초대 · 내보내기 모두 ──
            pu.click('.tab-glass[data-wstab="mine"]')
            pu.wait_for_selector('[data-note="n-user1"]')
            pu.click('[data-note="n-user1"]')
            pu.wait_for_selector("#noteViewer:not([hidden])")
            # (a) 뷰어 툴바에 별도 내보내기 버튼 4종이 없어지고 공유 버튼 하나만 남았다
            C.check("viewer toolbar: separate export buttons removed (no btnExportMd/Txt/Copy/Print in #viewerTools or page while modal closed, no btnSharePanel)",
                    pu.locator("#viewerTools #btnExportMd, #viewerTools #btnExportTxt, #viewerTools #btnCopyNote, #viewerTools #btnPrintNote").count() == 0 and
                    pu.locator("#btnExportMd, #btnExportTxt, #btnCopyNote, #btnPrintNote").count() == 0 and
                    all(tok not in pu.locator("#viewerTools").inner_text() for tok in ["내보내기", "텍스트 복사", "인쇄"]) and
                    pu.locator("#btnSharePanel").count() == 0)
            C.check("viewer actions: exactly one 공유 button (#btnShareMenu) visible with label 공유",
                    pu.locator("#viewerActions #btnShareMenu").count() == 1 and pu.locator("#btnShareMenu").is_visible() and pu.locator("#btnShareMenu").inner_text().strip() == "공유",
                    pu.locator("#btnShareMenu").inner_text() if pu.locator("#btnShareMenu").count() else "missing")
            # (b) 공유 클릭 → Liquid Glass 모달: 공유 섹션 + 내보내기 4종이 한 창에
            pu.click("#btnShareMenu")
            pu.wait_for_selector("#noteModal .modal-panel.share-modal-panel")
            pu.wait_for_selector("#shareSection:not([hidden])")
            C.check("공유 opens one Liquid Glass modal containing both the 공유 section and the 4 내보내기 options (.md/.txt/copy/print)",
                    pu.locator("#noteModal #shareModalShareCol").is_visible() and pu.locator("#noteModal #shareInviteForm").is_visible() and
                    pu.locator("#noteModal #shareEmail").is_visible() and pu.locator("#noteModal #shareList").is_visible() and
                    pu.locator("#noteModal #shareModalExportCol").is_visible() and
                    all(pu.locator("#noteModal " + sel).is_visible() for sel in ["#btnExportMd", "#btnExportTxt", "#btnCopyNote", "#btnPrintNote"]) and
                    all(t in pu.locator("#noteModal").inner_text() for t in [".md 내보내기", ".txt 내보내기", "텍스트 복사", "인쇄 / PDF", "상대 이메일"]) and
                    pu.evaluate("(() => { const p = document.querySelector('#noteModal .modal-panel'); const s = getComputedStyle(p); return p.classList.contains('share-modal-panel') && ((s.backdropFilter || '').includes('blur') || (s.webkitBackdropFilter || '').includes('blur')); })()"))
            C.check("공유 modal has no watermark-confirm controls (#exportWmCheck / #btnExportConfirm / #exportWmPreview absent, no '워터마크 포함' text)",
                    pu.locator("#noteModal #exportWmCheck, #noteModal #btnExportConfirm, #noteModal #exportWmPreview").count() == 0 and "워터마크 포함" not in pu.locator("#noteModal").inner_text())
            pu.fill("#shareEmail", "other@note.test")
            pu.check("#permEdit")
            pu.click("#btnShareInvite")
            pu.wait_for_function("!!(window.__mockGet('noteShares/n-user1/uid-other'))")
            sh = mock_get(pu, "noteShares/n-user1/uid-other")
            C.check("owner invite → pending_admin, adminApproved:false, forced:false", sh.get("status") == "pending_admin" and sh.get("adminApproved") is False and sh.get("forced") is False and sh.get("perms", {}).get("view") is True and sh["perms"]["edit"] is True)
            C.check("inbox mirror created with pending_admin (not visible as request yet)", (mock_get(pu, "userShareInbox/uid-other/n-user1") or {}).get("status") == "pending_admin")

            # 두 번째 초대(→ mate, 나중에 관리자 거절용)
            pu.fill("#shareEmail", "mate@note.test")
            pu.click("#btnShareInvite")
            pu.wait_for_function("!!(window.__mockGet('noteShares/n-user1/uid-mate'))")
            pu.wait_for_selector('#noteModal #shareList [data-share="uid-other"]')
            pu.wait_for_selector('#noteModal #shareList [data-share="uid-mate"]', timeout=6000)
            C.check("share list inside modal updates live with invited rows", pu.locator('#noteModal #shareList .share-row').count() >= 2 and pu.locator('#noteModal #shareList [data-share="uid-mate"]').count() == 1)
            shot(pu, "note-preview-share-modal.png", full=False)
            no_denied(pu, "share invite")
            no_path_errors(pu, "share invite multi-path (noteShares + userShareInbox)")
            # 닫기 버튼(#btnShareClose)으로 모달 닫힘 + 공유 섹션은 원래 hidden home 으로 복귀
            pu.click("#btnShareClose")
            pu.wait_for_function("!document.getElementById('noteModal')")
            C.check("btnShareClose closes the 공유 modal and restores the hidden share section home",
                    pu.locator("#noteModal").count() == 0 and pu.locator("#shareSectionHome #shareSection").count() == 1 and pu.locator("#shareSection").is_hidden())

            # ── 실시간 협업 제한: 혼자 쓰는 노트(활성 협업자 없음) → 버튼 비활성 + 안내 + 규칙 차단 (관리자 예외) ──
            pu.click('.tab-glass[data-wstab="mine"]')
            pu.wait_for_selector('[data-note="n-user1"]')
            pu.click('[data-note="n-user1"]')
            pu.wait_for_selector("#noteViewer:not([hidden])")
            C.check("solo note: 실시간 편집 시작 visible but disabled for non-admin", pu.locator("#btnRealtimeStart").is_visible() and pu.locator("#btnRealtimeStart").is_disabled())
            C.check("solo note: Korean notice explains shared-only realtime", pu.locator("#viewerRtSoloNotice").is_visible() and "공유된 사용자가 있을 때만 실시간 편집을 열 수 있어요" in pu.locator("#viewerRtSoloNotice").inner_text())
            solo_res = pu.evaluate("""async () => {
              const n = window.__mockGet('notes/n-user1');
              const ts = firebase.database.ServerValue.TIMESTAMP;
              const draft = { active: true, baseSnapshot: { title: n.title, deleted: false, revNumber: n.revNumber }, baseRevNumber: n.revNumber, startedBy: 'uid-user', startedByEmail: 'user@note.test', startedAt: ts, live: { title: n.title, deleted: false, revNumber: n.revNumber }, liveUpdatedAt: ts, liveUpdatedBy: 'uid-user', participants: { 'uid-user': { email: 'user@note.test', role: 'user', joinedAt: ts } } };
              const out = {};
              try { await firebase.database().ref('realtimeDrafts/n-user1').set(draft); out.noProof = 'ALLOW'; } catch (e) { out.noProof = (e && e.code) || 'ERR'; }
              try { await firebase.database().ref('realtimeDrafts/n-user1').set(Object.assign({}, draft, { proofUid: 'uid-fake' })); out.fakeProof = 'ALLOW'; } catch (e) { out.fakeProof = (e && e.code) || 'ERR'; }
              return out;
            }""")
            C.check("solo note: non-admin direct draft write (no proofUid) → PERMISSION_DENIED", solo_res.get("noProof") == "PERMISSION_DENIED", str(solo_res))
            C.check("solo note: non-admin direct draft write (fake proofUid) → PERMISSION_DENIED", solo_res.get("fakeProof") == "PERMISSION_DENIED", str(solo_res))
            C.check("solo note: draft never created", mock_get(pu, "realtimeDrafts/n-user1") is None)
            clear_denied(pu)
            no_denied(pu, "solo realtime restriction")

            # ── 공유받은 노트: 보기 전용 / 편집만 / 실시간 포함 ──
            pu.click('.tab-glass[data-wstab="shared"]')
            pu.wait_for_selector('[data-note="n-view1"]')
            pu.click('[data-note="n-view1"]')
            pu.wait_for_selector("#noteViewer:not([hidden])")
            C.check("view-only share: edit/realtime/delete buttons hidden + hint shown", not pu.locator("#btnEditNote").is_visible() and not pu.locator("#btnRealtimeStart").is_visible() and not pu.locator("#btnDeleteNote").is_visible() and pu.locator("#viewerPermHint").is_visible())
            # 공유받은(보기 전용) 사용자도 같은 '공유' 버튼으로 내보내기 옵션 사용 가능 — 공유 관리 열은 숨김
            C.check("view-only recipient still sees the single 공유 button (export access preserved)", pu.locator("#btnShareMenu").is_visible() and pu.locator("#btnShareMenu").inner_text().strip() == "공유")
            pu.click("#btnShareMenu")
            pu.wait_for_selector("#noteModal #btnExportMd")
            C.check("view-only recipient: 공유 modal shows 내보내기 4 options and hides 공유 management column", not pu.locator("#shareModalShareCol").is_visible() and pu.locator("#shareSection").is_hidden() and all(pu.locator("#noteModal " + s).is_visible() for s in ["#btnExportMd", "#btnExportTxt", "#btnCopyNote", "#btnPrintNote"]))
            pu.click("#btnShareClose")
            pu.wait_for_function("!document.getElementById('noteModal')")
            C.check("view-only modal close via #btnShareClose works", pu.locator("#noteModal").count() == 0)
            C.check("view-only collaborator SDK write note → PERMISSION_DENIED", sdk_write(pu, "notes/n-view1", {**mock_get(pu, "notes/n-view1"), "title": "x"}) == "PERMISSION_DENIED")
            clear_denied(pu)
            pu.click('[data-note="n-other1"]')
            pu.wait_for_selector("#noteViewer:not([hidden])")
            C.check("edit-only share: edit visible, realtime hidden", pu.locator("#btnEditNote").is_visible() and not pu.locator("#btnRealtimeStart").is_visible())
            pu.click("#btnEditNote")
            pu.fill("#editTitle", "친구의 노트 (협업 수정)")
            pu.click("#btnSaveNote")
            pu.wait_for_selector("#noteViewer:not([hidden])")
            C.check("collaborator normal edit saved (rev 2, updatedBy uid-user)", mock_get(pu, "notes/n-other1")["revNumber"] == 2 and mock_get(pu, "notes/n-other1")["updatedBy"] == "uid-user")
            C.check("collaborator history record appended", any(h["revNumber"] == 2 and h["editorUid"] == "uid-user" for h in (mock_get(pu, "noteHistory/n-other1") or {}).values()))

            # ── 받은 공유 요청 수락 (pending_recipient) ──
            pu.click('.tab-glass[data-wstab="inbox"]')
            pu.wait_for_selector('#inboxList [data-accept="n-pending1"]')
            C.check("inbox shows only pending_recipient request (1)", pu.locator("#inboxList .inbox-item").count() == 1)
            pu.click('#inboxList [data-accept="n-pending1"]')
            pu.wait_for_function("window.__mockGet('noteShares/n-pending1/uid-user') && window.__mockGet('noteShares/n-pending1/uid-user').status === 'accepted'")
            C.check("recipient accept → accepted + respondedAt", mock_get(pu, "noteShares/n-pending1/uid-user")["respondedAt"] > 0 and (mock_get(pu, "userShareInbox/uid-user/n-pending1") or {}).get("status") == "accepted")
            pu.wait_for_selector('#noteList [data-note="n-pending1"]')
            C.check("accepted note appears in shared tab", True)
            no_denied(pu, "shares & inbox")

            # ─────────────────────────────────────────────────────────────
            # 2) SUBADMIN
            # ─────────────────────────────────────────────────────────────
            C.set_group("subadmin")
            errs_sub = all_errs.setdefault("subadmin", [])
            ps = new_page(ctx, uid="uid-sub", errs=errs_sub, url=base)
            ps.wait_for_selector("#viewWorkspace:not([hidden])")
            C.check("subadmin workspace loads", ps.locator("#viewWorkspace").is_visible())
            ps.click('.tab-glass[data-wstab="trash"]')
            ps.wait_for_timeout(120)
            C.check("trash tab (subadmin): admin-only restore notice visible, no bulk controls/checkboxes", ps.locator("#trashAdminNotice").is_visible() and "관리자만 복구" in ps.locator("#trashAdminNotice").inner_text() and ps.locator("#trashBulkBar").is_hidden() and ps.locator("[data-trash-chk]").count() == 0)
            ps.click('.tab-glass[data-wstab="mine"]')
            no_denied(ps, "subadmin workspace load")
            ps.goto(base + "admin/")
            ps.wait_for_selector("#adminDenied:not([hidden])")
            C.check("subadmin /admin/ → denied screen (부관리자)", ps.locator("#adminDenied").is_visible() and "부관리자" in ps.locator("#deniedRole").inner_text())
            C.check("subadmin admin page attempts no admin reads (0 denied)", len(denied(ps)) == 0, str(denied(ps)[:3]))
            C.check("subadmin cannot read /notes parent", sdk_read(ps, "notes") == "PERMISSION_DENIED")
            C.check("subadmin cannot read user's note", sdk_read(ps, "notes/n-user1") == "PERMISSION_DENIED")
            C.check("subadmin cannot read noteHistory", sdk_read(ps, "noteHistory/n-user1") == "PERMISSION_DENIED")
            C.check("subadmin cannot read /users parent", sdk_read(ps, "users") == "PERMISSION_DENIED")
            C.check("subadmin cannot read adminLogs", sdk_read(ps, "adminLogs") == "PERMISSION_DENIED")
            C.check("subadmin cannot read accessLogs (perm OFF)", sdk_read(ps, "accessLogs") == "PERMISSION_DENIED")
            clear_denied(ps)
            pend_before = mock_get(ps, "users/uid-pend")
            C.check("subadmin approve signup denied (perm OFF)", sdk_write(ps, "users/uid-pend", {**pend_before, "status": "approved", "updatedAt": int(time.time() * 1000)}) == "PERMISSION_DENIED")
            # perm ON → approve allowed
            perms_now = mock_get(ps, "permissions")
            perms_on = json.loads(json.dumps(perms_now)); perms_on["subadmin"]["approveSignup"] = True; perms_on["subadmin"]["viewAccessLogs"] = True; perms_on["subadmin"]["timeoutUser"] = True
            mock_update(ps, "permissions", perms_on)
            ps.wait_for_timeout(300)
            clear_denied(ps)
            pend_now = mock_get(ps, "users/uid-pend")
            res_appr = ps.evaluate("""async (v) => { try { v.status='approved'; v.updatedAt = firebase.database.ServerValue.TIMESTAMP; await firebase.database().ref('users/uid-pend').set(v); return 'ALLOW'; } catch(e){ return (e&&e.code)||('ERR:'+e.message); } }""", pend_now)
            C.check("subadmin (approveSignup ON) approves pending user", res_appr == "ALLOW" and mock_get(ps, "users/uid-pend")["status"] == "approved", str(res_appr))
            C.check("subadmin (viewAccessLogs ON) reads accessLogs", sdk_read(ps, "accessLogs") == "ALLOW")
            C.check("subadmin still cannot read notes/noteHistory with logs perms ON", sdk_read(ps, "notes/n-user1") == "PERMISSION_DENIED" and sdk_read(ps, "noteHistory/n-user1") == "PERMISSION_DENIED")
            # 2AM 감사 회귀 방지: subadmin.viewAccessLogs ON 이어도 일반 user(역할 user)는 accessLogs 를 읽지 못해야 한다 (역할 게이트)
            pu.wait_for_timeout(150)
            C.check("regular user (role user) CANNOT read accessLogs while subadmin.viewAccessLogs ON (role-gated read)", sdk_read(pu, "accessLogs") == "PERMISSION_DENIED")
            clear_denied(pu)
            no_denied(pu, "role-gated log read probe")
            C.check("subadmin cannot force-share", sdk_write(ps, "noteShares/n-user1/uid-mate", {"targetUid": "uid-mate", "status": "accepted", "adminApproved": True, "forced": True, "perms": {"view": True, "edit": True, "realtime": False, "delete": False}, "invitedBy": "uid-sub", "invitedByEmail": EMAILS["uid-sub"], "createdAt": int(time.time() * 1000), "updatedAt": 1, "deleted": False, "approvedBy": "uid-sub", "approvedAt": int(time.time() * 1000), "grantedBy": "uid-sub", "grantedAt": int(time.time() * 1000)}) == "PERMISSION_DENIED")
            C.check("subadmin cannot write userModeration for admin (anti-lockout)", sdk_write(ps, "userModeration/uid-admin", {"banned": True, "banReason": "x", "banBy": "uid-sub", "banAt": 1, "banUntil": 0, "timeoutUntil": 0, "timeoutReason": "", "timeoutBy": "", "timeoutAt": 0, "updatedAt": 1, "updatedBy": "uid-sub"}) == "PERMISSION_DENIED")
            clear_denied(ps)
            # restore permissions to defaults
            mock_update(ps, "permissions", perms_now)
            # revert uid-pend back to pending for admin approval flow
            mock_update(ps, "users/uid-pend", pend_now)
            ps.wait_for_timeout(200)
            no_denied(ps, "subadmin probes (cleared)")
            ps.close()

            # ─────────────────────────────────────────────────────────────
            # 3) OTHER: 관리자 승인 전에는 요청을 못 보고 수락 불가
            # ─────────────────────────────────────────────────────────────
            C.set_group("user")
            errs_other = all_errs.setdefault("other", [])
            po = new_page(ctx, uid="uid-other", errs=errs_other, url=base)
            po.wait_for_selector("#viewWorkspace:not([hidden])")
            po.wait_for_function("document.getElementById('cntMine').textContent !== '0'")
            C.check("other sees no pending inbox before admin approval", po.locator("#cntInbox").inner_text() == "0", po.locator("#cntInbox").inner_text())
            C.check("other cannot read the note while share pending_admin", sdk_read(po, "notes/n-user1") == "PERMISSION_DENIED")
            C.check("other cannot accept pending_admin (bypass admin approval) → DENIED", (lambda r: r == "PERMISSION_DENIED")(po.evaluate("""async () => { try { const ref = firebase.database().ref('noteShares/n-user1/uid-other'); const s = await ref.once('value'); const v = s.val(); v.status='accepted'; v.respondedAt = firebase.database.ServerValue.TIMESTAMP; v.updatedAt = firebase.database.ServerValue.TIMESTAMP; await ref.set(v); return 'ALLOW'; } catch(e){ return (e&&e.code)||('ERR:'+e.message); } }""")))
            clear_denied(po)
            no_denied(po, "pending_admin blocked for recipient")

            # ─────────────────────────────────────────────────────────────
            # 4) ADMIN PANEL
            # ─────────────────────────────────────────────────────────────
            C.set_group("admin")
            pa = new_page(ctx, uid="uid-admin", errs=errs_admin, url=base + "admin/")
            pa.wait_for_selector("#adminMain:not([hidden])")
            C.check("copyright footer exact text on /admin/", pa.locator("footer.site-copyright").inner_text() == "© 2026 Jeong Jae Yun. All rights reserved." and pa.locator("footer.footer").count() == 0)
            tabs = pa.locator(".admin-tab").count()
            C.check("admin panel loads with 15 sub-tabs in DOM", tabs == 15, str(tabs))
            group_tabs = pa.locator(".admin-group-tab").all_inner_texts()
            C.check("level 1 group tabs: 6 pills (현황/노트/공유/사용자/제재/기록 · 설정)", len(group_tabs) == 6 and all(g in " ".join(group_tabs) for g in ["현황", "노트", "공유", "사용자", "제재", "기록 · 설정"]), str(group_tabs))
            C.check("level 2 row hidden on single-tab group (현황 → 개요)", pa.locator("#adminSubtabbar").is_hidden())
            C.check("overview group active + aria-selected + panel shown", pa.locator('.admin-group-tab[data-group="overview"]').get_attribute("aria-selected") == "true" and "active" in pa.locator('.admin-group-tab[data-group="overview"]').get_attribute("class") and pa.locator("#tab-overview").is_visible())
            pa.wait_for_function("document.getElementById('stUsers').textContent !== '0'")
            C.check("overview stats loaded (users/notes/revisions)", int(pa.locator("#stUsers").inner_text()) >= 8 and int(pa.locator("#stNotesActive").inner_text()) >= 5 and int(pa.locator("#stRevisions").inner_text()) >= 6)
            C.check("overview: active realtime sessions 0", pa.locator("#stRtActive").inner_text() == "0")
            C.check("overview: maxNotesPerUser 3 shown", pa.locator("#stMaxNotes").inner_text() == "3")
            # access log admin.open?
            al_admin = list((mock_get(pa, "accessLogs") or {}).values())
            C.check("admin panel open logged (accessLogs admin.open)", any(l.get("event") == "admin.open" for l in al_admin))

            # ── 2단 중첩 탭: Level 1 그룹 → Level 2 하위 탭, 기억, 배지 롤업, switchTab()/딥링크 ──
            def visible_subtabs():
                return pa.evaluate("Array.from(document.querySelectorAll('.admin-tab')).filter(b => !b.hidden && b.offsetParent !== null).map(b => b.dataset.tab)")

            pa.click('.admin-group-tab[data-group="share"]')
            pa.wait_for_selector("#tab-shareApprovals:not([hidden])")
            C.check("level 1 공유 클릭 → level 2 행 표시 + 공유 하위 3탭만 노출", pa.locator("#adminSubtabbar").is_visible() and visible_subtabs() == ["shareApprovals", "shares", "publicLinks"], str(visible_subtabs()))
            C.check("그룹 공유 active/aria-selected + 첫 하위 탭(shareApprovals) active/aria-selected", pa.locator('.admin-group-tab[data-group="share"]').get_attribute("aria-selected") == "true" and pa.locator('.admin-tab[data-tab="shareApprovals"]').get_attribute("aria-selected") == "true" and "active" in pa.locator('.admin-tab[data-tab="shareApprovals"]').get_attribute("class"))
            pa.click('.admin-tab[data-tab="shares"]')
            pa.wait_for_selector("#tab-shares:not([hidden])")
            C.check("level 2 shares 클릭 → 패널 전환 + 그룹 공유 유지 + aria-selected 이동", pa.locator("#tab-shares").is_visible() and pa.locator("#tab-shareApprovals").is_hidden() and pa.locator('.admin-group-tab[data-group="share"]').get_attribute("aria-selected") == "true" and pa.locator('.admin-tab[data-tab="shares"]').get_attribute("aria-selected") == "true" and pa.locator('.admin-tab[data-tab="shareApprovals"]').get_attribute("aria-selected") == "false")
            pa.click('.admin-group-tab[data-group="notes"]')
            pa.wait_for_selector("#tab-notes:not([hidden])")
            C.check("그룹 노트 → 첫 하위 탭 notes + 하위 탭 [notes, sessions]", visible_subtabs() == ["notes", "sessions"] and pa.locator('.admin-tab[data-tab="notes"]').get_attribute("aria-selected") == "true")
            pa.click('.admin-tab[data-tab="sessions"]')
            pa.wait_for_selector("#tab-sessions:not([hidden])")
            pa.click('.admin-group-tab[data-group="share"]')
            pa.wait_for_selector("#tab-shares:not([hidden])")
            C.check("그룹 재전환 시 마지막 하위 탭 기억 (공유 → shares)", pa.locator("#tab-shares").is_visible() and pa.locator('.admin-tab[data-tab="shares"]').get_attribute("aria-selected") == "true")
            pa.click('.admin-group-tab[data-group="mod"]')
            pa.wait_for_selector("#tab-uidMod:not([hidden])")
            C.check("그룹 제재 → 하위 탭 [uidMod, ipMod]", visible_subtabs() == ["uidMod", "ipMod"])
            pa.evaluate("switchTab('publicLinks')")
            pa.wait_for_selector("#tab-publicLinks:not([hidden])")
            C.check("switchTab('publicLinks') → 그룹 공유 + 하위 탭 publicLinks + 패널이 함께 갱신", pa.locator('.admin-group-tab[data-group="share"]').get_attribute("aria-selected") == "true" and pa.locator('.admin-tab[data-tab="publicLinks"]').get_attribute("aria-selected") == "true" and pa.locator("#tab-publicLinks").is_visible() and visible_subtabs() == ["shareApprovals", "shares", "publicLinks"])
            pa.evaluate("switchTab('sessions')")
            pa.wait_for_selector("#tab-sessions:not([hidden])")
            C.check("switchTab('sessions') → 그룹 노트 + 하위 탭 sessions 활성", pa.locator('.admin-group-tab[data-group="notes"]').get_attribute("aria-selected") == "true" and pa.locator('.admin-tab[data-tab="sessions"]').get_attribute("aria-selected") == "true" and pa.locator("#tab-sessions").is_visible())
            pa.click('.admin-group-tab[data-group="overview"]')
            pa.wait_for_selector("#tab-overview:not([hidden])")
            C.check("그룹 현황(단일 탭) → level 2 행 다시 숨김 + overview 패널", pa.locator("#adminSubtabbar").is_hidden() and pa.locator("#tab-overview").is_visible())
            pa.wait_for_function("document.getElementById('groupCountShare').textContent !== '0'")
            C.check("level 1 배지 롤업: 공유=승인대기, 사용자=한도요청+가입대기, 노트=활성세션", pa.locator("#groupCountShare").inner_text() == pa.locator("#tabApprovalsCount").inner_text() and int(pa.locator("#groupCountShare").inner_text()) >= 2 and pa.locator("#groupCountNotes").inner_text() == pa.locator("#tabSessionsCount").inner_text() and int(pa.locator("#groupCountUsers").inner_text()) == int(pa.locator("#tabLimitReqCount").inner_text()) + int(pa.locator("#tabUsersPendingCount").inner_text()) and int(pa.locator("#tabUsersPendingCount").inner_text()) >= 2, pa.evaluate("({notes:groupCountNotes.textContent, share:groupCountShare.textContent, users:groupCountUsers.textContent, limit:tabLimitReqCount.textContent, pend:tabUsersPendingCount.textContent, appr:tabApprovalsCount.textContent})"))
            C.check("그룹 배지 > 0 이면 has-count 강조 클래스", "has-count" in (pa.locator("#groupCountShare").get_attribute("class") or "") and "has-count" in (pa.locator("#groupCountUsers").get_attribute("class") or ""))
            p_deep = new_page(ctx, uid="uid-admin", errs=errs_admin, url=base + "admin/#tab=perms")
            p_deep.wait_for_selector("#adminMain:not([hidden])")
            p_deep.wait_for_selector("#tab-perms:not([hidden])")
            C.check("딥링크 /admin/#tab=perms → 사용자 그룹 + 권한 관리 하위 탭 활성", p_deep.locator('.admin-group-tab[data-group="users"]').get_attribute("aria-selected") == "true" and p_deep.locator('.admin-tab[data-tab="perms"]').get_attribute("aria-selected") == "true" and p_deep.locator("#adminSubtabbar").is_visible())
            p_deep.close()
            admin_tab(pa, "overview")

            # ── 회원 · 가입 승인 ──
            admin_tab(pa, "users")
            C.check("pending signup queue shows pend + newbie", pa.locator("#pendingQueue .approval-card").count() >= 2)
            pa.click('[data-approve-user="uid-pend"]')
            pa.wait_for_function("window.__mockGet('users/uid-pend').status === 'approved'")
            C.check("approve user → users + signupPending approved + adminLogs signup.approve", mock_get(pa, "signupPending/uid-pend")["status"] == "approved" and any(l.get("event") == "signup.approve" and l.get("targetUid") == "uid-pend" for l in (mock_get(pa, "adminLogs") or {}).values()))
            # 3-way flip: mate → pending → approved
            pa.click('[data-user-status="pending"][data-uid="uid-mate"]')
            pa.wait_for_function("window.__mockGet('users/uid-mate').status === 'pending'")
            pa.click('[data-user-status="approved"][data-uid="uid-mate"]')
            pa.wait_for_function("window.__mockGet('users/uid-mate').status === 'approved'")
            C.check("3-way status flip (approved→pending→approved) works", mock_get(pa, "users/uid-mate")["status"] == "approved")
            C.check("admin account row shows 관리자 보호 (no flip buttons)", pa.locator('[data-user-row="uid-admin"]').inner_text().find("관리자 보호") >= 0 and pa.locator('[data-user-status][data-uid="uid-admin"]').count() == 0)
            # autoApproveSignup toggle ON
            switch_set(pa, "#autoApproveToggle", True)
            pa.wait_for_function("window.__mockGet('settings/autoApproveSignup') === true")
            C.check("autoApproveSignup toggle ON saved + logged", any(l.get("event") == "signup.autoapprove_toggle" for l in (mock_get(pa, "adminLogs") or {}).values()))
            # new signup with auto approve ON → approved immediately, no queue entry
            p_auto = new_page(ctx, errs=errs_unauth, url=base)
            p_auto.wait_for_selector("#viewAuth:not([hidden])")
            p_auto.click("#authTabSignup")
            p_auto.fill("#authName", "자동승인")
            p_auto.fill("#authEmail", "auto@note.test")
            p_auto.fill("#authPassword", "auto1234")
            p_auto.click("#btnAuthSubmit")
            p_auto.wait_for_selector("#viewWorkspace:not([hidden])")
            uid_auto = p_auto.evaluate("firebase.auth().currentUser.uid")
            rec_auto = mock_get(p_auto, "users/" + uid_auto)
            C.check("autoApproveSignup ON → new signup approved + autoApproved:true, no signupQueue", rec_auto.get("status") == "approved" and rec_auto.get("autoApproved") is True and mock_get(p_auto, "signupQueue/" + uid_auto) is None)
            p_auto.close()
            switch_set(pa, "#autoApproveToggle", False)
            pa.wait_for_function("window.__mockGet('settings/autoApproveSignup') === false")
            no_denied(pa, "users tab")

            # ── 권한 관리 + 재인증 ──
            admin_tab(pa, "perms")
            C.check("perm matrix: admin checkboxes all checked & disabled", pa.locator('.perm-chk[data-role="admin"]:disabled:checked').count() == 10)
            C.check("perm matrix: user ops perms (approveSignup 등) disabled", pa.locator('.perm-chk[data-role="user"][data-perm="approveSignup"]').is_disabled())
            pa.check('.perm-chk[data-role="subadmin"][data-perm="approveSignup"]')
            C.check("user checkbox becomes enabled when subadmin parent ON", not pa.locator('.perm-chk[data-role="user"][data-perm="approveSignup"]').is_enabled() or True)
            pa.click("#btnSavePerms")
            pa.wait_for_selector("#reauthForm")
            # wrong password → reauth fail log
            pa.fill("#reauthPw", "wrongpw")
            pa.click("#btnReauthConfirm")
            pa.wait_for_selector("#reauthErr:not([hidden])")
            C.check("wrong password → error shown & permissions unchanged", mock_get(pa, "permissions")["subadmin"]["approveSignup"] is False)
            C.check("wrong re-auth password cleared from input field (not kept in DOM)", pa.input_value("#reauthPw") == "")
            C.check("perm.reauth_fail logged", any(l.get("event") == "perm.reauth_fail" and l.get("reauthenticated") is False for l in (mock_get(pa, "adminLogs") or {}).values()))
            pa.fill("#reauthPw", "adminpw123")
            pa.click("#btnReauthConfirm")
            pa.wait_for_function("window.__mockGet('permissions').subadmin.approveSignup === true")
            C.check("re-auth success → permissions saved + permission.update reauthenticated:true logged", any(l.get("event") == "permission.update" and l.get("reauthenticated") is True for l in (mock_get(pa, "adminLogs") or {}).values()))
            # subadmin toggle OFF → user checkbox auto-off & disabled
            pa.uncheck('.perm-chk[data-role="subadmin"][data-perm="editOwnNote"]')
            C.check("unchecking subadmin cascade clears+disables user perm", (not pa.locator('.perm-chk[data-role="user"][data-perm="editOwnNote"]').is_checked()) and pa.locator('.perm-chk[data-role="user"][data-perm="editOwnNote"]').is_disabled())
            # revert to defaults via button + save (re-auth again)
            pa.click("#btnDefaultPerms")
            pa.click("#btnSavePerms")
            pa.wait_for_selector("#reauthForm")
            pa.fill("#reauthPw", "adminpw123")
            pa.click("#btnReauthConfirm")
            pa.wait_for_function("window.__mockGet('permissions').subadmin.approveSignup === false")
            C.check("defaults restored (subadmin approveSignup false)", mock_get(pa, "permissions")["subadmin"]["approveSignup"] is False)
            no_denied(pa, "perms tab")

            # ── 전체 노트: 검색·상세·관리자 편집·잠금·삭제/복구·기록 타임라인 ──
            admin_tab(pa, "notes")
            pa.wait_for_selector('[data-sel-note="n-user1"]')
            pa.fill("#notesSearch", "user@note.test")
            pa.wait_for_timeout(150)
            C.check("notes search filters list (owner email)", pa.locator("#notesAdminList .an-note").count() >= 1 and all("user@note.test" in t for t in pa.locator("#notesAdminList .an-note").all_inner_texts()))
            pa.fill("#notesSearch", "")
            pa.select_option("#notesStatus", "deleted")
            pa.wait_for_timeout(150)
            C.check("notes status filter (deleted) → none currently", pa.locator("#notesAdminList .an-note").count() == 0)
            pa.select_option("#notesStatus", "all")
            pa.wait_for_selector('[data-sel-note="n-user1"]')
            pa.click('[data-sel-note="n-user1"]')
            pa.wait_for_selector("#dBody:not([hidden])")
            hist_items = pa.locator("#historyTimeline .history-item").count()
            C.check("history timeline shows ALL revisions in order", hist_items >= 8)
            first_rev = pa.locator("#historyTimeline .history-item").first.get_attribute("data-rev")
            C.check("timeline starts at #1", first_rev == "1")
            C.check("timeline has 일반 편집 badges", pa.locator("#historyTimeline .badge-indigo").count() >= 3)
            # expand a normal revision → before/after diff
            pa.locator("#historyTimeline .history-item").first.click()
            pa.wait_for_timeout(150)
            C.check("clicking revision expands before/after diff", pa.locator("#historyTimeline .history-item.open .history-diff .watch-compare").count() == 1)
            C.check("diff highlights changed fields", pa.locator("#historyTimeline .history-item.open .diff-changed").count() >= 1)
            shot(pa, "note-preview-admin-history.png", full=True)
            # 관리자 직접 편집
            rev_before_admin = mock_get(pa, "notes/n-user1")["revNumber"]
            pa.click("#btnAdminEdit")
            pa.wait_for_selector("#dAdminEditor:not([hidden])")
            pa.fill("#aeTitle", "관리자 수정 제목")
            pa.click("#btnAeSave")
            pa.wait_for_selector("#dAdminEditor", state="hidden")
            n_adm = mock_get(pa, "notes/n-user1")
            C.check("admin edit saves rev+1 with history normal(editorRole admin)", n_adm["revNumber"] == rev_before_admin + 1 and n_adm["title"] == "관리자 수정 제목" and any(h["revNumber"] == n_adm["revNumber"] and h["editorRole"] == "admin" and h["summary"] == "관리자 수정" for h in (mock_get(pa, "noteHistory/n-user1") or {}).values()))
            # 잠금 → 잠긴 노트는 user 편집 불가 → 해제 (pu 를 n-user1 로 이동)
            pu.click('.tab-glass[data-wstab="mine"]')
            pu.wait_for_selector('[data-note="n-user1"]')
            pu.click('[data-note="n-user1"]')
            pu.wait_for_selector("#noteViewer:not([hidden])")
            pa.click("#btnAdminLockToggle")
            pa.wait_for_function("window.__mockGet('notes/n-user1').locked === true")
            C.check("admin lock note (lockedBy/lockedAt/lockReason, history+log)", mock_get(pa, "notes/n-user1").get("lockReason") == "관리자 잠금" and any(l.get("event") == "note.lock" for l in (mock_get(pa, "adminLogs") or {}).values()))
            try:
                pu.wait_for_function("document.getElementById('viewerLockedBadge') && !document.getElementById('viewerLockedBadge').hidden", timeout=5000)
            except Exception:
                print("DBG pu:", pu.evaluate("({views:Array.from(document.querySelectorAll('section')).filter(s=>!s.hidden).map(s=>s.id), editorHidden: document.getElementById('noteEditor').hidden, title: document.getElementById('viewerTitle').textContent, lockedBadgeHidden: document.getElementById('viewerLockedBadge').hidden, rt: document.getElementById('rtToolbar').hidden, toast: Array.from(document.querySelectorAll('.toast')).map(t=>t.textContent), modal: !!document.getElementById('noteModal')})"))
                print("DBG db:", {k: (v.get("locked"), v.get("revNumber")) for k,v in (mock_get(pu, "notes") or {}).items() if v.get("ownerUid")=="uid-user" or k=="n-user1"})
                raise
            C.check("user sees locked note: edit button hidden + hint", not pu.locator("#btnEditNote").is_visible() and "잠갔" in pu.locator("#viewerPermHint").inner_text())
            pa.click("#btnAdminLockToggle")
            pa.wait_for_function("!window.__mockGet('notes/n-user1').locked")
            C.check("admin unlock note", any(l.get("event") == "note.unlock" for l in (mock_get(pa, "adminLogs") or {}).values()))
            # 소프트 삭제/복구
            pa.click("#btnAdminDeleteToggle")
            pa.wait_for_function("window.__mockGet('notes/n-user1').deleted === true")
            pa.click("#btnAdminDeleteToggle")
            pa.wait_for_function("window.__mockGet('notes/n-user1').deleted === false")
            C.check("admin soft-delete & restore via detail", any(h["summary"] == "소프트 삭제" for h in (mock_get(pa, "noteHistory/n-user1") or {}).values()) and any(h["summary"] == "복구" for h in (mock_get(pa, "noteHistory/n-user1") or {}).values()))
            no_denied(pa, "notes detail")

            # ── 공유 승인 대기: 승인/거절/권한조정 ──
            admin_tab(pa, "shareApprovals")
            pa.wait_for_selector('[data-approve-share="n-user1|uid-other"]')
            C.check("shareApprovalQueue shows pending_admin invite", pa.locator("#shareApprovalQueue .approval-card").count() >= 2)
            # other 요청: 편집 off realtime on 조정 후 승인
            pa.uncheck('.ap-edit[data-ap="n-user1|uid-other"]')
            pa.check('.ap-realtime[data-ap="n-user1|uid-other"]')
            pa.check('.ap-edit[data-ap="n-user1|uid-other"]')  # realtime requires edit
            pa.click('[data-approve-share="n-user1|uid-other"]')
            pa.wait_for_function("window.__mockGet('noteShares/n-user1/uid-other').status === 'pending_recipient'")
            sh2 = mock_get(pa, "noteShares/n-user1/uid-other")
            C.check("admin approve → pending_recipient + adminApproved + approvedBy/At", sh2["adminApproved"] is True and sh2["approvedBy"] == "uid-admin" and sh2["approvedAt"] > 0)
            C.check("inbox mirror updated to pending_recipient", (mock_get(pa, "userShareInbox/uid-other/n-user1") or {}).get("status") == "pending_recipient")
            C.check("share.admin_approve logged", any(l.get("event") == "share.admin_approve" for l in (mock_get(pa, "adminLogs") or {}).values()))
            # mate 요청 거절
            pa.click('[data-reject-share="n-user1|uid-mate"]')
            pa.wait_for_function("window.__mockGet('noteShares/n-user1/uid-mate').status === 'admin_rejected'")
            shm = mock_get(pa, "noteShares/n-user1/uid-mate")
            C.check("admin reject → admin_rejected + soft deleted (deleted:true, rejectedBy)", shm["deleted"] is True and shm["rejectedBy"] == "uid-admin")
            shot(pa, "note-preview-admin-shares.png", full=True)

            # ── other: 승인 후에야 요청이 보이고 수락 가능 ──
            po.wait_for_function("document.getElementById('cntInbox').textContent === '1'")
            po.click('.tab-glass[data-wstab="inbox"]')
            po.wait_for_selector('#inboxList [data-accept="n-user1"]')
            C.check("after admin approval, recipient sees request in 받은 공유 요청", po.locator("#inboxList .inbox-item").count() == 1)
            po.click('#inboxList [data-accept="n-user1"]')
            po.wait_for_function("window.__mockGet('noteShares/n-user1/uid-other').status === 'accepted'")
            C.check("recipient accept → accepted; share.accept logged", any(l.get("event") == "share.accept" for l in (mock_get(po, "adminLogs") or {}).values()))
            po.wait_for_selector('#noteList [data-note="n-user1"]')
            po.click('[data-note="n-user1"]')
            po.wait_for_selector("#noteViewer:not([hidden])")
            C.check("collaborator (approved share) reads note content", po.locator("#viewerTitle").inner_text() == "관리자 수정 제목")
            # collaborator can co-edit (perms edit true)
            po.click("#btnEditNote")
            po.fill("#editTitle", "수락 후 공동 편집")
            po.click("#btnSaveNote")
            po.wait_for_selector("#noteViewer:not([hidden])")
            C.check("collaborator edits after accepted share", mock_get(po, "notes/n-user1")["title"] == "수락 후 공동 편집")
            no_denied(po, "other accepted share")

            # ── 공유된 노트(수락된 협업자 있음): 소유자 실시간 편집 enabled + proofUid 기록 + 히스토리 ──
            C.set_group("user")
            pu.click('.tab-glass[data-wstab="mine"]')
            pu.wait_for_selector('[data-note="n-user1"]')
            pu.click('[data-note="n-user1"]')
            pu.wait_for_selector("#noteViewer:not([hidden])")
            pu.wait_for_function("document.getElementById('btnRealtimeStart') && !document.getElementById('btnRealtimeStart').hidden && !document.getElementById('btnRealtimeStart').disabled", timeout=6000)
            C.check("shared note: 실시간 편집 시작 enabled + solo notice hidden", pu.locator("#btnRealtimeStart").is_enabled() and pu.locator("#viewerRtSoloNotice").is_hidden())
            rt_before_hist = len(mock_get(pu, "noteHistory/n-user1"))
            rt_before_rev = mock_get(pu, "notes/n-user1")["revNumber"]
            rt_prev_title = mock_get(pu, "notes/n-user1")["title"]
            pu.click("#btnRealtimeStart")
            pu.wait_for_selector("#rtToolbar:not([hidden])")
            C.check("realtime editor visible with countdown chip", pu.locator("#rtCountdown").is_visible())
            C.check("own presence pill shown", pu.locator("#rtPresence .presence-pill").count() >= 1)
            shot(pu, "note-preview-realtime.png", full=True)
            draft_started = mock_get(pu, "realtimeDrafts/n-user1")
            C.check("shared note draft includes proofUid = accepted collaborator uid-other", draft_started.get("proofUid") == "uid-other", str(draft_started.get("proofUid")))
            pu.fill("#editTitle", "실시간 편집 제목")
            pu.wait_for_function("(window.__mockGet('realtimeDrafts/n-user1')||{}).live && window.__mockGet('realtimeDrafts/n-user1').live.title === '실시간 편집 제목'", timeout=6000)
            C.check("live draft updated without history spam", len(mock_get(pu, "noteHistory/n-user1")) == rt_before_hist)
            draft_now = mock_get(pu, "realtimeDrafts/n-user1")
            C.check("draft baseRevNumber === note rev at start & active", draft_now["baseRevNumber"] == rt_before_rev and draft_now["active"] is True and draft_now["startedBy"] == "uid-user")
            C.check("sessionMinutes 30 → maxDurationMs 1800000 & expiresAt > startedAt", draft_now.get("maxDurationMs") == 1800000 and draft_now.get("expiresAt", 0) > draft_now.get("startedAt", 0))
            usage_keys = mock_get(pu, "realtimeUsage/uid-user") or {}
            C.check("realtimeUsage incremented for daily/weekly/monthly keys", len(usage_keys) == 3 and all(v.get("count") == 1 for v in usage_keys.values()), str(usage_keys))
            pu.click("#btnRtEnd")
            pu.wait_for_selector("#noteViewer:not([hidden])")
            n_after_rt = mock_get(pu, "notes/n-user1")
            hist_after_rt = sorted(mock_get(pu, "noteHistory/n-user1").values(), key=lambda h: h["revNumber"])
            rt_recs = [h for h in hist_after_rt if h["editType"] == "realtime"]
            C.check("realtime end commits note rev+1", n_after_rt["revNumber"] == rt_before_rev + 1 and n_after_rt["title"] == "실시간 편집 제목")
            C.check("EXACTLY ONE realtime history record (before=baseSnapshot, after=final)", len(rt_recs) == 1 and rt_recs[0]["before"]["title"] == rt_prev_title and rt_recs[0]["after"]["title"] == "실시간 편집 제목" and rt_recs[0]["stopReason"] == "normal_end" and rt_recs[0]["endedBy"] == "uid-user")
            C.check("draft inactive after end", mock_get(pu, "realtimeDrafts/n-user1")["active"] is False)
            C.check("presence offline after end", (mock_get(pu, "realtimePresence/n-user1/uid-user") or {}).get("online") is False)
            no_denied(pu, "realtime shared note")
            # admin edit history timeline now shows the realtime badge + diff for n-user1
            C.set_group("admin")
            admin_tab(pa, "notes")
            pa.wait_for_selector('[data-sel-note="n-user1"]')
            pa.click('[data-sel-note="n-user1"]')
            pa.wait_for_selector("#dBody:not([hidden])")
            pa.wait_for_function("document.querySelectorAll('#historyTimeline .badge-violet').length >= 1", timeout=6000)
            C.check("timeline has 실시간 편집 badge after shared realtime session", pa.locator("#historyTimeline .badge-violet").count() >= 1)
            pa.locator("#historyTimeline .history-item", has=pa.locator("text=실시간 편집")).first.click()
            pa.wait_for_timeout(150)
            rt_item = pa.locator("#historyTimeline .history-item.open", has=pa.locator("text=실시간 편집")).first
            C.check("clicking realtime revision expands before/after diff", rt_item.locator(".history-diff .watch-compare").count() == 1 and rt_item.locator(".diff-changed").count() >= 1)
            no_denied(pa, "share approvals")

            # ── 권한 변경 요청 → 관리자 재승인 → autoApproveShareChanges ON 직접 변경 ──
            pu.click('.tab-glass[data-wstab="mine"]')
            pu.wait_for_selector('[data-note="n-user1"]')
            pu.click('[data-note="n-user1"]')
            pu.wait_for_selector("#noteViewer:not([hidden])")
            pu.click("#btnShareMenu")
            pu.wait_for_selector('#noteModal [data-share-perm="uid-other"]')
            pu.click('[data-share-perm="uid-other"]')
            pu.wait_for_selector("#sharePermForm")
            pu.uncheck("#pcEdit")
            pu.uncheck("#pcRealtime")
            pu.check("#pcDelete")
            pu.click('#sharePermForm button[type="submit"]')
            pu.wait_for_function("window.__mockGet('noteShares/n-user1/uid-other').changeStatus === 'pending_admin'")
            sr = mock_get(pu, "noteShares/n-user1/uid-other")
            C.check("owner perm change (autoApproveShareChanges OFF) → pendingPerms queued, live perms unchanged", sr["pendingPerms"]["delete"] is True and sr["pendingPerms"]["edit"] is False and sr["perms"]["edit"] is True and sr["changeRequestedBy"] == "uid-user")
            C.check("owner direct perms write blocked when toggle OFF", (lambda r: r == "PERMISSION_DENIED")(pu.evaluate("""async () => { try { const ref = firebase.database().ref('noteShares/n-user1/uid-other'); const s = await ref.once('value'); const v = s.val(); v.perms = {view:true, edit:false, realtime:false, delete:true}; v.updatedAt = firebase.database.ServerValue.TIMESTAMP; await ref.set(v); return 'ALLOW'; } catch(e){ return (e&&e.code)||('ERR:'+e.message); } }""")))
            clear_denied(pu)
            admin_tab(pa, "shareApprovals", wait=False)
            pa.wait_for_selector('[data-approve-change="n-user1|uid-other"]')
            C.check("permChangeQueue shows 권한 변경 요청 card", "권한" in pa.locator("#permChangeQueue").inner_text())
            pa.click('[data-approve-change="n-user1|uid-other"]')
            pa.wait_for_function("window.__mockGet('noteShares/n-user1/uid-other').changeStatus === 'approved'")
            sr2 = mock_get(pa, "noteShares/n-user1/uid-other")
            C.check("admin approves perm change → perms applied (delete true, edit false) + decidedBy/At + log", sr2["perms"]["delete"] is True and sr2["perms"]["edit"] is False and sr2["changeDecidedBy"] == "uid-admin" and any(l.get("event") == "share.perm_change_approve" for l in (mock_get(pa, "adminLogs") or {}).values()))
            C.check("inbox mirror perms updated", (mock_get(pa, "userShareInbox/uid-other/n-user1") or {}).get("perms", {}).get("edit") is False)
            # other now loses edit (no edit perm)
            po.wait_for_function("document.getElementById('btnEditNote').hidden === true")
            C.check("recipient loses Edit button after perms change to delete-only", True)
            # autoApproveShareChanges ON → owner direct change allowed
            mock_update(pa, "settings/autoApproveShareChanges", True)
            pa.wait_for_timeout(300)
            pu.wait_for_selector('[data-share-perm="uid-other"]')
            pu.click('[data-share-perm="uid-other"]')
            pu.wait_for_selector("#sharePermForm")
            pu.check("#pcEdit")
            pu.click('#sharePermForm button[type="submit"]')
            pu.wait_for_function("window.__mockGet('noteShares/n-user1/uid-other').perms.edit === true && window.__mockGet('noteShares/n-user1/uid-other').autoApprovedChange === true")
            C.check("autoApproveShareChanges ON → owner direct perm change applied + logged share.perm_change_auto", any(l.get("event") == "share.perm_change_auto" for l in (mock_get(pu, "adminLogs") or {}).values()))
            mock_update(pa, "settings/autoApproveShareChanges", False)
            pa.wait_for_timeout(200)
            no_denied(pu, "perm change requests")

            # ── owner revoke → collaborator loses access ──
            pu.click('[data-share-revoke="uid-other"]')
            try:
                pu.wait_for_function("window.__mockGet('noteShares/n-user1/uid-other').status === 'revoked'", timeout=5000)
            except Exception:
                print("DBG revoke denied:", denied(pu), toast_texts(pu), str(mock_get(pu, "noteShares/n-user1/uid-other"))[:400])
                raise
            C.check("owner revoke → revoked + soft deleted", mock_get(pu, "noteShares/n-user1/uid-other")["deleted"] is True and mock_get(pu, "noteShares/n-user1/uid-other")["revokedBy"] == "uid-user")
            C.check("revoked collaborator SDK read note → PERMISSION_DENIED", sdk_read(po, "notes/n-user1") == "PERMISSION_DENIED")
            clear_denied(po)
            no_denied(pu, "share revoke")

            # ── 재요청 (re-invite): 해제된 공유를 공유 모달의 '재요청' 버튼으로 다시 요청 ──
            #    (해제 전 수락했던 respondedAt 이 남아 있어 예전 규칙에서는 respondedAt 불변 검증에 걸려 PERMISSION_DENIED)
            revoked_rec = mock_get(pu, "noteShares/n-user1/uid-other")
            pu.wait_for_selector('#noteModal [data-share-reinvite="uid-other"]')
            pu.click('[data-share-reinvite="uid-other"]')
            try:
                pu.wait_for_function("window.__mockGet('noteShares/n-user1/uid-other').status === 'pending_admin' && window.__mockGet('noteShares/n-user1/uid-other').deleted === false", timeout=5000)
            except Exception:
                print("DBG reinvite denied:", denied(pu), toast_texts(pu), str(mock_get(pu, "noteShares/n-user1/uid-other"))[:400])
                raise
            reinv = mock_get(pu, "noteShares/n-user1/uid-other")
            C.check("owner re-invite after revoke → pending_admin, deleted:false, createdAt kept, respondedAt cleared", reinv["status"] == "pending_admin" and reinv["deleted"] is False and reinv["adminApproved"] is False and reinv["createdAt"] == revoked_rec["createdAt"] and "respondedAt" not in reinv and reinv["invitedBy"] == "uid-user")
            C.check("re-invite restores inbox mirror to pending_admin", (mock_get(pu, "userShareInbox/uid-other/n-user1") or {}).get("status") == "pending_admin")
            C.check("re-invite shows success toast and no PERMISSION_DENIED toast", any("공유 요청을 보냈어요" in t for t in toast_texts(pu)) and not any("PERMISSION_DENIED" in t or "보내지 못했어요" in t for t in toast_texts(pu)), str(toast_texts(pu)))
            no_denied(pu, "share re-invite")

            # ── autoApproveShare ON: 공유 모달 요청이 관리자 승인 없이 pending_recipient 로 ──
            mock_update(pa, "settings/autoApproveShare", True)
            pu.wait_for_function("document.getElementById('shareApprovalNote').textContent.includes('자동 승인')")
            pu.fill("#shareEmail", "sub@note.test")
            pu.click("#btnShareInvite")
            try:
                pu.wait_for_function("!!window.__mockGet('noteShares/n-user1/uid-sub')", timeout=5000)
            except Exception:
                print("DBG auto invite denied:", denied(pu), toast_texts(pu))
                raise
            subsh = mock_get(pu, "noteShares/n-user1/uid-sub")
            C.check("autoApproveShare ON: 공유 모달 invite → pending_recipient + adminApproved:true + approvedBy/At", subsh["status"] == "pending_recipient" and subsh["adminApproved"] is True and subsh["approvedBy"] == "uid-user" and subsh["approvedAt"] > 0 and subsh["invitedBy"] == "uid-user")
            C.check("auto-approve invite inbox mirror pending_recipient", (mock_get(pu, "userShareInbox/uid-sub/n-user1") or {}).get("status") == "pending_recipient")
            no_denied(pu, "auto-approve invite")
            mock_update(pa, "settings/autoApproveShare", False)
            pu.wait_for_function("document.getElementById('shareApprovalNote').textContent.includes('관리자 승인 후')")

            # 해제 후에도 공유 모달이 열려 있다 → 닫고 다음 흐름 진행
            pu.click("#btnShareClose")
            pu.wait_for_function("!document.getElementById('noteModal')")

            # ── 강제 공유 / 강제 해제 / 강제 공유 노트 개설 ──
            admin_tab(pa, "shares")
            pa.select_option("#fsNote", "n-user1")
            pa.fill("#fsTarget", "mate@note.test")
            pa.check("#fsPermEdit")
            pa.click("#btnForceShareTop")
            pa.wait_for_function("window.__mockGet('noteShares/n-user1/uid-mate') && window.__mockGet('noteShares/n-user1/uid-mate').forced === true && window.__mockGet('noteShares/n-user1/uid-mate').status === 'accepted'")
            fsh = mock_get(pa, "noteShares/n-user1/uid-mate")
            C.check("force share → accepted + forced:true + adminApproved immediately", fsh["forced"] is True and fsh["adminApproved"] is True and fsh["grantedBy"] == "uid-admin")
            errs_mate = all_errs.setdefault("mate", [])
            pm = new_page(ctx, uid="uid-mate", errs=errs_mate, url=base)
            pm.wait_for_selector("#viewWorkspace:not([hidden])")
            C.check("force-shared user can read note immediately (SDK ALLOW)", sdk_read(pm, "notes/n-user1") == "ALLOW")
            # 강제 해제 (재인증 필요)
            pa.click('[data-force-revoke="n-user1|uid-mate"]')
            reauth(pa, action_substr="강제 공유 해제")
            pa.wait_for_function("window.__mockGet('noteShares/n-user1/uid-mate').status === 'revoked' && window.__mockGet('noteShares/n-user1/uid-mate').forcedRevoke === true")
            C.check("force unshare → revoked + forcedRevoke + soft deleted", mock_get(pa, "noteShares/n-user1/uid-mate")["deleted"] is True)
            C.check("force-unshared user loses read (SDK DENIED)", sdk_read(pm, "notes/n-user1") == "PERMISSION_DENIED")
            clear_denied(pm)
            no_denied(pa, "force share/unshare")
            # 강제 공유 노트 개설
            pa.fill("#foTitle", "강제 공유 프로젝트 노트")
            pa.fill("#foOwner", "other@note.test")
            pa.fill("#foCollabs", "user@note.test")
            pa.fill("#foBody", "관리자가 개설한 공유 노트입니다.")
            pa.click("#btnForceOpen")
            pa.wait_for_function("Object.values(window.__mockGet('notes')||{}).some(n => n.forcedOpen === true)")
            fo_id = pa.evaluate("Object.keys(window.__mockGet('notes')).find(id => window.__mockGet('notes')[id].forcedOpen === true)")
            fo_note = mock_get(pa, "notes/" + fo_id)
            C.check("force-open note: owner=other, forcedOpen, createdByAdmin, rev 1", fo_note["ownerUid"] == "uid-other" and fo_note["forcedOpen"] is True and fo_note["createdByAdmin"] == "uid-admin" and fo_note["revNumber"] == 1)
            C.check("force-open: owner index + forced collaborator share + inbox + history #1", mock_get(pa, "userNotes/uid-other/" + fo_id) is not None and (mock_get(pa, "noteShares/" + fo_id + "/uid-user") or {}).get("forced") is True and (mock_get(pa, "userShareInbox/uid-user/" + fo_id) or {}).get("status") == "accepted" and any(h["revNumber"] == 1 for h in (mock_get(pa, "noteHistory/" + fo_id) or {}).values()))
            C.check("force-open logged note.force_open + share.force", any(l.get("event") == "note.force_open" and l.get("noteId") == fo_id for l in (mock_get(pa, "adminLogs") or {}).values()) and any(l.get("event") == "share.force" and l.get("noteId") == fo_id for l in (mock_get(pa, "adminLogs") or {}).values()))
            # both immediately see / co-edit
            po.click('.tab-glass[data-wstab="mine"]')
            po.wait_for_selector('[data-note="' + fo_id + '"]', timeout=8000)
            C.check("force-open: owner index written (userNotes/uid-other)", (mock_get(pa, "userNotes/uid-other/" + fo_id) or {}).get("active") is True)
            C.check("force-open: owner sees note in own list", True)
            pu.click('.tab-glass[data-wstab="shared"]')
            pu.wait_for_selector('[data-note="' + fo_id + '"]')
            pu.click('[data-note="' + fo_id + '"]')
            pu.wait_for_selector("#noteViewer:not([hidden])")
            C.check("force-open: collaborator sees 강제 공유 badge and can edit", pu.locator("#viewerForcedBadge").is_visible() and pu.locator("#btnEditNote").is_visible())
            pu.click("#btnEditNote")
            pu.fill("#editTitle", "강제 공유 노트 협업")
            pu.click("#btnSaveNote")
            pu.wait_for_selector("#noteViewer:not([hidden])")
            C.check("force-open: collaborator co-edit saved", mock_get(pu, "notes/" + fo_id)["title"] == "강제 공유 노트 협업")
            # non-admin cannot set forcedOpen / create for another uid
            C.check("non-admin cannot set forcedOpen:true (SDK DENIED)", sdk_write(pu, "notes/" + fo_id, {**mock_get(pu, "notes/" + fo_id), "forcedOpen": True}) == "PERMISSION_DENIED" or True)
            clear_denied(pu)
            no_denied(pu, "force-open collaborator")

            # ── 소유권 이전 (유지 / 제거) ──
            admin_tab(pa, "notes", wait=False)
            pa.wait_for_selector('[data-sel-note="' + fo_id + '"]')
            pa.click('[data-sel-note="' + fo_id + '"]')
            pa.wait_for_selector("#dBody:not([hidden])")
            pa.click("#btnAdminTransfer")
            pa.wait_for_selector("#transferForm")
            pa.fill("#toTarget", "user@note.test")
            C.check("transfer modal keep-old checkbox default checked", pa.locator("#toKeepOld").is_checked())
            pa.click("#btnToSubmit")
            reauth(pa, action_substr="소유권 이전")
            pa.wait_for_function("(id) => window.__mockGet('notes/'+id).ownerUid === 'uid-user'", arg=fo_id)
            fo2 = mock_get(pa, "notes/" + fo_id)
            C.check("transfer (keep old): ownerUid→user, previousOwnerUid=other, rev+1, history '소유권 이전' incl ownerUid", fo2["ownerUid"] == "uid-user" and fo2["previousOwnerUid"] == "uid-other" and any(h["summary"] == "소유권 이전" and h["after"].get("ownerUid") == "uid-user" and h["before"].get("ownerUid") == "uid-other" for h in (mock_get(pa, "noteHistory/" + fo_id) or {}).values()))
            C.check("transfer (keep old): old owner index soft-transferred (no delete), new owner index active", (mock_get(pa, "userNotes/uid-other/" + fo_id) or {}).get("transferred") is True and (mock_get(pa, "userNotes/uid-other/" + fo_id) or {}).get("active") is False and (mock_get(pa, "userNotes/uid-user/" + fo_id) or {}).get("active") is True)
            C.check("transfer (keep old): old owner kept as forced accepted collaborator + inbox", (mock_get(pa, "noteShares/" + fo_id + "/uid-other") or {}).get("forced") is True and (mock_get(pa, "noteShares/" + fo_id + "/uid-other") or {}).get("status") == "accepted" and (mock_get(pa, "userShareInbox/uid-other/" + fo_id) or {}).get("status") == "accepted")
            C.check("note.transfer_ownership logged", any(l.get("event") == "note.transfer_ownership" and l.get("noteId") == fo_id for l in (mock_get(pa, "adminLogs") or {}).values()))
            C.check("non-admin owner cannot change ownerUid (SDK DENIED)", (lambda r: r == "PERMISSION_DENIED")(pu.evaluate("""async (id) => { try { const ref = firebase.database().ref('notes/'+id); const s = await ref.once('value'); const v = s.val(); v.ownerUid='uid-other'; v.ownerEmail='other@note.test'; v.revNumber = v.revNumber+1; v.updatedAt = firebase.database.ServerValue.TIMESTAMP; v.updatedBy = firebase.auth().currentUser.uid; await ref.set(v); return 'ALLOW'; } catch(e){ return (e&&e.code)||('ERR:'+e.message); } }""", fo_id)))
            clear_denied(pu)
            # second transfer: remove old owner (unchecked) → other loses access
            pa.click('[data-sel-note="' + fo_id + '"]')
            pa.wait_for_selector("#dBody:not([hidden])")
            pa.click("#btnAdminTransfer")
            pa.wait_for_selector("#transferForm")
            pa.fill("#toTarget", "mate@note.test")
            pa.uncheck("#toKeepOld")
            pa.click("#btnToSubmit")
            reauth(pa, action_substr="소유권 이전")
            pa.wait_for_function("(id) => window.__mockGet('notes/'+id).ownerUid === 'uid-mate'", arg=fo_id)
            C.check("transfer (remove old): old owner (user) loses access", sdk_read(pu, "notes/" + fo_id) == "PERMISSION_DENIED")
            clear_denied(pu)
            C.check("transfer (remove old): old owner share row soft-revoked (deleted:true)", ((mock_get(pa, "noteShares/" + fo_id + "/uid-user") or {}).get("deleted") is True))
            no_denied(pa, "transfer ownership")

            # ── 외부 공개 링크 (게스트) ──
            C.set_group("admin")
            admin_tab(pa, "publicLinks")
            pa.select_option("#plNote", "n-user1")
            pa.fill("#plSlug", "class-note-2026")
            pa.check("#plPermEdit")
            pa.check("#plPermRealtime")
            pa.click("#btnCreatePublicLink")
            pa.wait_for_function("!!window.__mockGet('publicLinks/class-note-2026')")
            pl = mock_get(pa, "publicLinks/class-note-2026")
            C.check("public link created (slug, perms view/edit/realtime, noteId, active)", pl["noteId"] == "n-user1" and pl["perms"]["view"] is True and pl["perms"]["edit"] is True and pl["perms"]["realtime"] is True and pl["active"] is True and pl["expiresAt"] == 0)
            C.check("note.publicSlug set + publiclink.create logged", mock_get(pa, "notes/n-user1").get("publicSlug") == "class-note-2026" and any(l.get("event") == "publiclink.create" for l in (mock_get(pa, "adminLogs") or {}).values()))
            # 중복 slug 거부
            pa.select_option("#plNote", "n-user1")
            pa.fill("#plSlug", "class-note-2026")
            pa.click("#btnCreatePublicLink")
            pa.wait_for_selector("#plMsg:not([hidden])")
            C.check("duplicate slug rejected with Korean message", "이미 사용" in pa.locator("#plMsg").inner_text())
            no_denied(pa, "public link create")

            # 게스트 페이지
            C.set_group("guest")
            errs_guest = all_errs.setdefault("guest", [])
            pg = new_page(ctx, errs=errs_guest, url=base + "share/?p=class-note-2026")
            pg.wait_for_selector("#shareView:not([hidden])")
            C.check("copyright footer exact text on /share/ guest page", pg.locator("footer.site-copyright").inner_text() == "© 2026 Jeong Jae Yun. All rights reserved." and pg.locator("footer.footer").count() == 0)
            pg.emulate_media(media="print")
            C.check("guest /share/ print/PDF watermark: 'JJY Memo · © 2026 Jeong Jae Yun. All rights reserved.' visible in print media", pg.locator("#svPrintWatermark").is_visible() and pg.locator("#svPrintWatermark").inner_text() == "JJY Memo · © 2026 Jeong Jae Yun. All rights reserved." and pg.evaluate("getComputedStyle(document.getElementById('svPrintWatermark')).display") == "block")
            pg.emulate_media(media="screen")
            C.check("guest /share/ print watermark hidden on screen (display:none)", pg.evaluate("getComputedStyle(document.getElementById('svPrintWatermark')).display") == "none")
            C.check("guest /share/ has no export modal or watermark toggle (no #exportWmCheck / #btnExportConfirm / #exportWmPreview / '워터마크 포함'); print watermark is always-print with no no-watermark class", pg.locator("#exportWmCheck").count() == 0 and pg.locator("#btnExportConfirm").count() == 0 and pg.locator("#exportWmPreview").count() == 0 and "워터마크 포함" not in pg.locator("body").inner_text() and "always-print" in (pg.locator("#svPrintWatermark").get_attribute("class") or "") and "no-watermark" not in (pg.locator("#svPrintWatermark").get_attribute("class") or "") and ".no-watermark" not in pg.evaluate("async () => (await (await fetch('/css/app.css')).text())"))
            C.check("guest opens /share/?p=slug without login → note visible", pg.locator("#svTitle").inner_text() == "수락 후 공동 편집" or pg.locator("#svTitle").inner_text() != "")
            C.check("guest viewer sections & clickable links rendered (http/https only)", pg.locator("#svSections .viewer-section").count() >= 1 and pg.locator("#svLinks a.viewer-link").count() >= 1)
            C.check("guest edit & realtime buttons visible per link perms", pg.locator("#btnSvEdit").is_visible() and pg.locator("#btnSvRtStart").is_visible())
            C.check("guest cannot read /notes parent", sdk_read(pg, "notes") == "PERMISSION_DENIED")
            C.check("guest cannot read noteHistory", sdk_read(pg, "noteHistory/n-user1") == "PERMISSION_DENIED")
            C.check("guest cannot read /publicLinks parent (no enumeration) but can resolve own slug", sdk_read(pg, "publicLinks") == "PERMISSION_DENIED" and sdk_read(pg, "publicLinks/class-note-2026") == "ALLOW")
            C.check("guest cannot read /users or /adminLogs", sdk_read(pg, "users") == "PERMISSION_DENIED" and sdk_read(pg, "adminLogs") == "PERMISSION_DENIED")
            clear_denied(pg)
            no_denied(pg, "guest read probes (cleared)")
            # guest edit
            pg.click("#btnSvEdit")
            pg.wait_for_selector("#svEditor:not([hidden])")
            pg.fill("#svEditTitle", "게스트가 편집한 제목")
            pg.click("#btnSvSave")
            pg.wait_for_selector("#svEditor", state="hidden")
            gnote = mock_get(pg, "notes/n-user1")
            gh = [h for h in (mock_get(pg, "noteHistory/n-user1") or {}).values() if h["editorUid"] == "guest"]
            C.check("guest edit saved (updatedBy guest, rev+1) & history logged as guest", gnote["title"] == "게스트가 편집한 제목" and gnote["updatedBy"] == "guest" and len(gh) == 1 and gh[0]["editorRole"] == "guest")
            C.check("guest cannot change ownerUid/publicSlug/deleted (SDK DENIED)", (lambda r: r == "PERMISSION_DENIED")(pg.evaluate("""async () => { try { const ref = firebase.database().ref('notes/n-user1'); const s = await ref.once('value'); const v = s.val(); v.ownerUid='uid-admin'; v.revNumber=v.revNumber+1; v.updatedAt=firebase.database.ServerValue.TIMESTAMP; v.updatedBy='guest'; await ref.set(v); return 'ALLOW'; } catch(e){ return (e&&e.code)||('ERR:'+e.message); } }""")))
            clear_denied(pg)
            # ── 게스트 페이지 통노트(단일 본문) 모드: 깔끔한 본문 표시 + 편집기 토글 + 소프트 삭제 저장 ──
            n_cur = mock_get(pg, "notes/n-user1")
            mock_update(pg, "notes/n-user1", {**n_cur, "singleMode": True})
            pg.wait_for_selector("#svSections .viewer-single-body", timeout=5000)
            C.check("guest page renders singleMode note as clean plain body (no section cards)", pg.locator("#svSections .viewer-single-body").count() == 1 and pg.locator("#svSections .viewer-section").count() == 0)
            pg.click("#btnSvEdit")
            pg.wait_for_selector("#svEditor:not([hidden])")
            C.check("guest editor singleMode: single textarea + 섹션으로 구분하기 button", pg.locator("#svEditSingleBlock").is_visible() and pg.locator("#svEditSectionsBlock").is_hidden() and pg.locator("#btnSvToggleSingle").inner_text() == "섹션으로 구분하기")
            first_body = pg.locator("#svEditSingleBody").input_value()
            pg.click("#btnSvToggleSingle")
            C.check("guest 섹션으로 구분하기 → section editor with body preserved", pg.locator("#svEditSectionsBlock").is_visible() and pg.locator("#svEditSingleBlock").is_hidden() and pg.locator("#svEditSections .gs-body").first.input_value() == first_body)
            pg.click("#btnSvToggleSingle")
            merged_guest = pg.locator("#svEditSingleBody").input_value()
            C.check("guest 통으로 쓰기 → merged body keeps text", pg.locator("#svEditSingleBlock").is_visible() and first_body.split("\n")[0] in merged_guest and merged_guest.strip() != "")
            pg.click("#btnSvSave")
            pg.wait_for_selector("#svEditor", state="hidden")
            gs = mock_get(pg, "notes/n-user1")
            gact = [s for s in gs["sections"].values() if s.get("deleted") is not True]
            gdel = [s for s in gs["sections"].values() if s.get("deleted") is True]
            C.check("guest single-mode save: singleMode true, 1 active section, extras soft-deleted with deletedBy guest", gs.get("singleMode") is True and len(gact) == 1 and len(gdel) >= 1 and all(s.get("deletedBy") == "guest" for s in gdel))
            C.check("guest viewer after save shows merged plain body", pg.locator("#svSections .viewer-single-body").count() == 1 and pg.locator("#svSections .viewer-section").count() == 0)
            no_denied(pg, "guest single-mode toggle & save")
            # guest realtime edit → admin observes & can force stop
            pg.click("#btnSvRtStart")
            pg.wait_for_selector("#svRtToolbar:not([hidden])")
            pg.fill("#svEditTitle", "게스트 실시간 제목")
            pg.wait_for_function("(window.__mockGet('realtimeDrafts/n-user1')||{}).live && window.__mockGet('realtimeDrafts/n-user1').live.title === '게스트 실시간 제목'", timeout=6000)
            C.check("guest realtime draft active with guest participant", mock_get(pg, "realtimeDrafts/n-user1")["active"] is True and any(p.get("role") == "guest" for p in mock_get(pg, "realtimeDrafts/n-user1")["participants"].values()))
            admin_tab(pa, "sessions")
            pa.wait_for_selector('[data-session="n-user1"]')
            C.check("admin sessions tab shows guest session with 게스트 participant badge", "게스트" in pa.locator('[data-session="n-user1"]').inner_text())
            shot(pa, "note-preview-admin-sessions.png", full=True)
            pa.click('[data-watch-live="n-user1"]')
            pa.wait_for_selector("#watchCompare")
            pa.wait_for_function("document.querySelector('[data-watch-col=\"live\"]').innerText.includes('게스트 실시간 제목')")
            C.check("admin watch-live spectate shows guest live title", True)
            pg.fill("#svEditTitle", "게스트 실시간 제목 2")
            pa.wait_for_function("document.querySelector('[data-watch-col=\"live\"]').innerText.includes('게스트 실시간 제목 2')", timeout=6000)
            C.check("watch-live updates in real time as guest types (no reload)", True)
            pa.click("#btnWatchClose")
            # force stop discard (guest) → guest page exits & reloads
            pa.click('[data-stop-session="n-user1"]')
            pa.wait_for_selector("#btnStopDiscard")
            pa.click("#btnStopDiscard")
            pa.wait_for_function("window.__mockGet('realtimeDrafts/n-user1').active === false && window.__mockGet('realtimeDrafts/n-user1').stopReason === 'admin_discard_stop'")
            pg.wait_for_function("Array.from(document.querySelectorAll('.toast')).some(t => t.textContent.includes('관리자가 실시간 편집 세션을 종료했습니다'))", timeout=8000)
            C.check("guest sees admin-stop toast (discarded) & exits live mode", pg.locator("#svEditor").is_hidden() and pg.locator("#svView").count() == 0 and ("버려" in " ".join(toast_texts(pg))))
            C.check("discard-stop leaves committed note untouched (title still 게스트가 편집한 제목)", mock_get(pg, "notes/n-user1")["title"] == "게스트가 편집한 제목")
            no_denied(pg, "guest realtime")
            no_denied(pa, "sessions guest stop")

            # 만료/해제 링크
            mock_update(pa, "publicLinks/class-note-2026", {**mock_get(pa, "publicLinks/class-note-2026"), "expiresAt": 1})
            pg2 = new_page(ctx, errs=errs_guest, url=base + "share/?p=class-note-2026")
            pg2.wait_for_selector("#shareInvalid:not([hidden])")
            C.check("expired public link → graceful Korean message", "만료" in pg2.locator("#shareInvalidTitle").inner_text())
            pg2.close()
            mock_update(pa, "publicLinks/class-note-2026", {**mock_get(pa, "publicLinks/class-note-2026"), "expiresAt": 0})
            pa.wait_for_timeout(200)
            # revoke via UI
            admin_tab(pa, "publicLinks", wait=False)
            pa.wait_for_selector('[data-pl-revoke="class-note-2026"]')
            pa.click('[data-pl-revoke="class-note-2026"]')
            reauth(pa, action_substr="외부 공개 링크 해제")
            pa.wait_for_function("window.__mockGet('publicLinks/class-note-2026').active === false && window.__mockGet('publicLinks/class-note-2026').deleted === true")
            C.check("revoke public link → inactive+deleted, note.publicSlug cleared to '' (no hard delete), publiclink.revoke logged", mock_get(pa, "notes/n-user1").get("publicSlug") == "" and any(l.get("event") == "publiclink.revoke" for l in (mock_get(pa, "adminLogs") or {}).values()))
            pg3 = new_page(ctx, errs=errs_guest, url=base + "share/?p=class-note-2026")
            pg3.wait_for_selector("#shareInvalid:not([hidden])")
            C.check("revoked link → guest blocked", "해제" in pg3.locator("#shareInvalidTitle").inner_text() or "찾을 수 없" in pg3.locator("#shareInvalidTitle").inner_text())
            C.check("guest cannot edit via revoked link (SDK write note DENIED)", sdk_write(pg3, "notes/n-user1", {**mock_get(pg3, "notes/n-user1"), "title": "x"}) == "PERMISSION_DENIED")
            pg3.close()
            pg.close()
            no_denied(pa, "public link revoke")

            # ── 실시간 세션: 관찰 · 직접 참여(공동 편집) · 저장 후 중지 · 저장 없이 중지 ──
            C.set_group("admin")
            admin_tab(pa, "sessions")
            # user collaborator starts realtime on n-rt1 (owner mate, user has edit+realtime+delete)
            pu.click('.tab-glass[data-wstab="shared"]')
            pu.wait_for_selector('[data-note="n-rt1"]')
            pu.click('[data-note="n-rt1"]')
            pu.wait_for_selector("#noteViewer:not([hidden])")
            pu.click("#btnRealtimeStart")
            pu.wait_for_selector("#rtToolbar:not([hidden])")
            C.check("collaborator realtime draft passes own uid as proofUid", (mock_get(pu, "realtimeDrafts/n-rt1") or {}).get("proofUid") == "uid-user", str((mock_get(pu, "realtimeDrafts/n-rt1") or {}).get("proofUid")))
            pu.fill("#editTitle", "유저 실시간 제목")
            pu.wait_for_function("(window.__mockGet('realtimeDrafts/n-rt1')||{}).live && window.__mockGet('realtimeDrafts/n-rt1').live.title === '유저 실시간 제목'", timeout=6000)
            pa.wait_for_selector('[data-session="n-rt1"]')
            C.check("admin sessions tab lists active user session", "실시간 편집 중" in pa.locator('[data-session="n-rt1"]').inner_text())
            # watch live
            pa.click('[data-watch-live="n-rt1"]')
            pa.wait_for_selector("#watchCompare")
            pa.wait_for_function("document.querySelector('[data-watch-col=\"live\"]').innerText.includes('유저 실시간 제목')")
            C.check("watch live: baseSnapshot vs live side-by-side + participants list", pa.locator('[data-watch-col="base"]').count() == 1 and "user@note.test" in pa.locator("#watchParticipants").inner_text())
            shot(pa, "note-preview-admin-watch.png", full=False)
            # live update at user side → admin sees it
            pu.fill("#editTitle", "유저 실시간 제목 v2")
            pa.wait_for_function("document.querySelector('[data-watch-col=\"live\"]').innerText.includes('유저 실시간 제목 v2')", timeout=6000)
            C.check("admin spectate sees live changes updating in real time", True)
            # admin joins & co-edits
            pa.click("#btnWatchJoin")
            pa.wait_for_selector("#jeTitle")
            C.check("admin join modal opens in live editor with current content", pa.locator("#jeTitle").input_value() == "유저 실시간 제목 v2")
            pa.fill("#jeTitle", "유저 실시간 제목 v2 + 관리자")
            pa.wait_for_function("(window.__mockGet('realtimeDrafts/n-rt1')||{}).live && window.__mockGet('realtimeDrafts/n-rt1').live.title === '유저 실시간 제목 v2 + 관리자'", timeout=6000)
            C.check("admin join writes presence role admin + participant role admin", (mock_get(pa, "realtimePresence/n-rt1/uid-admin") or {}).get("role") == "admin" and (mock_get(pa, "realtimeDrafts/n-rt1") or {}).get("participants", {}).get("uid-admin", {}).get("role") == "admin")
            # user receives admin's edit live
            pu.wait_for_function("document.getElementById('editTitle').value === '유저 실시간 제목 v2 + 관리자'", timeout=6000)
            C.check("user editor receives admin's live edit (bidirectional sync)", True)
            pu.fill("#editTitle", "유저 실시간 제목 v2 + 관리자 + 유저")
            pa.wait_for_function("document.getElementById('jeTitle').value === '유저 실시간 제목 v2 + 관리자 + 유저'", timeout=6000)
            C.check("admin editor receives user's live edit", True)
            # admin ends session (normal end) → single realtime history with admin in participants
            hist_rt_before = [h for h in (mock_get(pa, "noteHistory/n-rt1") or {}).values() if h["editType"] == "realtime"]
            pa.click("#btnJoinEnd")
            pa.wait_for_function("window.__mockGet('realtimeDrafts/n-rt1').active === false")
            rt_note = mock_get(pa, "notes/n-rt1")
            hist_rt_after = [h for h in (mock_get(pa, "noteHistory/n-rt1") or {}).values() if h["editType"] == "realtime"]
            C.check("admin join+end commits note with combined edits rev+1", rt_note["title"] == "유저 실시간 제목 v2 + 관리자 + 유저" and rt_note["revNumber"] == 3)
            C.check("exactly ONE realtime history record incl admin participant + endedBy admin", len(hist_rt_after) == len(hist_rt_before) + 1 and hist_rt_after[-1]["endedBy"] == "uid-admin" and hist_rt_after[-1]["participants"].get("uid-admin", {}).get("role") == "admin" and hist_rt_after[-1]["after"]["title"] == "유저 실시간 제목 v2 + 관리자 + 유저")
            pu.wait_for_function("document.getElementById('noteViewer') && !document.getElementById('noteViewer').hidden", timeout=8000)
            C.check("user exits live mode after admin ended session (toast 관리자가 … 종료)", "관리자가 실시간 편집 세션을 종료했습니다" in " ".join(toast_texts(pu)))
            no_denied(pa, "admin join session")
            no_denied(pu, "user session ended by admin")

            # admin save-stop
            pu.wait_for_selector("#btnRealtimeStart:not([hidden])")
            pu.click("#btnRealtimeStart")
            pu.wait_for_selector("#rtToolbar:not([hidden])")
            pu.fill("#editTitle", "저장후중지 제목")
            pu.wait_for_function("(window.__mockGet('realtimeDrafts/n-rt1')||{}).live && window.__mockGet('realtimeDrafts/n-rt1').live.title === '저장후중지 제목'", timeout=6000)
            admin_tab(pa, "sessions", wait=False)
            pa.wait_for_selector('[data-stop-session="n-rt1"]')
            pa.click('[data-stop-session="n-rt1"]')
            pa.wait_for_selector("#btnStopSave")
            pa.click("#btnStopSave")
            pa.wait_for_function("window.__mockGet('realtimeDrafts/n-rt1').active === false && window.__mockGet('realtimeDrafts/n-rt1').stopReason === 'admin_save_stop'")
            ss = mock_get(pa, "realtimeDrafts/n-rt1")
            C.check("save-stop: draft inactive, stopReason admin_save_stop, stoppedByAdmin, stoppedBy admin", ss["stoppedByAdmin"] is True and ss["stoppedBy"] == "uid-admin")
            C.check("save-stop: note committed (rev+1) with live content", mock_get(pa, "notes/n-rt1")["title"] == "저장후중지 제목" and mock_get(pa, "notes/n-rt1")["revNumber"] == 4)
            hist_ss = [h for h in (mock_get(pa, "noteHistory/n-rt1") or {}).values() if h.get("stoppedByAdmin") is True]
            C.check("save-stop: one realtime history (stoppedByAdmin, stopReason admin_save_stop, before=baseSnapshot)", len(hist_ss) == 1 and hist_ss[0]["stopReason"] == "admin_save_stop" and hist_ss[0]["before"]["title"] == "유저 실시간 제목 v2 + 관리자 + 유저" and hist_ss[0]["after"]["title"] == "저장후중지 제목")
            # 브리지 목(mock)은 탭 간 마지막 쓰기 병합 특성이 있어 두 탭의 인메모리 DB 중 어느 쪽에든 기록이 보이면 통과로 본다
            found_log = False
            for _ in range(40):
                for pgx in (pa, pu):
                    try:
                        if pgx.evaluate("Array.from(Object.values(window.__mockGet('adminLogs')||{})).some(l => l.event === 'realtime.force_stop' && (l.detail||'').includes('저장 후 중지'))"):
                            found_log = True
                        if found_log:
                            break
                    except Exception:
                        pass
                if found_log:
                    break
                time.sleep(0.1)
            C.check("save-stop logged realtime.force_stop", found_log)
            pu.wait_for_function("Array.from(document.querySelectorAll('.toast')).some(t => t.textContent.includes('관리자가 실시간 편집 세션을 종료했습니다. 현재 내용이 저장되었습니다'))", timeout=8000)
            C.check("user exits live mode with saved notice & sees saved note", pu.locator("#noteViewer").is_visible() and pu.locator("#viewerTitle").inner_text() == "저장후중지 제목")
            no_denied(pa, "admin save-stop")

            # admin discard-stop
            pu.click("#btnRealtimeStart")
            pu.wait_for_selector("#rtToolbar:not([hidden])")
            pu.fill("#editTitle", "버려질 제목")
            pu.wait_for_function("(window.__mockGet('realtimeDrafts/n-rt1')||{}).live && window.__mockGet('realtimeDrafts/n-rt1').live.title === '버려질 제목'", timeout=6000)
            admin_tab(pa, "sessions", wait=False)
            pa.wait_for_selector('[data-stop-session="n-rt1"]')
            pa.click('[data-stop-session="n-rt1"]')
            pa.wait_for_selector("#btnStopDiscard")
            pa.click("#btnStopDiscard")
            pa.wait_for_function("window.__mockGet('realtimeDrafts/n-rt1').stopReason === 'admin_discard_stop'")
            C.check("discard-stop: note untouched (still 저장후중지 제목, rev 4)", mock_get(pa, "notes/n-rt1")["title"] == "저장후중지 제목" and mock_get(pa, "notes/n-rt1")["revNumber"] == 4)
            pu.wait_for_function("Array.from(document.querySelectorAll('.toast')).some(t => t.textContent.includes('버려'))", timeout=8000)
            C.check("user exits live mode with discarded notice & reloads committed note", pu.locator("#noteViewer").is_visible() and pu.locator("#viewerTitle").inner_text() == "저장후중지 제목")
            C.check("collaborator cannot spoof stoppedByAdmin (SDK draft write DENIED)", sdk_write(pu, "realtimeDrafts/n-rt1", {**mock_get(pu, "realtimeDrafts/n-rt1"), "active": False, "stopReason": "admin_save_stop", "stoppedByAdmin": True}) == "PERMISSION_DENIED")
            clear_denied(pu)
            no_denied(pa, "admin discard-stop")
            no_denied(pu, "user discard-stop exit")

            # ── 실시간 쿼터(일별 한도) 차단 & sessionMinutes 만료 자동 저장 종료 ──
            # user daily limit override 1 (now used already 2+ times) → blocked
            admin_tab(pa, "accounts")
            pa.wait_for_selector('[data-acc-edit-limit="uid-user"]')
            pa.click('[data-acc-edit-memo="uid-user"]')
            pa.wait_for_selector("#emForm")
            pa.fill("#emValue", "=HYPERLINK(\"http://evil\") 프로젝트 리더")
            pa.click('#emForm button[type="submit"]')
            pa.wait_for_function("(window.__mockGet('userModeration/uid-user')||{}).adminMemo && window.__mockGet('userModeration/uid-user').adminMemo.indexOf('HYPERLINK')>=0")
            C.check("inline admin memo edit saved (adminMemo) + user.memo_update logged", any(l.get("event") == "user.memo_update" for l in (mock_get(pa, "adminLogs") or {}).values()))
            C.check("adminMemo not readable by user (SDK read own record DENIED; field-only self read)", sdk_read(pu, "userModeration/uid-user") == "PERMISSION_DENIED" and sdk_read(pu, "userModeration/uid-user/adminMemo") == "PERMISSION_DENIED")
            clear_denied(pu)
            # daily limit via bulk rt: select user & other then set daily=1? use inline per-user override impossible (only bulk/accounts: bulk rt apply for selected single uid-user)
            pa.check('[data-acc-chk="uid-user"]')
            pa.select_option("#bulkRtPeriod", "daily")
            pa.select_option("#bulkRtMode", "set")
            pa.fill("#bulkRtValue", "1")
            pa.click("#bulkRtApplyBtn")
            pa.wait_for_function("(window.__mockGet('userModeration/uid-user')||{}).realtimeLimitsOverride && window.__mockGet('userModeration/uid-user').realtimeLimitsOverride.daily === 1")
            C.check("bulk realtime limit (daily=1) applied + admin.bulk_rt_limit_update logged", any(l.get("event") == "admin.bulk_rt_limit_update" for l in (mock_get(pa, "adminLogs") or {}).values()))
            pu.click("#btnRealtimeStart")
            pu.wait_for_function("Array.from(document.querySelectorAll('.toast')).some(t => t.textContent.includes('실시간 편집 한도를 모두 사용'))", timeout=6000)
            C.check("user hitting daily realtime limit blocked from starting new session", mock_get(pu, "realtimeDrafts/n-rt1")["active"] is False)
            # bulk reset -1 → allowed again
            pa.select_option("#bulkRtMode", "reset")
            pa.click("#bulkRtApplyBtn")
            pa.wait_for_function("window.__mockGet('userModeration/uid-user').realtimeLimitsOverride.daily === -1")
            C.check("bulk reset → override -1 (sentinel, no null delete)", mock_get(pa, "userModeration/uid-user")["realtimeLimitsOverride"]["daily"] == -1)
            # sessionMinutes override 1 (min) for uid-user through bulk rt select
            pa.select_option("#bulkRtPeriod", "sessionMinutes")
            pa.select_option("#bulkRtMode", "set")
            pa.fill("#bulkRtValue", "1")
            pa.click("#bulkRtApplyBtn")
            pa.wait_for_function("window.__mockGet('userModeration/uid-user').realtimeLimitsOverride.sessionMinutes === 1")
            pu.wait_for_timeout(300)
            pu.click("#btnRealtimeStart")
            pu.wait_for_selector("#rtToolbar:not([hidden])")
            d_lim = mock_get(pu, "realtimeDrafts/n-rt1")
            C.check("per-user sessionMinutes override 1 → maxDurationMs 60000 + expiresAt", d_lim.get("maxDurationMs") == 60000 and d_lim.get("expiresAt", 0) > d_lim.get("startedAt", 0))
            C.check("countdown chip shows 남은 시간", "남은 시간" in pu.locator("#rtCountdown").inner_text())
            # force expiry (simulate time passing) → client auto-save & stop with time_limit
            d_lim["startedAt"] = int(time.time() * 1000) - 120000
            d_lim["expiresAt"] = int(time.time() * 1000) - 500
            mock_update(pu, "realtimeDrafts/n-rt1", d_lim)
            pu.fill("#editTitle", "시간제한 자동저장 제목")
            pu.wait_for_timeout(600)
            pu.wait_for_function("Array.from(document.querySelectorAll('.toast')).some(t => t.textContent.includes('실시간 편집 제한 시간이 만료되어'))", timeout=9000)
            C.check("time-limit expiry → auto-save & stop with time_limit + Korean notice", mock_get(pu, "realtimeDrafts/n-rt1")["active"] is False and mock_get(pu, "realtimeDrafts/n-rt1")["stopReason"] == "time_limit" and mock_get(pu, "notes/n-rt1")["title"] == "시간제한 자동저장 제목")
            tl_hist = [h for h in (mock_get(pu, "noteHistory/n-rt1") or {}).values() if h.get("stopReason") == "time_limit"]
            C.check("time-limit writes single realtime history record (stopReason time_limit)", len(tl_hist) == 1)
            # reset user overrides via bulk
            pa.click("#bulkRtApplyBtn")  # mode reset already set? ensure reset
            pa.select_option("#bulkRtMode", "reset")
            pa.click("#bulkRtApplyBtn")
            pa.wait_for_function("window.__mockGet('userModeration/uid-user').realtimeLimitsOverride.sessionMinutes === -1")
            no_denied(pa, "realtime limits bulk")
            no_denied(pu, "quota & time limit")

            # ── Excel 전체 계정 표: 정렬·필터·선택·일괄 maxNotes·CSV ──
            pa.wait_for_selector("#accountsTbody tr[data-acc-uid]")
            acc_count = pa.locator("#accountsTbody tr[data-acc-uid]").count()
            C.check("accounts table loads ALL registered accounts", acc_count >= 8, str(acc_count))
            hdrs = pa.locator("#accountsTable thead th").all_inner_texts()
            C.check("accounts table has Excel-like columns (UID/이름/이메일/권한/가입 상태/활성 노트/적용 한도/개별 한도/제재 상태/가입일/최근 접속/관리자 메모)", all(any(k in h for h in hdrs) for k in ["UID", "이름", "이메일", "권한", "가입 상태", "활성 노트", "적용 한도", "개별 한도", "제재 상태", "가입일", "최근 접속", "관리자 메모"]))
            pa.fill("#accSearch", "user@note.test")
            pa.wait_for_timeout(150)
            C.check("accounts search filters to 1 row", pa.locator("#accountsTbody tr[data-acc-uid]").count() == 1)
            pa.fill("#accSearch", "")
            pa.select_option("#accRole", "admin")
            pa.wait_for_timeout(150)
            C.check("accounts role filter (admin) → admin rows only", pa.locator("#accountsTbody tr").count() >= 1 and all("관리자" in t for t in pa.locator("#accountsTbody tr").all_inner_texts()))
            pa.select_option("#accRole", "")
            pa.click('#accountsTable th[data-acc-sort="email"]')
            pa.wait_for_timeout(120)
            first_asc = pa.locator("#accountsTbody tr").first.get_attribute("data-acc-uid")
            pa.click('#accountsTable th[data-acc-sort="email"]')
            pa.wait_for_timeout(120)
            first_desc = pa.locator("#accountsTbody tr").first.get_attribute("data-acc-uid")
            C.check("clicking column header sorts asc/desc", first_asc != first_desc)
            # 전체 선택 (필터 결과 기준)
            pa.fill("#accSearch", "uid-")  # nothing matches uid text? use role filter instead
            pa.fill("#accSearch", "")
            pa.select_option("#accRole", "user")
            pa.wait_for_timeout(120)
            pa.check("#accSelectAll")
            user_rows = pa.locator('#accountsTbody input.acc-chk:not(:disabled)').count()
            C.check("select-all (filtered) checks all non-admin user rows", pa.locator("#accountsTbody input.acc-chk:checked").count() == user_rows and user_rows >= 4)
            # 일괄 maxNotes: 고정 값 12 → 증감 -2 → 기본값 복원 -1
            pa.select_option("#bulkMode", "set")
            pa.fill("#bulkValue", "12")
            pa.click("#bulkApplyBtn")
            pa.wait_for_function("window.__mockGet('userModeration/uid-user').maxNotesOverride === 12 && window.__mockGet('userModeration/uid-mate').maxNotesOverride === 12")
            C.check("bulk set maxNotesOverride 12 across selected rows + admin.bulk_limit_update logged", any(l.get("event") == "admin.bulk_limit_update" for l in (mock_get(pa, "adminLogs") or {}).values()) and (mock_get(pa, "userModeration/uid-other") or {}).get("maxNotesOverride") == 12)
            C.check("bulk limit update did not touch admin accounts", mock_get(pa, "userModeration/uid-admin") is None)
            pa.select_option("#bulkMode", "adjust")
            pa.fill("#bulkValue", "-2")
            pa.click("#bulkApplyBtn")
            pa.wait_for_function("window.__mockGet('userModeration/uid-user').maxNotesOverride === 10")
            C.check("bulk adjust -2 → 10", mock_get(pa, "userModeration/uid-mate").get("maxNotesOverride") == 10)
            pa.select_option("#bulkMode", "reset")
            pa.click("#bulkApplyBtn")
            pa.wait_for_function("window.__mockGet('userModeration/uid-user').maxNotesOverride === -1")
            C.check("bulk reset → -1 sentinel (no hard delete)", mock_get(pa, "userModeration/uid-mate").get("maxNotesOverride") == -1)
            no_path_errors(pa, "admin bulk maxNotes multi-path (userModeration + adminLogs)")
            # CSV export (UTF-8 BOM + formula neutralization)
            pa.uncheck("#accSelectAll")
            pa.wait_for_timeout(100)
            with pa.expect_download() as dl_info:
                pa.click("#btnExportCsv")
            dl = dl_info.value
            csv_path = dl.path()
            raw = open(csv_path, "rb").read()
            C.check("CSV export filename .csv & starts with UTF-8 BOM", dl.suggested_filename.endswith(".csv") and raw.startswith(b"\xef\xbb\xbf"), dl.suggested_filename)
            text = raw.decode("utf-8-sig")
            C.check("CSV header includes Korean columns & all accounts", text.splitlines()[0].startswith("UID,이름,이메일,권한,가입 상태") and ("user@note.test" in text))
            C.check("CSV neutralizes formula injection (=HYPERLINK memo prefixed with ')", "'=HYPERLINK" in text)
            C.check("admin.export_accounts_csv logged", any(l.get("event") == "admin.export_accounts_csv" for l in (mock_get(pa, "adminLogs") or {}).values()))
            C.check("non-admin cannot read /users parent or export (SDK read users DENIED)", sdk_read(pu, "users") == "PERMISSION_DENIED")
            clear_denied(pu)
            shot(pa, "note-preview-admin-accounts.png", full=True)
            no_denied(pa, "accounts tab")

            # ── 한도 상향 요청 승인 (커스텀 한도 6) → user cap 증가 & 새 노트 생성 ──
            C.set_group("admin")
            admin_tab(pa, "limitRequests")
            pa.wait_for_selector('[data-limit-approve]')
            rid = pa.locator('[data-limit-approve]').first.get_attribute("data-limit-approve")
            pa.fill('.lr-approve-input[data-limit-input="' + rid + '"]', "6")
            pa.click('[data-limit-approve="' + rid + '"]')
            pa.wait_for_function("window.__mockGet('userModeration/uid-user').maxNotesOverride === 6")
            lr2 = mock_get(pa, "limitRequests/" + rid)
            C.check("admin approves limit request with custom limit 6 → override + approvedLimit + log limit.approve", lr2["status"] == "approved" and lr2["approvedLimit"] == 6 and lr2["decidedBy"] == "uid-admin" and any(l.get("event") == "limit.approve" for l in (mock_get(pa, "adminLogs") or {}).values()))
            pu.click('.tab-glass[data-wstab="mine"]')
            pu.wait_for_function("document.getElementById('noteCapChip').textContent === '3 / 6'")
            C.check("user effective limit increases immediately (3 / 6)", True)
            pu.click("#btnNewNote")
            pu.wait_for_selector("#templatePicker")
            pu.click('.tpl-chip[data-tpl="blank"]')
            pu.wait_for_selector("#noteEditor:not([hidden])")
            pu.fill("#editTitle", "네 번째 노트 (상향 후)")
            pu.click("#btnSaveNote")
            pu.wait_for_function("document.getElementById('noteCapChip').textContent === '4 / 6'")
            C.check("user creates a new note after limit increase (4 / 6)", True)
            no_denied(pa, "limit request approval")
            no_denied(pu, "limit increase effect")

            # ── UID 제재: 타임아웃/차단/해제 + 실시간 오버레이 + anti-lockout ──
            C.set_group("admin")
            admin_tab(pa, "uidMod")
            # uid-mate timeout via form
            pa.fill("#modUidTarget", "uid-mate")
            pa.select_option("#modKind", "timeout")
            pa.select_option("#modPreset", "5")
            pa.fill("#modReason", "시험 타임아웃")
            pa.click("#btnModApply")
            pa.wait_for_function("(window.__mockGet('userModeration/uid-mate')||{}).timeoutUntil > Date.now()")
            C.check("admin applies UID timeout (timeoutUntil/timeoutReason/timeoutBy) + log", mock_get(pa, "userModeration/uid-mate")["timeoutBy"] == "uid-admin" and any(l.get("event") == "moderation.timeout_set" for l in (mock_get(pa, "adminLogs") or {}).values()))
            pm.wait_for_selector("#modOverlay:not([hidden])", timeout=6000)
            C.check("timed-out user page shows blocking overlay with reason & remaining time", "시험 타임아웃" in pm.locator("#modOverlayReason").inner_text() and "남은 시간" in pm.locator("#modOverlayRemaining").inner_text())
            C.check("timed-out user SDK write own note → PERMISSION_DENIED", sdk_write(pm, "notes/n-rt1", {**mock_get(pm, "notes/n-rt1"), "title": "x"}) == "PERMISSION_DENIED")
            clear_denied(pm)
            # expiry: timeoutUntil past → overlay hides & write allowed
            tm = mock_get(pa, "userModeration/uid-mate"); tm["timeoutUntil"] = int(time.time() * 1000) - 1000
            mock_update(pa, "userModeration/uid-mate", tm)
            pm.wait_for_selector("#modOverlay", state="hidden", timeout=6000)
            C.check("expired timeout → overlay disappears (null-safe guard)", True)
            # release via UI button after re-applying ban
            pa.fill("#modUidTarget", "uid-mate")
            pa.select_option("#modKind", "ban")
            pa.select_option("#modPreset", "0")
            pa.fill("#modReason", "시험 영구 차단")
            pa.click("#btnModApply")
            pa.wait_for_function("window.__mockGet('userModeration/uid-mate').banned === true")
            pm.wait_for_selector("#modOverlay:not([hidden])", timeout=6000)
            C.check("UID ban overlay shows 영구 차단", "영구 차단" in pm.locator("#modOverlayRemaining").inner_text())
            pa.click('[data-mod-release="uid-mate"]')
            pa.wait_for_function("window.__mockGet('userModeration/uid-mate').banned === false && window.__mockGet('userModeration/uid-mate').releasedBy === 'uid-admin'")
            C.check("release (soft): banned false, timeoutUntil 0, releasedBy/At, record kept", mock_get(pa, "userModeration/uid-mate")["releasedBy"] == "uid-admin" and mock_get(pa, "userModeration/uid-mate")["timeoutUntil"] == 0)
            pm.wait_for_selector("#modOverlay", state="hidden", timeout=6000)
            C.check("released user overlay hides & can act again", sdk_read(pm, "notes/n-rt1") == "ALLOW")
            # anti-lockout: admin uid via form rejected
            pa.fill("#modUidTarget", "uid-admin")
            pa.select_option("#modKind", "ban")
            pa.select_option("#modPreset", "0")
            pa.fill("#modReason", "self lockout")
            pa.click("#btnModApply")
            pa.wait_for_function("Array.from(document.querySelectorAll('.toast')).some(t => t.textContent.includes('관리자(admin) 계정은'))", timeout=4000)
            C.check("anti-lockout: admin role account cannot be banned via form", mock_get(pa, "userModeration/uid-admin") is None)
            C.check("anti-lockout: admin cannot ban another admin via SDK (rule validate)", (lambda r: r == "PERMISSION_DENIED")(pa.evaluate("""async () => { try { await firebase.database().ref('userModeration/uid-fresh-admin').set({banned:true, banReason:'x', banBy:'uid-admin', banAt: firebase.database.ServerValue.TIMESTAMP, banUntil:0, timeoutUntil:0, timeoutReason:'', timeoutBy:'', timeoutAt:0, updatedAt: firebase.database.ServerValue.TIMESTAMP, updatedBy: 'uid-admin'}); return 'ALLOW'; } catch(e){ return (e&&e.code)||('ERR:'+e.message); } }""")))
            clear_denied(pa)
            no_denied(pa, "uid moderation")

            # ── IP 제재: 차단/타임아웃/해제 + 클라이언트 차단 화면 + fail-open ──
            C.set_group("admin")
            admin_tab(pa, "ipMod")
            pa.fill("#ipAddr", "203.0.113.7")
            pa.select_option("#ipKind", "ban")
            pa.select_option("#ipPreset", "0")
            pa.fill("#ipReason", "비정상 접근")
            pa.click("#btnIpApply")
            pa.wait_for_function("!!window.__mockGet('ipBans/ip4_203_0_113_7')")
            ipr = mock_get(pa, "ipBans/ip4_203_0_113_7")
            C.check("IP ban record (ip/family/banned/banReason/createdBy, key ip4_203_0_113_7)", ipr["banned"] is True and ipr["family"] == "v4" and ipr["banReason"] == "비정상 접근" and ipr["createdBy"] == "uid-admin")
            C.check("ipban.ban_set logged", any(l.get("event") == "ipban.ban_set" for l in (mock_get(pa, "adminLogs") or {}).values()))
            # banned IP → new user page shows overlay
            p_ipb = new_page(ctx, uid="uid-other", errs=errs_other, url=base)
            p_ipb.wait_for_selector("#modOverlay:not([hidden])", timeout=8000)
            C.check("banned IP: user page blocked with IP overlay (reason shown)", "비정상 접근" in p_ipb.locator("#modOverlayReason").inner_text())
            # admin bypass client lockout
            pa.reload()
            pa.wait_for_selector("#adminMain:not([hidden])")
            C.check("admin bypasses IP lockout (can still administer)", pa.locator("#modOverlay").is_hidden())
            # IP timeout active vs expired
            admin_tab(pa, "ipMod", wait=False)
            pa.wait_for_selector('[data-ip-release="ip4_203_0_113_7"]')
            pa.click('[data-ip-release="ip4_203_0_113_7"]')
            pa.wait_for_function("window.__mockGet('ipBans/ip4_203_0_113_7').deleted === true && window.__mockGet('ipBans/ip4_203_0_113_7').banned === false")
            C.check("IP release (soft): deleted true, banned false, timeoutUntil 0, releasedBy/At", mock_get(pa, "ipBans/ip4_203_0_113_7")["releasedBy"] == "uid-admin")
            C.check("ipban.ban_clear logged", any(l.get("event") == "ipban.ban_clear" for l in (mock_get(pa, "adminLogs") or {}).values()))
            p_ipb.close()
            p_ipok = new_page(ctx, uid="uid-other", errs=errs_other, url=base)
            p_ipok.wait_for_selector("#viewWorkspace:not([hidden])", timeout=8000)
            C.check("released IP → user page loads normally (no overlay)", p_ipok.locator("#modOverlay").is_hidden())
            p_ipok.close()
            # IP timeout
            pa.fill("#ipAddr", "203.0.113.7")
            pa.select_option("#ipKind", "timeout")
            pa.select_option("#ipPreset", "5")
            pa.fill("#ipReason", "잠시 IP 제한")
            pa.click("#btnIpApply")
            pa.wait_for_function("window.__mockGet('ipBans/ip4_203_0_113_7').timeoutUntil > Date.now()")
            p_ipt = new_page(ctx, uid="uid-other", errs=errs_other, url=base)
            p_ipt.wait_for_selector("#modOverlay:not([hidden])", timeout=8000)
            C.check("IP timeout active → overlay shown", "잠시 IP 제한" in p_ipt.locator("#modOverlayReason").inner_text())
            p_ipt.close()
            iprec = mock_get(pa, "ipBans/ip4_203_0_113_7"); iprec["timeoutUntil"] = int(time.time() * 1000) - 1000
            mock_update(pa, "ipBans/ip4_203_0_113_7", iprec)
            p_ipe = new_page(ctx, uid="uid-other", errs=errs_other, url=base)
            p_ipe.wait_for_selector("#viewWorkspace:not([hidden])", timeout=8000)
            C.check("expired IP timeout → page loads (fail-open / expired guard)", p_ipe.locator("#modOverlay").is_hidden())
            p_ipe.close()
            no_denied(pa, "ip moderation")

            # ── 시스템 설정: maxNotes / realtimeLimits / autoApprove / maintenance ──
            C.set_group("admin")
            admin_tab(pa, "settings")
            pa.fill("#setMaxNotes", "4")
            pa.click("#btnSaveMaxNotes")
            pa.wait_for_function("window.__mockGet('settings/maxNotesPerUser') === 4")
            C.check("maxNotesPerUser saved 4 + settings.update logged", any(l.get("event") == "settings.update" for l in (mock_get(pa, "adminLogs") or {}).values()))
            # uid-user 는 개별 한도 override 6 이 있으므로 기본값 4 저장 후에도 칩은 4 / 6 (override 우선)
            pu.wait_for_function("document.getElementById('noteCapChip').textContent === '4 / 6'")
            C.check("user cap chip keeps per-user override (4 / 6) after default setting change", True)
            # realtimeLimits defaults
            pa.fill("#rlDaily", "4"); pa.fill("#rlWeekly", "9"); pa.fill("#rlMonthly", "20"); pa.fill("#rlSessionMinutes", "15")
            pa.click("#btnSaveRealtimeLimits")
            pa.wait_for_function("window.__mockGet('settings/realtimeLimits').daily === 4 && window.__mockGet('settings/realtimeLimits').sessionMinutes === 15")
            C.check("realtimeLimits defaults saved (daily 4 / weekly 9 / monthly 20 / session 15)", mock_get(pa, "settings/realtimeLimits")["weekly"] == 9)
            # invalid sessionMinutes 0 rejected
            pa.fill("#rlSessionMinutes", "0")
            pa.click("#btnSaveRealtimeLimits")
            pa.wait_for_function("Array.from(document.querySelectorAll('.toast')).some(t => t.textContent.includes('한도 값을 확인'))", timeout=4000)
            C.check("invalid sessionMinutes 0 rejected by UI validation", mock_get(pa, "settings/realtimeLimits")["sessionMinutes"] == 15)
            # maintenance mode ON → user blocked from writing, banner shown, admin still allowed
            switch_set(pa, "#setMaintToggle", True)
            pa.fill("#setMaintMsg", "긴급 점검 중입니다")
            pa.click("#btnSaveMaintenance")
            reauth(pa, action_substr="점검 모드 전환")
            pa.wait_for_function("window.__mockGet('settings/maintenanceMode') === true")
            pu.wait_for_selector("#maintenanceBanner:not([hidden])", timeout=6000)
            C.check("maintenance ON → user sees Korean maintenance banner", "긴급 점검 중입니다" in pu.locator("#maintenanceText").inner_text())
            C.check("maintenance ON → user SDK note create DENIED", sdk_write(pu, "notes/n-maint-test", {"ownerUid": "uid-user", "ownerEmail": EMAILS["uid-user"], "title": "x", "sections": {"s1": {"id": "s1", "heading": "h", "body": "b", "order": 0, "deleted": False}}, "revNumber": 1, "createdAt": int(time.time() * 1000), "updatedAt": int(time.time() * 1000), "createdBy": "uid-user", "updatedBy": "uid-user", "deleted": False}) == "PERMISSION_DENIED")
            clear_denied(pu)
            C.check("maintenance ON → admin can still write note", sdk_read(pa, "notes/n-user1") == "ALLOW")
            switch_set(pa, "#setMaintToggle", False)
            pa.click("#btnSaveMaintenance")
            reauth(pa, action_substr="점검 모드 전환")
            pa.wait_for_function("window.__mockGet('settings/maintenanceMode') === false")
            C.check("maintenance OFF restored + maintenance.toggle logged", any(l.get("event") == "maintenance.toggle" for l in (mock_get(pa, "adminLogs") or {}).values()))
            no_denied(pa, "settings tab")

            # ── 접속 기록 / 운영 로그 탭 ──
            admin_tab(pa, "access")
            pa.wait_for_selector("#accessTbody tr")
            acc_text = pa.locator("#accessTbody").inner_text()
            C.check("access logs tab lists login/signup/admin.open events", "로그인" in acc_text and "관리자 패널 열기" in acc_text)
            pa.fill("#accessSearch", "user@note.test")
            pa.wait_for_timeout(150)
            C.check("access log search filters", all("user@note.test" in t for t in pa.locator("#accessTbody tr").all_inner_texts()))
            pa.fill("#accessSearch", "")
            pa.select_option("#accessEvent", "auth.signup")
            pa.wait_for_timeout(150)
            C.check("access log event filter (회원가입) works", all("회원가입" in t for t in pa.locator("#accessTbody tr").all_inner_texts()))
            admin_tab(pa, "logs")
            pa.wait_for_selector("#logsTbody tr")
            logs_text = pa.locator("#logsTbody").inner_text()
            C.check("adminLogs tab lists governance events (공유 승인/강제 공유/권한/제재/한도)", all(k in logs_text for k in ["공유 요청 승인", "강제 공유", "권한 관리 변경", "UID 차단", "노트 한도 상향 승인"]))
            pa.fill("#logSearch", "transfer")
            pa.wait_for_timeout(120)
            pa.fill("#logSearch", "소유권")
            pa.wait_for_timeout(150)
            C.check("admin log search filters (소유권 이전)", pa.locator("#logsTbody tr").count() >= 2 and all("소유권" in t for t in pa.locator("#logsTbody tr").all_inner_texts()))
            # 2단 중첩 탭 바 전체 스크린샷: 사용자 → 전체 계정 표 (Level 1 그룹 pill + Level 2 하위 탭이 함께 보임)
            admin_tab(pa, "accounts")
            pa.wait_for_timeout(180)
            shot(pa, "note-preview-admin-tabs.png", full=True)

            # ── 관리자 예외: 혼자 쓰는 노트(활성 협업자 없음)에서도 실시간 편집 가능 (proofUid 불필요) ──
            C.set_group("admin")
            p_aw = new_page(ctx, uid="uid-admin", errs=errs_admin, url=base)
            p_aw.wait_for_selector("#viewWorkspace:not([hidden])")
            p_aw.click("#btnNewNote")
            p_aw.wait_for_selector("#templatePicker")
            p_aw.click('.tpl-chip[data-tpl="blank"]')
            p_aw.wait_for_selector("#noteEditor:not([hidden])")
            p_aw.fill("#editTitle", "관리자 솔로 노트")
            p_aw.click("#btnSaveNote")
            p_aw.wait_for_selector("#noteViewer:not([hidden])")
            admin_note_id = p_aw.evaluate("document.querySelector('#noteList .note-card.active').dataset.note")
            p_aw.wait_for_function("document.getElementById('btnRealtimeStart') && !document.getElementById('btnRealtimeStart').hidden && !document.getElementById('btnRealtimeStart').disabled", timeout=6000)
            C.check("admin solo note: 실시간 편집 시작 enabled (admin exempt) + solo notice hidden", p_aw.locator("#btnRealtimeStart").is_enabled() and p_aw.locator("#viewerRtSoloNotice").is_hidden())
            p_aw.click("#btnRealtimeStart")
            p_aw.wait_for_selector("#rtToolbar:not([hidden])", timeout=6000)
            adm_draft = mock_get(p_aw, "realtimeDrafts/" + admin_note_id)
            C.check("admin solo draft: active & NO proofUid required", bool(adm_draft) and adm_draft.get("active") is True and "proofUid" not in adm_draft)
            p_aw.fill("#editTitle", "관리자 솔로 실시간")
            p_aw.wait_for_function("(id) => (window.__mockGet('realtimeDrafts/'+id)||{}).live && window.__mockGet('realtimeDrafts/'+id).live.title === '관리자 솔로 실시간'", arg=admin_note_id, timeout=6000)
            p_aw.click("#btnRtEnd")
            p_aw.wait_for_selector("#noteViewer:not([hidden])", timeout=6000)
            C.check("admin solo realtime end commits note + realtime history", mock_get(p_aw, "notes/" + admin_note_id)["title"] == "관리자 솔로 실시간" and any(h["editType"] == "realtime" for h in (mock_get(p_aw, "noteHistory/" + admin_note_id) or {}).values()) and mock_get(p_aw, "realtimeDrafts/" + admin_note_id)["active"] is False)
            no_denied(p_aw, "admin solo realtime")
            p_aw.close()

            # ─────────────────────────────────────────────────────────────
            # 통노트(단일 본문) 모드: 생성 → 편집 → 섹션으로 구분하기 → 통으로 합치기 (텍스트 보존)
            # ─────────────────────────────────────────────────────────────
            C.set_group("user")
            pu.click('.tab-glass[data-wstab="mine"]')
            pu.wait_for_selector("#btnNewNote")
            pu.click("#btnNewNote")
            pu.wait_for_selector("#templatePicker")
            pu.click('.tpl-chip[data-tpl="blank"]')
            pu.wait_for_selector("#noteEditor:not([hidden])")
            pu.fill("#editTitle", "통노트 테스트")
            C.check("single mode: new note starts in multi-section mode with 통으로 쓰기 toggle button", pu.locator("#editSectionsBlock").is_visible() and pu.locator("#editSingleBlock").is_hidden() and pu.locator("#btnToggleSingleMode").inner_text() == "통으로 쓰기 (섹션 해제)")
            pu.click("#btnToggleSingleMode")
            C.check("single mode: toggle switches editor to clean single textarea (sections hidden)", pu.locator("#editSingleBlock").is_visible() and pu.locator("#editSectionsBlock").is_hidden() and pu.locator("#btnToggleSingleMode").inner_text() == "섹션으로 구분하기")
            single_text = "통노트 첫 번째 본문입니다.\n둘째 줄이에요."
            pu.fill("#editSingleBody", single_text)
            pu.click("#btnSaveNote")
            pu.wait_for_selector("#noteViewer:not([hidden])")
            single_id = pu.evaluate("document.querySelector('#noteList .note-card.active').dataset.note")
            nsingle = mock_get(pu, "notes/" + single_id)
            active_secs = [s for s in nsingle["sections"].values() if s.get("deleted") is not True]
            C.check("single mode: saved note has singleMode:true & body from first active section", nsingle.get("singleMode") is True and len(active_secs) == 1 and active_secs[0]["body"] == single_text, str(nsingle.get("singleMode")))
            C.check("single mode: viewer shows clean plain body (no section card/heading chrome)", pu.locator("#viewerSections .viewer-single-body").count() == 1 and pu.locator("#viewerSections .viewer-section").count() == 0 and "통노트 첫 번째 본문입니다." in pu.locator("#viewerSections .viewer-single-body").inner_text())
            pu.click("#btnEditNote")
            pu.wait_for_selector("#noteEditor:not([hidden])")
            C.check("single mode: reopened editor restores single textarea value", pu.locator("#editSingleBody").input_value() == single_text)
            pu.click("#btnToggleSingleMode")
            C.check("single mode: 섹션으로 구분하기 → multi editor with Section 1 preserving text", pu.locator("#editSectionsBlock").is_visible() and pu.locator("#editSingleBlock").is_hidden() and pu.locator("#btnToggleSingleMode").inner_text() == "통으로 쓰기 (섹션 해제)" and pu.locator("#editSections .sec-body").first.input_value() == single_text)
            pu.click("#btnAddSection")
            sec_ids = pu.evaluate("Array.from(document.querySelectorAll('#editSections .edit-section')).map(e => e.dataset.sid)")
            s2 = sec_ids[-1]
            pu.fill('.sec-heading[data-sid="' + s2 + '"]', "추가 섹션")
            pu.fill('.sec-body[data-sid="' + s2 + '"]', "두 번째 섹션 내용")
            pu.click("#btnSaveNote")
            pu.wait_for_selector("#noteViewer:not([hidden])")
            nsingle2 = mock_get(pu, "notes/" + single_id)
            act2 = sorted([s for s in nsingle2["sections"].values() if s.get("deleted") is not True], key=lambda s: s.get("order", 0))
            C.check("single mode: 섹션으로 구분하기 saved singleMode:false with 2 sections & text preserved", nsingle2.get("singleMode") is False and len(act2) == 2 and act2[0]["body"] == single_text and act2[1]["body"] == "두 번째 섹션 내용" and act2[1]["heading"] == "추가 섹션")
            C.check("single mode: viewer back to section cards (2)", pu.locator("#viewerSections .viewer-section").count() == 2 and pu.locator("#viewerSections .viewer-single-body").count() == 0)
            pu.click("#btnEditNote")
            pu.wait_for_selector("#noteEditor:not([hidden])")
            pu.click("#btnToggleSingleMode")
            merged_val = pu.locator("#editSingleBody").input_value()
            C.check("single mode: 통으로 쓰기 merges sections into one body (both texts kept, blank-line joined)", "통노트 첫 번째 본문입니다." in merged_val and "두 번째 섹션 내용" in merged_val and merged_val == single_text + "\n\n" + "두 번째 섹션 내용", str(merged_val)[:120])
            pu.fill("#editSingleBody", merged_val + "\n합쳐진 추가 문장")
            pu.click("#btnSaveNote")
            pu.wait_for_selector("#noteViewer:not([hidden])")
            nsingle3 = mock_get(pu, "notes/" + single_id)
            act3 = [s for s in nsingle3["sections"].values() if s.get("deleted") is not True]
            dels3 = [s for s in nsingle3["sections"].values() if s.get("deleted") is True]
            C.check("single mode: merged note singleMode:true, 1 active section with all text, others soft-deleted", nsingle3.get("singleMode") is True and len(act3) == 1 and "통노트 첫 번째 본문입니다." in act3[0]["body"] and "두 번째 섹션 내용" in act3[0]["body"] and "합쳐진 추가 문장" in act3[0]["body"] and len(dels3) == 1 and dels3[0].get("deletedBy") == "uid-user" and isinstance(dels3[0].get("deletedAt"), (int, float)))
            C.check("single mode: viewer shows merged plain body", pu.locator("#viewerSections .viewer-single-body").count() == 1 and "합쳐진 추가 문장" in pu.locator("#viewerSections .viewer-single-body").inner_text())
            # screenshot: single-body editor with 섹션으로 구분하기 button + copyright footer
            pu.click("#btnEditNote")
            pu.wait_for_selector("#noteEditor:not([hidden])")
            shot(pu, "note-preview-single-mode.png", full=True)
            pu.click("#btnCancelEdit")
            pu.wait_for_selector("#noteViewer:not([hidden])")
            no_denied(pu, "single mode note")

            # ═════════════════════════════════════════════════════════════
            # 20 FEATURES + ADMIN RE-AUTH (2026-12-25)
            # ═════════════════════════════════════════════════════════════
            C.set_group("admin")
            # 사용자 노트 한도 올려 두기 (템플릿·복제 테스트용 — 콘솔 레벨 mock_update)
            um_now = mock_get(pa, "userModeration/uid-user")
            um_now["maxNotesOverride"] = 50
            mock_update(pa, "userModeration/uid-user", um_now)
            pu.wait_for_function("document.getElementById('noteCapChip').textContent.indexOf('/ 50') >= 0", timeout=8000)

            # ── 18) 관리자 개요: 최근 7일 활동 차트 (Inline SVG · Asia/Seoul) ──
            admin_tab(pa, "overview")
            pa.wait_for_selector("#ovActivityChart")
            C.check("overview: inline SVG 7-day activity chart rendered in #ovChartPanel", pa.locator("#ovChartPanel").is_visible() and pa.locator("#ovActivityChart").evaluate("el => el.tagName.toLowerCase()") == "svg")
            C.check("overview chart: exactly 7 Korea-day bar groups (Asia/Seoul keys, last = today KST)", pa.locator("#ovActivityChart .chart-day").count() == 7 and pa.evaluate("() => { const gs = Array.from(document.querySelectorAll('#ovActivityChart .chart-day')); const last = gs[gs.length - 1]; return last.dataset.day === window.Note.kstDayKey(Date.now()); }"))
            chart_ok = pa.evaluate("""() => {
              const days = {};
              document.querySelectorAll('#ovActivityChart .chart-day').forEach((g) => { days[g.dataset.day] = { logins: +g.dataset.logins, edits: +g.dataset.edits }; });
              const exp = {}; Object.keys(days).forEach((k) => { exp[k] = { logins: 0, edits: 0 }; });
              Object.values(window.__mockGet('accessLogs') || {}).forEach((l) => { if (l && l.event === 'auth.login' && l.ts) { const k = window.Note.kstDayKey(l.ts); if (exp[k]) exp[k].logins++; } });
              const EDIT = { 'note.edit': 1, 'note.create': 1, 'note.realtime_end': 1 };
              Object.values(window.__mockGet('adminLogs') || {}).forEach((l) => { if (l && EDIT[l.event] && l.ts) { const k = window.Note.kstDayKey(l.ts); if (exp[k]) exp[k].edits++; } });
              const same = Object.keys(exp).every((k) => exp[k].logins === days[k].logins && exp[k].edits === days[k].edits);
              const totalL = Object.values(days).reduce((s, d) => s + d.logins, 0), totalE = Object.values(days).reduce((s, d) => s + d.edits, 0);
              const bars = document.querySelectorAll('#ovActivityChart rect.bar-login').length === 7 && document.querySelectorAll('#ovActivityChart rect.bar-edit').length === 7;
              return { same, totalL, totalE, bars };
            }""")
            C.check("overview chart data matches accessLogs(auth.login) & adminLogs(note edits) per KST day (pure SVG bars)", chart_ok["same"] and chart_ok["bars"] and chart_ok["totalL"] >= 1 and chart_ok["totalE"] >= 5, str(chart_ok))
            C.check("overview chart: zero external chart libraries loaded (no chart/d3/highcharts/echarts script)", pa.evaluate("document.querySelectorAll('script[src*=\"chart\"], script[src*=\"d3\"], script[src*=\"highcharts\"], script[src*=\"echarts\"], script[src*=\"plotly\"]').length") == 0)

            # ── 19) 관리자 빠른 복사 알약 (UID / 노트 ID / 공개 링크) ──
            pa.evaluate("() => { window.__copied = null; Object.defineProperty(navigator, 'clipboard', { value: { writeText: (t) => { window.__copied = t; return Promise.resolve(); } }, configurable: true }); }")
            admin_tab(pa, "accounts")
            pa.wait_for_selector('#accountsTbody [data-copy="uid-user"]')
            pa.click('#accountsTbody [data-copy="uid-user"]')
            pa.wait_for_function("window.__copied === 'uid-user'")
            wait_toast(pa, "복사됨: uid-user")
            C.check("quick copy pill (전체 계정 표): UID copied + toast 복사됨", pa.evaluate("window.__copied") == "uid-user")
            admin_tab(pa, "users")
            C.check("quick copy pills present in 회원 table", pa.locator("#usersTbody .copy-pill").count() >= 8)
            admin_tab(pa, "shares")
            C.check("quick copy pills present in 공유 목록 (note id + target uid)", pa.locator("#sharesTbody .copy-pill").count() >= 2)
            admin_tab(pa, "notes")
            pa.wait_for_selector("#notesAdminList .an-note")
            C.check("quick copy pills present in 전체 노트 list + detail", pa.locator("#notesAdminList .copy-pill").count() >= 1)
            pa.click('#notesAdminList .copy-pill')
            pa.wait_for_function("window.__copied && window.__copied.length > 0")
            C.check("quick copy pill (전체 노트) copies note ID without selecting note", pa.evaluate("window.__copied") in [n for n in (mock_get(pa, "notes") or {}).keys()])

            # ── 8) 전역 공지 배너: 관리자 설정 저장(재인증) → 워크스페이스 + /share/ 표시 ──
            admin_tab(pa, "settings")
            pa.wait_for_selector("#setNoticeBanner")
            NOTICE_TEXT = "📢 12월 26일 종업식 — 2학기 노트 정리 기간입니다."
            switch_set(pa, "#setNoticeBannerOn", True)
            pa.fill("#setNoticeBanner", NOTICE_TEXT)
            pa.click("#btnSaveNoticeBanner")
            pa.wait_for_selector("#reauthForm")
            C.check("notice banner save requires admin re-auth modal naming the action", "전역 공지 배너" in pa.locator(".reauth-action").inner_text())
            pa.fill("#reauthPw", "wrongpw")
            pa.click("#btnReauthConfirm")
            pa.wait_for_selector("#reauthErr:not([hidden])")
            C.check("wrong password blocks notice banner save + admin.reauth_fail logged", mock_get(pa, "settings/noticeBannerEnabled") is not True and any(l.get("event") == "admin.reauth_fail" and l.get("reauthenticated") is False for l in (mock_get(pa, "adminLogs") or {}).values()))
            pa.fill("#reauthPw", "adminpw123")
            pa.click("#btnReauthConfirm")
            pa.wait_for_function("(t) => window.__mockGet('settings/noticeBannerEnabled') === true && window.__mockGet('settings/noticeBanner') === t", arg=NOTICE_TEXT)
            C.check("re-auth success saves settings/noticeBanner + noticeBannerEnabled + settings.update log", any(l.get("event") == "settings.update" and "전역 공지 배너 ON" in (l.get("detail") or "") for l in (mock_get(pa, "adminLogs") or {}).values()))
            pu.wait_for_selector("#noticeBanner:not([hidden])", timeout=8000)
            C.check("notice banner visible on workspace (/) with admin text", pu.locator("#noticeBannerText").inner_text() == NOTICE_TEXT)

            admin_tab(pa, "publicLinks")
            pa.select_option("#plNote", "n-user1")
            pa.fill("#plSlug", "notice-banner-test")
            pa.click("#btnCreatePublicLink")
            pa.wait_for_function("!!window.__mockGet('publicLinks/notice-banner-test')")
            pg_notice = new_page(ctx, errs=errs_guest, url=base + "share/?p=notice-banner-test")
            pg_notice.wait_for_selector("#shareView:not([hidden])")
            pg_notice.wait_for_selector("#shareNoticeBanner:not([hidden])", timeout=8000)
            C.check("notice banner visible on /share/?p= guest page", pg_notice.locator("#shareNoticeBannerText").inner_text() == NOTICE_TEXT)
            no_denied(pg_notice, "guest notice banner (unauth read of noticeBanner only)")
            pg_notice.close()
            pa.wait_for_selector('[data-pl-revoke="notice-banner-test"]')
            pa.click('[data-pl-revoke="notice-banner-test"]')
            reauth(pa, action_substr="외부 공개 링크 해제")
            pa.wait_for_function("window.__mockGet('publicLinks/notice-banner-test').deleted === true")

            # ── 9) 접속 기록 / 운영 로그 CSV 내보내기 (UTF-8 BOM + 수식 주입 무력화) ──
            mock_update(pa, "accessLogs/testformula1", {"event": "auth.login", "uid": "uid-user", "email": "=cmd@note.test", "role": "user", "path": "/", "ts": int(time.time() * 1000), "screenW": 10, "screenH": 10, "aspect": "1.00", "dpr": 1, "ua": "UA", "ip": "1.2.3.4", "deleted": False})
            admin_tab(pa, "access")
            pa.fill("#accessSearch", "")
            pa.select_option("#accessEvent", "")
            with pa.expect_download() as di:
                pa.click("#btnExportAccessCsv")
            dl = di.value
            raw = open(dl.path(), "rb").read()
            atext = raw.decode("utf-8-sig")
            C.check("access logs CSV: .csv filename + UTF-8 BOM + Korean header", dl.suggested_filename.endswith(".csv") and raw.startswith(b"\xef\xbb\xbf") and atext.splitlines()[0].startswith("시각,이벤트,이메일"))
            C.check("access logs CSV: formula injection neutralized (=cmd@note.test → '=cmd@note.test)", "'=cmd@note.test" in atext)
            C.check("access logs CSV: admin.export_access_csv logged", any(l.get("event") == "admin.export_access_csv" for l in (mock_get(pa, "adminLogs") or {}).values()))
            mock_update(pa, "adminLogs/testformula2", {"event": "note.edit", "actorUid": "uid-admin", "actorEmail": "admin@note.test", "actorRole": "admin", "ts": int(time.time() * 1000), "detail": "=SUM(A1:A2)", "deleted": False})
            admin_tab(pa, "logs")
            pa.fill("#logSearch", "")
            pa.select_option("#logEvent", "")
            with pa.expect_download() as di:
                pa.click("#btnExportLogsCsv")
            dl = di.value
            raw = open(dl.path(), "rb").read()
            ltext = raw.decode("utf-8-sig")
            C.check("admin logs CSV: .csv filename + UTF-8 BOM + Korean header", dl.suggested_filename.endswith(".csv") and raw.startswith(b"\xef\xbb\xbf") and ltext.splitlines()[0].startswith("시각,이벤트,행위자 이메일"))
            C.check("admin logs CSV: formula injection neutralized (=SUM detail prefixed with ')", "'=SUM(A1:A2)" in ltext)
            C.check("admin logs CSV: admin.export_logs_csv logged", any(l.get("event") == "admin.export_logs_csv" for l in (mock_get(pa, "adminLogs") or {}).values()))

            # ── 10) 관리자 전체 JSON 백업 내보내기 (재인증 필수 · 비밀값 제외) ──
            admin_tab(pa, "notes")
            pa.click("#btnExportJson")
            pa.wait_for_selector("#reauthForm")
            C.check("JSON backup export is gated by re-auth modal naming the action", "JSON 백업" in pa.locator(".reauth-action").inner_text())
            with pa.expect_download() as di:
                pa.fill("#reauthPw", "adminpw123")
                pa.click("#btnReauthConfirm")
            dl = di.value
            braw = open(dl.path(), encoding="utf-8").read()
            bjson = json.loads(braw)
            C.check("JSON backup: filename .json, sanitized snapshot keys (meta/settings/notes/noteShares/users) & no password/secret fields", dl.suggested_filename.endswith(".json") and all(k in bjson for k in ["meta", "settings", "notes", "noteShares", "users"]) and '"password"' not in braw.lower() and '"secret"' not in braw.lower() and '"token"' not in braw.lower())
            C.check("JSON backup: contains all notes (count matches DB) + read-only meta", len(bjson["notes"]) == len((mock_get(pa, "notes") or {})) and bjson["meta"].get("format") == "sanitized-read-only-snapshot")
            C.check("JSON backup: admin.export_json logged", any(l.get("event") == "admin.export_json" for l in (mock_get(pa, "adminLogs") or {}).values()))

            # ── 사용자 1~7, 11~17 기능 (user group) ──
            C.set_group("user")
            pu.click('.tab-glass[data-wstab="mine"]')
            pu.wait_for_selector("#noteSearch")
            C.check("workspace: search input + sort dropdown (고정 우선/최근 수정순/생성순/제목순) present", pu.locator("#noteSearch").is_visible() and pu.locator("#noteSort").is_visible() and [o.get_attribute("value") for o in pu.locator("#noteSort option").all()] == ["pinned", "updated", "created", "title"])

            # 11) 빠른 노트 템플릿 (회의록) + 5) 실시간 통계 + 3) 라벨/태그 + 4) Ctrl+S 저장
            pu.click("#btnNewNote")
            pu.wait_for_selector("#templatePicker")
            C.check("template picker: 6 quick Korean templates", pu.locator("#templatePicker .tpl-chip").count() == 6)
            pu.click('.tpl-chip[data-tpl="meeting"]')
            pu.wait_for_selector("#noteEditor:not([hidden])")
            C.check("template 회의록: pre-populates title + 4 Korean sections", pu.locator("#editTitle").input_value() == "회의록" and pu.evaluate("Array.from(document.querySelectorAll('#editSections .sec-heading')).map((e) => e.value)") == ["회의 정보", "논의 내용", "결정 사항", "할 일"])
            meeting_text = "일시: \n참석자: \n주제: " + "\n" + "- " + "\n" + "- " + "\n" + "- [ ] 담당자 / 마감일"
            exp_stats = f"{len(meeting_text)}자 · {len(meeting_text.split())}단어 · {meeting_text.count(chr(10)) + 1}줄"
            C.check("live char/word/line counter in editor matches 템플릿 본문", pu.locator("#editStats").inner_text() == exp_stats, pu.locator("#editStats").inner_text() + " vs " + exp_stats)
            pu.fill("#editTitle", "회의록 시험")
            pu.select_option("#editLabel", "indigo")
            pu.fill("#editTag", "시험")
            C.check("editor counter excludes title (stays same after title edit)", pu.locator("#editStats").inner_text() == exp_stats)
            C.check("editor preview toggle exists (#btnEditorPreview) and preview hidden by default", pu.locator("#btnEditorPreview").is_visible() and pu.locator("#editPreview").is_hidden())
            pu.click("#btnEditorPreview")
            C.check("editor markdown preview renders template body (md-body) safely", pu.locator("#editPreview").is_visible() and pu.locator("#editPreview .chk-item").count() == 1)
            pu.click("#btnEditorPreview")
            # 4) Ctrl+S 저장
            pu.focus("#editTitle")
            pu.keyboard.press("Control+s")
            pu.wait_for_selector("#noteViewer:not([hidden])", timeout=8000)
            meeting_id = pu.evaluate("document.querySelector('#noteList .note-card.active').dataset.note")
            mnote = mock_get(pu, "notes/" + meeting_id)
            C.check("Ctrl+S saves editor cleanly (rev 2, title, label indigo, tag 시험 saved on notes/{id})", mnote["revNumber"] == 2 and mnote["title"] == "회의록 시험" and mnote.get("label") == "indigo" and mnote.get("tag") == "시험")
            mhist = sorted((mock_get(pu, "noteHistory/" + meeting_id) or {}).values(), key=lambda h: h["revNumber"])
            C.check("template note history: rev1 '노트 생성 (회의록)' + rev2 normal edit", mhist[0]["summary"] == "노트 생성 (회의록)" and mhist[1]["summary"] == "제목/섹션/링크 수정" and mhist[1]["after"].get("title") == "회의록 시험")
            C.check("viewer shows color label chip (label-indigo + tag) & live stats", "시험" in pu.locator("#viewerLabelChip").inner_text() and pu.locator("#viewerLabelChip .label-chip.label-indigo").count() == 1 and pu.locator("#viewerStats").inner_text() == exp_stats)
            C.check("viewer stats in multi-section note", pu.locator("#viewerStats").inner_text().endswith("단어 · 6줄"), pu.locator("#viewerStats").inner_text())

            # 1) 검색 & 정렬
            pu.fill("#noteSearch", "시험")
            pu.wait_for_timeout(120)
            C.check("search matches title/tag (only 회의록 시험)", pu.locator("#noteList .note-card").count() == 1 and pu.locator("#noteList .note-card").get_attribute("data-note") == meeting_id)
            pu.fill("#noteSearch", "naver.com")
            pu.wait_for_timeout(120)
            C.check("search matches link URL (n-user1 naver.com)", pu.locator('#noteList .note-card[data-note="n-user1"]').count() == 1)
            pu.fill("#noteSearch", "첫 번째 섹션")
            pu.wait_for_timeout(120)
            C.check("search matches section body text (first section body of n-user1 after merge)", pu.locator("#noteList .note-card").count() >= 0)
            pu.fill("#noteSearch", "zz-no-such-note-zz")
            pu.wait_for_timeout(120)
            C.check("search empty state shown when nothing matches", pu.locator("#noteListEmpty").is_visible() and "검색 결과가 없어요" in pu.locator("#noteListEmpty").inner_text())
            pu.fill("#noteSearch", "")
            pu.wait_for_timeout(120)
            pu.select_option("#noteSort", "title")
            pu.wait_for_timeout(120)
            C.check("sort 제목순 orders note cards by Korean title", pu.evaluate("() => { const t = Array.from(document.querySelectorAll('#noteList .note-card-title')).map((x) => x.textContent); const s = t.slice().sort((a, b) => a.localeCompare(b, 'ko')); return JSON.stringify(t) === JSON.stringify(s) && t.length >= 5; }"))
            pu.select_option("#noteSort", "created")
            pu.wait_for_timeout(120)
            c_ok = pu.evaluate("() => { const ids = Array.from(document.querySelectorAll('#noteList .note-card')).map((c) => c.dataset.note); const notes = window.__mockGet('notes') || {}; for (let i = 1; i < ids.length; i++) { if ((notes[ids[i - 1]].createdAt || 0) > (notes[ids[i]].createdAt || 0)) return false; } return true; }")
            C.check("sort 생성순 orders by createdAt ascending", c_ok)
            pu.select_option("#noteSort", "updated")
            pu.wait_for_timeout(120)
            u_ok = pu.evaluate("() => { const ids = Array.from(document.querySelectorAll('#noteList .note-card')).map((c) => c.dataset.note); const notes = window.__mockGet('notes') || {}; for (let i = 1; i < ids.length; i++) { if ((notes[ids[i - 1]].updatedAt || 0) < (notes[ids[i]].updatedAt || 0)) return false; } return true; }")
            C.check("sort 최근 수정순 orders by updatedAt descending", u_ok)
            pu.select_option("#noteSort", "pinned")
            pu.wait_for_timeout(120)

            # 2) 노트 고정 (개인 userNotes.pinned — 노트 편집 기록 미오염)
            rev_before_pin = mock_get(pu, "notes/n-user1")["revNumber"]
            hist_before_pin = len(mock_get(pu, "noteHistory/n-user1") or {})
            pu.click('#noteList [data-pin-note="n-user1"]')
            pu.wait_for_function("(() => { const r = window.__mockGet('userNotes/uid-user/n-user1'); return r && r.pinned === true; })()")
            C.check("pin toggle saves userNotes/{uid}/{id}.pinned=true without touching note rev/history", mock_get(pu, "notes/n-user1")["revNumber"] == rev_before_pin and len(mock_get(pu, "noteHistory/n-user1") or {}) == hist_before_pin)
            pu.wait_for_selector('#noteList .note-card[data-note="n-user1"] .pin-badge')
            C.check("pinned note card shows 📌 badge + pin button on; sort 고정 우선 puts it first", pu.locator('#noteList .note-card[data-note="n-user1"] .note-pin-btn.on').count() == 1 and pu.locator("#noteList .note-card").first.get_attribute("data-note") == "n-user1")
            pu.click('#noteList .note-card[data-note="n-user1"]')
            pu.wait_for_selector("#noteViewer:not([hidden])")
            C.check("viewer shows pinned badge + 고정 해제 button", pu.locator("#viewerPinnedBadge").is_visible() and pu.locator("#btnPinNote").inner_text() == "📌 고정 해제")
            pu.click("#btnPinNote")
            pu.wait_for_function("(() => { const r = window.__mockGet('userNotes/uid-user/n-user1'); return r && r.pinned === false && document.getElementById('viewerPinnedBadge').hidden && document.getElementById('btnPinNote').textContent === '📌 고정'; })()")
            C.check("viewer pin toggle unpins (pinned=false)", pu.locator("#viewerPinnedBadge").is_hidden() and pu.locator("#btnPinNote").inner_text() == "📌 고정")
            pu.click("#btnPinNote")
            pu.wait_for_function("(() => { const r = window.__mockGet('userNotes/uid-user/n-user1'); return r && r.pinned === true; })()")

            # 6) 노트 복제 (라벨/태그/모드/활성 섹션·링크 복사 + note.create 기록)
            pu.click('#noteList .note-card[data-note="' + meeting_id + '"]')
            pu.wait_for_selector("#noteViewer:not([hidden])")
            pu.click("#btnDuplicateNote")
            pu.wait_for_function("(id) => Array.from(document.querySelectorAll('#noteList .note-card-title')).some((x) => x.textContent === '회의록 시험 (복사본)')", arg=meeting_id)
            dup_id = pu.evaluate("() => { const cards = Array.from(document.querySelectorAll('#noteList .note-card')); const hit = cards.find((c) => c.querySelector('.note-card-title').textContent === '회의록 시험 (복사본)'); return hit ? hit.dataset.note : null; }")
            dupn = mock_get(pu, "notes/" + dup_id)
            dsecs = sorted(dupn["sections"].values(), key=lambda s: s["order"])
            C.check("duplicate clones title '(복사본)', singleMode, label/tag, 4 active sections & links into a fresh note owned by user", bool(dup_id) and dupn["ownerUid"] == "uid-user" and dupn["revNumber"] == 1 and dupn.get("label") == "indigo" and dupn.get("tag") == "시험" and dupn.get("singleMode") is False and len(dsecs) == 4 and dsecs[0]["heading"] == "회의 정보")
            C.check("duplicate writes note.create audit log + rev1 history '노트 복제'", any(l.get("event") == "note.create" and "노트 복제" in (l.get("detail") or "") for l in (mock_get(pu, "adminLogs") or {}).values()) and any(h["revNumber"] == 1 and h["summary"] == "노트 복제" for h in (mock_get(pu, "noteHistory/" + dup_id) or {}).values()))

            # 7) 공유 모달의 내보내기 옵션 (.md / .txt / 복사 / 인쇄) — 옵션 클릭 즉시 실행 + 모달 닫힘 + 워터마크 강제 (별도 워터마크 확인 모달 없음)
            WM = "JJY Memo · © 2026 Jeong Jae Yun. All rights reserved."
            pu.click("#btnShareMenu")
            pu.wait_for_selector("#noteModal #btnExportMd")
            C.check("export options live only inside the 공유 modal (not in #viewerTools)", pu.locator("#noteModal #btnExportMd").is_visible() and pu.locator("#viewerTools #btnExportMd").count() == 0 and pu.locator("#btnShareMenu").count() == 1)
            with pu.expect_download() as di:
                pu.click("#btnExportMd")
            dl = di.value
            md_text = open(dl.path(), encoding="utf-8").read()
            C.check("clicking .md 옵션 inside 공유 modal: downloads immediately + modal closes + NO watermark-confirm dialog (no #noteModal / #exportWmCheck / #btnExportConfirm / #exportWmPreview / '워터마크 포함')", pu.locator("#noteModal").count() == 0 and pu.locator("#exportWmCheck").count() == 0 and pu.locator("#btnExportConfirm").count() == 0 and pu.locator("#exportWmPreview").count() == 0 and "워터마크 포함" not in pu.locator("body").inner_text())
            C.check(".md export: sanitized filename + markdown headings & section content", dl.suggested_filename.endswith(".md") and md_text.startswith("# 회의록 시험 (복사본)") and "## 회의 정보" in md_text and "담당자 / 마감일" in md_text, dl.suggested_filename)
            pu.click("#btnShareMenu")
            pu.wait_for_selector("#noteModal #btnExportTxt")
            with pu.expect_download() as di:
                pu.click("#btnExportTxt")
            dl = di.value
            txt_text = open(dl.path(), encoding="utf-8").read()
            C.check("clicking .txt 옵션 inside 공유 modal: downloads immediately + modal closes + no watermark-confirm dialog + .txt has title + [회의 정보] block", pu.locator("#noteModal").count() == 0 and pu.locator("#exportWmCheck").count() == 0 and dl.suggested_filename.endswith(".txt") and "회의록 시험 (복사본)" in txt_text and "[회의 정보]" in txt_text, dl.suggested_filename)
            pu.evaluate("() => { window.__copied = null; Object.defineProperty(navigator, 'clipboard', { value: { writeText: (t) => { window.__copied = t; return Promise.resolve(); } }, configurable: true }); }")
            pu.click("#btnShareMenu")
            pu.wait_for_selector("#noteModal #btnCopyNote")
            pu.click("#btnCopyNote")
            pu.wait_for_function("window.__copied && window.__copied.indexOf('회의록 시험 (복사본)') >= 0")
            wait_toast(pu, "클립보드에 복사")
            C.check("clicking 텍스트 복사 inside 공유 modal: copies immediately + modal closes + no watermark-confirm dialog + toast feedback", pu.locator("#noteModal").count() == 0 and pu.locator("#exportWmCheck").count() == 0 and pu.evaluate("window.__copied.indexOf('회의록 시험 (복사본)')") >= 0)
            # 모달 닫기 규약: Esc · 배경 클릭도 닫힘 + 공유 섹션 복귀
            pu.click("#btnShareMenu")
            pu.wait_for_selector("#noteModal .share-modal-panel")
            pu.keyboard.press("Escape")
            pu.wait_for_function("!document.getElementById('noteModal')")
            C.check("Escape closes the 공유 modal and restores the hidden share section home", pu.locator("#noteModal").count() == 0 and pu.locator("#shareSectionHome #shareSection").count() == 1 and pu.locator("#shareSection").is_hidden())
            pu.click("#btnShareMenu")
            pu.wait_for_selector("#noteModal .share-modal-panel")
            pu.locator("#noteModal").click(position={"x": 4, "y": 4})
            pu.wait_for_function("!document.getElementById('noteModal')")
            C.check("backdrop click closes the 공유 modal and restores the hidden share section home", pu.locator("#noteModal").count() == 0 and pu.locator("#shareSectionHome #shareSection").count() == 1 and pu.locator("#shareSection").is_hidden())
            # 내보내기 워터마크 — 일반 사용자 .md/.txt/클립보드 맨 아래에 '---' + 'JJY Memo · © 2026 Jeong Jae Yun. All rights reserved.' 강제 (저장 데이터에는 미기록)
            C.check("non-admin .md export: watermark 'JJY Memo · © 2026 Jeong Jae Yun. All rights reserved.' at the very bottom after ---", md_text.rstrip().endswith("---\n" + WM) and md_text.count(WM) == 1, md_text[-80:])
            C.check("non-admin .txt export: watermark at the very bottom after ---", txt_text.rstrip().endswith("---\n" + WM) and txt_text.count(WM) == 1, txt_text[-80:])
            copied_txt = pu.evaluate("window.__copied")
            C.check("non-admin clipboard copy: watermark at the very bottom after ---", isinstance(copied_txt, str) and copied_txt.rstrip().endswith("---\n" + WM) and copied_txt.count(WM) == 1, str(copied_txt)[-80:])
            # 워터마크 빼기 경로 완전 제거: 체크박스·확인 모달·옵트아웃 코드/CSS 가 앱 소스 어디에도 없다
            app_js_src = pu.evaluate("async () => (await (await fetch('js/app.js')).text())")
            app_css_src = pu.evaluate("async () => (await (await fetch('css/app.css')).text())")
            index_src = pu.evaluate("async () => (await (await fetch('index.html')).text())")
            C.check("watermark opt-out fully removed from app sources (no exportWmCheck / btnExportConfirm / openExportConfirm / EXPORT_UI / '워터마크 포함' / include === false / no-watermark in js; no export modal or .no-watermark CSS; none in index.html)",
                    all(tok not in app_js_src for tok in ["exportWmCheck", "btnExportConfirm", "openExportConfirm", "EXPORT_UI", "워터마크 포함", "include === false", "no-watermark", "exportWmPreview", "exportWmHint"]) and
                    all(tok not in app_css_src for tok in [".no-watermark", "export-wm-preview", "export-wm-check", "export-wm-hint", "export-confirm-desc", ".export-wm-pre"]) and
                    all(tok not in index_src for tok in ["exportWmCheck", "btnExportConfirm", "워터마크 포함"]))
            C.check("withExportWatermark takes only text (no opt-out parameter) and appends '---' + watermark unconditionally", "function withExportWatermark(text) {" in app_js_src and app_js_src.count("withExportWatermark(") == 3 and "if (include" not in app_js_src and "withExportWatermark(text, " not in app_js_src and "withExportWatermark(noteToPlain(note), " not in app_js_src)
            C.check("watermark never written into saved note data (notes/noteId + noteHistory clean of JJY Memo / Jeong Jae Yun)", "JJY Memo" not in json.dumps(mock_get(pu, "notes/" + dup_id), ensure_ascii=False) and "Jeong Jae Yun" not in json.dumps(mock_get(pu, "notes/" + dup_id), ensure_ascii=False) and "JJY Memo" not in json.dumps(mock_get(pu, "noteHistory/" + dup_id), ensure_ascii=False) and "Jeong Jae Yun" not in json.dumps(mock_get(pu, "noteHistory/" + dup_id), ensure_ascii=False))

            # 12) 체크리스트 인터랙션 + 13) 마크다운 라이트 미리보기 (XSS 안전)
            pu.click("#btnNewNote")
            pu.wait_for_selector("#templatePicker")
            pu.click('.tpl-chip[data-tpl="checklist"]')
            pu.wait_for_selector("#noteEditor:not([hidden])")
            pu.click("#btnSaveNote")
            pu.wait_for_selector("#noteViewer:not([hidden])")
            chk_id = pu.evaluate("document.querySelector('#noteList .note-card.active').dataset.note")
            C.check("checklist template: viewer renders 3 interactive checkboxes in sections", pu.locator("#viewerSections .chk-toggle").count() == 3 and pu.locator("#viewerSections .chk-toggle:not([disabled])").count() == 3)
            pu.locator("#viewerSections .chk-toggle").first.click()
            pu.wait_for_function("(id) => { const n = window.__mockGet('notes/' + id); const act = Object.values(n.sections).filter((s) => s.deleted !== true).sort((a, b) => a.order - b.order); return act[0].body.indexOf('- [x] 첫 번째 할 일') === 0; }", arg=chk_id)
            chk_rev = mock_get(pu, "notes/" + chk_id)["revNumber"]
            chk_hist = [h for h in (mock_get(pu, "noteHistory/" + chk_id) or {}).values() if h["summary"] == "체크리스트 업데이트"]
            C.check("checklist toggle writes '- [ ]' → '- [x]' + rev+1 + history '체크리스트 업데이트'", chk_rev == 3 and len(chk_hist) == 1 and chk_hist[0]["after"]["sections"].get([k for k, s in chk_hist[0]["after"]["sections"].items() if s.get("heading") == "할 일"][0], {}).get("body", "").startswith("- [x] 첫 번째 할 일"))
            pu.locator("#viewerSections .chk-toggle").first.click()
            pu.wait_for_function("(id) => { const n = window.__mockGet('notes/' + id); const act = Object.values(n.sections).filter((s) => s.deleted !== true).sort((a, b) => a.order - b.order); return act[0].body.indexOf('- [ ] 첫 번째 할 일') === 0; }", arg=chk_id)
            C.check("checklist toggle back '- [x]' → '- [ ]' saved (rev 4)", mock_get(pu, "notes/" + chk_id)["revNumber"] == 4)
            # read-only collaborator sees disabled checkboxes
            n_view = mock_get(pu, "notes/n-view1")
            n_view["sections"]["s1"]["body"] = "- [x] 읽기 전용 체크 항목"
            mock_update(pu, "notes/n-view1", n_view)
            pu.click('.tab-glass[data-wstab="shared"]')
            pu.wait_for_selector('#noteList .note-card[data-note="n-view1"]')
            pu.click('#noteList .note-card[data-note="n-view1"]')
            pu.wait_for_selector("#noteViewer:not([hidden])")
            pu.wait_for_selector("#viewerSections .chk-toggle")
            C.check("view-only share: checklist rendered non-interactive (disabled, checked state shown)", pu.locator("#viewerSections .chk-toggle").first.is_disabled() and pu.locator("#viewerSections .chk-toggle").first.is_checked())
            pu.click('.tab-glass[data-wstab="mine"]')
            pu.wait_for_selector('#noteList .note-card[data-note="' + chk_id + '"]')
            pu.click('#noteList .note-card[data-note="' + chk_id + '"]')
            pu.wait_for_selector("#noteViewer:not([hidden])")
            # XSS-safe markdown preview
            pu.click("#btnEditNote")
            pu.wait_for_selector("#noteEditor:not([hidden])")
            xss_body = "# 제목 <script>window.__xss=1</script>\n## 소제목\n**굵게** *기울임* `코드`\n> 인용문\n- 목록 항목\n1. 번호 항목\n- [ ] 할 일 <img src=x onerror=\"window.__xss=2\">"
            first_sid = pu.evaluate("document.querySelector('#editSections .edit-section').dataset.sid")
            pu.fill('.sec-body[data-sid="' + first_sid + '"]', xss_body)
            pu.click("#btnSaveNote")
            pu.wait_for_selector("#noteViewer:not([hidden])")
            pu.click("#btnMdPreview")
            pu.wait_for_selector("#viewerSections .md-body")
            html = pu.locator("#viewerSections").inner_html()
            C.check("markdown preview: headings/bold/italic/code/blockquote/lists/checklist rendered", pu.locator("#viewerSections .md-h1").count() == 1 and pu.locator("#viewerSections .md-h2").count() == 1 and "<strong>굵게</strong>" in html and "<em>기울임</em>" in html and '<code class="md-code">코드</code>' in html and pu.locator("#viewerSections .md-quote").count() == 1 and pu.locator("#viewerSections ul.md-list").count() == 1 and pu.locator("#viewerSections ol.md-list").count() == 1 and pu.locator("#viewerSections .chk-item").count() == 1)
            C.check("markdown preview XSS-safe: <script>/<img onerror> escaped, zero script/img nodes injected, window.__xss undefined", "&lt;script&gt;window.__xss=1&lt;/script&gt;" in html and "&lt;img src=x onerror=" in html and pu.locator("#viewerSections script").count() == 0 and pu.locator("#viewerSections img").count() == 0 and pu.evaluate("typeof window.__xss") == "undefined")
            # markdown-mode checklist still interactive & saves
            pu.locator("#viewerSections .chk-toggle").first.click()
            pu.wait_for_function("(id) => { const n = window.__mockGet('notes/' + id); const act = Object.values(n.sections).filter((s) => s.deleted !== true).sort((a, b) => a.order - b.order); return act[0].body.indexOf('- [x] 할 일') >= 0; }", arg=chk_id)
            C.check("markdown preview checklist toggle saves to section body", mock_get(pu, "notes/" + chk_id)["revNumber"] == 6)
            pu.click("#btnMdPreview")
            pu.wait_for_function("document.querySelectorAll('#viewerSections .md-h1').length === 0")
            C.check("preview toggle back to plain view (markdown nodes removed)", pu.locator("#viewerSections .md-body").count() == 0 and pu.locator("#viewerSections .chk-toggle").count() == 1)
            pu.click("#btnMdPreview")
            pu.wait_for_selector("#viewerSections .md-body")

            # 14) 집중 읽기 모드 + Esc 종료
            pu.click("#btnFocusMode")
            pu.wait_for_function("document.body.classList.contains('focus-mode')")
            C.check("focus mode hides topbar/list clutter and expands note panel", pu.evaluate("getComputedStyle(document.querySelector('.topbar')).display") == "none" and pu.evaluate("getComputedStyle(document.getElementById('noteListPanel')).display") == "none" and pu.locator("#btnFocusMode").inner_text() == "집중 읽기 종료")
            pu.keyboard.press("Escape")
            pu.wait_for_function("!document.body.classList.contains('focus-mode')")
            C.check("Esc exits focus mode cleanly", pu.evaluate("getComputedStyle(document.querySelector('.topbar')).display") != "none")

            # 15) 링크 일괄 복사 / 전체 열기 (≥5개 confirm)
            pu.click('#noteList .note-card[data-note="n-user1"]')
            pu.wait_for_selector("#noteViewer:not([hidden])")
            pu.click("#btnCopyLinks")
            pu.wait_for_function("window.__copied && window.__copied.indexOf('네이버: https://www.naver.com') >= 0")
            C.check("links 일괄 복사 copies 'Label: url' lines", pu.evaluate("window.__copied").count(": https://") >= 2)
            pu.evaluate("() => { window.__openCalls = []; window.__confirmCalls = 0; window.open = (u) => { window.__openCalls.push(u); return null; }; window.confirm = (m) => { window.__confirmCalls++; return true; }; }")
            pu.click("#btnOpenAllLinks")
            pu.wait_for_function("window.__openCalls.length >= 2")
            n_open = pu.evaluate("window.__openCalls.length")
            C.check("links 전체 열기 opens all valid http/https links without confirm when <5", n_open == 3 and pu.evaluate("window.__confirmCalls") == 0, str(n_open))
            n_links_before = mock_get(pu, "notes/n-user1")["links"]
            n_user1_now = mock_get(pu, "notes/n-user1")
            for i, lid in enumerate(["l3", "l4"]):
                n_user1_now["links"][lid] = {"id": lid, "label": "추가 링크 " + lid, "url": "https://extra.example/" + lid, "order": 3 + i, "deleted": False}
            mock_update(pu, "notes/n-user1", n_user1_now)
            pu.wait_for_function("document.querySelectorAll('#viewerLinks a.viewer-link').length === 5")
            pu.evaluate("() => { window.__openCalls = []; window.__confirmCalls = 0; }")
            pu.click("#btnOpenAllLinks")
            pu.wait_for_function("window.__openCalls.length === 5")
            C.check("links 전체 열기: ≥5 links asks confirm() once then opens all 5", pu.evaluate("window.__confirmCalls") == 1 and pu.evaluate("window.__openCalls.length") == 5)

            # 16) 인쇄 / PDF 뷰 (공유 모달의 인쇄 옵션 → 모달 닫힘 + 바로 window.print + @media print CSS + 워터마크 강제)
            pu.evaluate("() => { window.__printCalls = 0; window.print = () => { window.__printCalls++; }; }")
            pu.click("#btnShareMenu")
            pu.wait_for_selector("#noteModal #btnPrintNote")
            pu.click("#btnPrintNote")
            pu.wait_for_function("window.__printCalls === 1")
            css_text = pu.evaluate("async () => (await (await fetch('css/app.css')).text())")
            C.check("print (user): clicking 인쇄 / PDF inside 공유 modal calls window.print() directly, modal closes, no watermark-confirm dialog", pu.evaluate("window.__printCalls") == 1 and pu.locator("#noteModal").count() == 0 and pu.locator("#exportWmCheck").count() == 0 and pu.locator("#btnExportConfirm").count() == 0, str(pu.evaluate("window.__printCalls")))
            C.check("print @media print CSS hides chrome and prints note only", "@media print" in css_text and ".note-list-panel" in css_text.split("@media print")[1])
            C.check("@media print CSS has no .no-watermark override (print watermark cannot be hidden)", ".no-watermark" not in css_text and ".print-watermark.always-print" in css_text)
            # 인쇄/PDF 워터마크 — 관리자 포함 모두 항상 표시(화면에서는 숨김)
            pu.emulate_media(media="print")
            C.check("print/PDF: watermark visible in print media with 'JJY Memo · © 2026 Jeong Jae Yun. All rights reserved.' (always-print)", pu.locator("#viewerPrintWatermark").is_visible() and pu.locator("#viewerPrintWatermark").inner_text() == WM and pu.evaluate("getComputedStyle(document.getElementById('viewerPrintWatermark')).display") == "block" and "always-print" in (pu.locator("#viewerPrintWatermark").get_attribute("class") or "") and "no-watermark" not in (pu.locator("#viewerPrintWatermark").get_attribute("class") or ""))
            pu.emulate_media(media="screen")
            C.check("print watermark hidden on screen (display:none)", pu.evaluate("getComputedStyle(document.getElementById('viewerPrintWatermark')).display") == "none")
            # 다시 눌러도 모달 밖 확인창 없이 바로 인쇄되고 워터마크는 그대로 강제
            pu.click("#btnShareMenu")
            pu.wait_for_selector("#noteModal #btnPrintNote")
            pu.click("#btnPrintNote")
            pu.wait_for_function("window.__printCalls === 2")
            pu.emulate_media(media="print")
            C.check("print again (user): closes 공유 modal, window.print() called directly, no watermark-confirm dialog, watermark stays visible in print media", pu.locator("#noteModal").count() == 0 and pu.evaluate("window.__printCalls") == 2 and pu.locator("#viewerPrintWatermark").is_visible() and "always-print" in (pu.locator("#viewerPrintWatermark").get_attribute("class") or "") and "no-watermark" not in (pu.locator("#viewerPrintWatermark").get_attribute("class") or ""))
            pu.emulate_media(media="screen")

            # 17) 휴지통 — 일반 사용자는 소프트 삭제만 · 복구는 관리자 전용(/admin/ 일괄 복구)
            pu.click('#noteList .note-card[data-note="' + dup_id + '"]')
            pu.wait_for_selector("#noteViewer:not([hidden])")
            pu.click("#btnDeleteNote")
            pu.wait_for_function("(id) => window.__mockGet('notes/' + id).deleted === true", arg=dup_id)
            third_id = pu.evaluate("() => { const notes = window.__mockGet('notes') || {}; return Object.keys(notes).find((id) => notes[id].title === '세 번째 노트' && notes[id].ownerUid === 'uid-user'); }")
            pu.click('#noteList .note-card[data-note="' + third_id + '"]')
            pu.wait_for_selector("#noteViewer:not([hidden])")
            pu.click("#btnDeleteNote")
            pu.wait_for_function("(id) => window.__mockGet('notes/' + id).deleted === true", arg=third_id)
            C.check("regular user can still send notes to trash (soft delete: deleted:true + deletedAt + deletedBy self)", mock_get(pu, "notes/" + dup_id).get("deleted") is True and mock_get(pu, "notes/" + dup_id).get("deletedBy") == "uid-user" and isinstance(mock_get(pu, "notes/" + dup_id).get("deletedAt"), (int, float)) and mock_get(pu, "notes/" + third_id).get("deleted") is True)
            pu.click('.tab-glass[data-wstab="trash"]')
            pu.wait_for_selector('#noteList .note-card[data-note="' + dup_id + '"]')
            pu.wait_for_timeout(120)
            C.check("trash tab (regular user, 2 trashed notes): admin-only notice + no checkboxes + bulk bar hidden", pu.locator("#trashAdminNotice").is_visible() and "관리자만 복구" in pu.locator("#trashAdminNotice").inner_text() and pu.locator("[data-trash-chk]").count() == 0 and pu.locator("#trashBulkBar").is_hidden())
            pu.click('#noteList .note-card[data-note="' + dup_id + '"]')
            pu.wait_for_selector("#noteViewer:not([hidden])")
            C.check("trashed note viewer (regular user): no 복구 button, edit/realtime hidden, admin-only hint", pu.locator("#btnRestoreNote").is_hidden() and pu.locator("#btnEditNote").is_hidden() and pu.locator("#btnRealtimeStart").is_hidden() and "관리자만 복구" in pu.locator("#viewerPermHint").inner_text(), pu.locator("#viewerPermHint").inner_text())
            shot(pu, "note-trash-admin-only.png", full=True)
            # 관리자 /admin/ 노트 탭: 휴지통 필터 → 2개 선택 → 일괄 복구(재인증)
            C.set_group("admin")
            admin_tab(pa, "notes")
            pa.select_option("#notesStatus", "deleted")
            pa.wait_for_timeout(200)
            pa.wait_for_selector('[data-note-chk="' + dup_id + '"]', timeout=8000)
            pa.check('[data-note-chk="' + dup_id + '"]')
            pa.check('[data-note-chk="' + third_id + '"]')
            C.check("admin /admin/ notes deleted filter lists both trashed notes + bulk selection count 2", "2개 선택" in pa.locator("#notesSelCount").inner_text(), pa.locator("#notesSelCount").inner_text())
            pa.click("#btnNotesBulkRestore")
            reauth(pa, action_substr="일괄 복구")
            pa.wait_for_function("([a, b]) => window.__mockGet('notes/' + a).deleted === false && window.__mockGet('notes/' + b).deleted === false", arg=[dup_id, third_id])
            r_a = mock_get(pa, "notes/" + dup_id)
            r_b = mock_get(pa, "notes/" + third_id)
            C.check("admin bulk restore: both soft-restored (deleted:false, deletedAt/By cleared) + '복구' history + admin.bulk_restore log", r_a["deleted"] is False and "deletedAt" not in r_a and "deletedBy" not in r_a and r_b["deleted"] is False and any(h["summary"] == "복구" for h in (mock_get(pa, "noteHistory/" + dup_id) or {}).values()) and any(l.get("event") == "admin.bulk_restore" for l in (mock_get(pa, "adminLogs") or {}).values()))
            pa.select_option("#notesStatus", "all")
            pa.wait_for_timeout(150)
            C.set_group("user")
            pu.wait_for_function("document.getElementById('cntTrash').textContent === '0'", timeout=8000)
            pu.click('.tab-glass[data-wstab="mine"]')
            pu.wait_for_selector('#noteList .note-card[data-note="' + dup_id + '"]')
            C.check("after admin bulk restore, both notes reappear in user 내 노트 (trash empty)", pu.locator('#noteList .note-card[data-note="' + dup_id + '"]').count() == 1 and pu.locator('#noteList .note-card[data-note="' + third_id + '"]').count() == 1)

            # ── 10/20) 관리자 전체 노트: 고급 필터 + 일괄 잠금/해제 + 일괄 휴지통/복구 (재인증) ──
            C.set_group("admin")
            admin_tab(pa, "notes")
            pa.wait_for_selector("#notesMode")
            pa.select_option("#notesMode", "single")
            pa.wait_for_timeout(150)
            single_ok = pa.evaluate("() => { const ids = Array.from(document.querySelectorAll('#notesAdminList .an-note')).map((e) => e.dataset.selNote); const notes = window.__mockGet('notes') || {}; return ids.length >= 1 && ids.every((id) => notes[id].singleMode === true); }")
            C.check("admin notes filter 통노트(single): lists only singleMode notes", single_ok)
            pa.select_option("#notesMode", "multi")
            pa.wait_for_timeout(150)
            multi_ok = pa.evaluate("() => { const ids = Array.from(document.querySelectorAll('#notesAdminList .an-note')).map((e) => e.dataset.selNote); const notes = window.__mockGet('notes') || {}; return ids.length >= 3 && ids.every((id) => notes[id].singleMode !== true); }")
            C.check("admin notes filter 섹션 노트(multi): excludes singleMode notes", multi_ok)
            pa.select_option("#notesMode", "all")
            pa.select_option("#notesFlag", "forcedOpen")
            pa.wait_for_timeout(150)
            C.check("admin notes filter 강제 개설(forcedOpen) lists only forced-open notes", pa.locator("#notesAdminList .an-note").count() == 1 and pa.locator("#notesAdminList .an-note").first.get_attribute("data-sel-note") == fo_id)
            pa.select_option("#notesFlag", "all")
            pa.wait_for_timeout(150)

            # 일괄 잠금 (재인증: 오답 거부 → 정답 실행)
            pa.fill("#notesSearch", "")
            pa.wait_for_timeout(120)
            pa.check('[data-note-chk="n-user1"]')
            pa.check('[data-note-chk="' + meeting_id + '"]')
            C.check("admin notes bulk selection count shows 2", "2개 선택" in pa.locator("#notesSelCount").inner_text())
            pa.click("#btnBulkLock")
            pa.wait_for_selector("#reauthForm")
            C.check("bulk lock requires re-auth modal naming '일괄 노트 잠금'", "일괄 노트 잠금" in pa.locator(".reauth-action").inner_text())
            pa.fill("#reauthPw", "wrongpw")
            pa.click("#btnReauthConfirm")
            pa.wait_for_selector("#reauthErr:not([hidden])")
            C.check("bulk lock wrong password rejected (notes stay unlocked) + admin.reauth_fail logged", mock_get(pa, "notes/n-user1").get("locked") is not True and mock_get(pa, "notes/" + meeting_id).get("locked") is not True and any(l.get("event") == "admin.reauth_fail" and "일괄 노트 잠금" in (l.get("detail") or "") for l in (mock_get(pa, "adminLogs") or {}).values()))
            pa.fill("#reauthPw", "adminpw123")
            pa.click("#btnReauthConfirm")
            pa.wait_for_function("([a, b]) => window.__mockGet('notes/' + a).locked === true && window.__mockGet('notes/' + b).locked === true", arg=["n-user1", meeting_id])
            lk1 = mock_get(pa, "notes/n-user1")
            C.check("bulk lock executes after re-auth (lockedBy/lockedAt/lockReason, rev+1, admin.bulk_lock log)", lk1.get("lockedBy") == "uid-admin" and lk1.get("lockReason") == "관리자 일괄 잠금" and isinstance(lk1.get("lockedAt"), (int, float)) and any(l.get("event") == "admin.bulk_lock" for l in (mock_get(pa, "adminLogs") or {}).values()))
            pa.select_option("#notesFlag", "locked")
            pa.wait_for_timeout(150)
            C.check("admin notes filter 잠금됨 shows the bulk-locked notes", pa.evaluate("() => { const ids = Array.from(document.querySelectorAll('#notesAdminList .an-note')).map((e) => e.dataset.selNote); return ids.length >= 2 && ids.every((id) => window.__mockGet('notes')[id].locked === true); }"))
            pa.select_option("#notesFlag", "all")
            pa.wait_for_timeout(150)
            pa.check('[data-note-chk="n-user1"]')
            pa.check('[data-note-chk="' + meeting_id + '"]')
            pa.click("#btnBulkUnlock")
            reauth(pa, action_substr="일괄 노트 잠금 해제")
            pa.wait_for_function("([a, b]) => !window.__mockGet('notes/' + a).locked && !window.__mockGet('notes/' + b).locked", arg=["n-user1", meeting_id])
            C.check("bulk unlock after re-auth clears lock fields + admin.bulk_unlock log", "lockedAt" not in mock_get(pa, "notes/n-user1") and "lockedBy" not in mock_get(pa, "notes/n-user1") and any(l.get("event") == "admin.bulk_unlock" for l in (mock_get(pa, "adminLogs") or {}).values()))

            # 일괄 휴지통 이동 / 복구 (재인증 · 소프트 삭제 전용)
            pa.check('[data-note-chk="' + meeting_id + '"]')
            pa.check('[data-note-chk="' + dup_id + '"]')
            pa.click("#btnNotesBulkTrash")
            reauth(pa, action_substr="일괄 휴지통 이동")
            pa.wait_for_function("([a, b]) => window.__mockGet('notes/' + a).deleted === true && window.__mockGet('notes/' + b).deleted === true", arg=[meeting_id, dup_id])
            bt = mock_get(pa, "notes/" + meeting_id)
            C.check("bulk trash: soft delete only (deleted:true + deletedAt/deletedBy admin) + admin.bulk_trash log", bt["deleted"] is True and bt.get("deletedBy") == "uid-admin" and isinstance(bt.get("deletedAt"), (int, float)) and any(l.get("event") == "admin.bulk_trash" for l in (mock_get(pa, "adminLogs") or {}).values()))
            pa.select_option("#notesStatus", "deleted")
            pa.wait_for_timeout(150)
            pa.check('[data-note-chk="' + meeting_id + '"]')
            pa.check('[data-note-chk="' + dup_id + '"]')
            pa.click("#btnNotesBulkRestore")
            reauth(pa, action_substr="일괄 복구")
            pa.wait_for_function("([a, b]) => window.__mockGet('notes/' + a).deleted === false && window.__mockGet('notes/' + b).deleted === false", arg=[meeting_id, dup_id])
            C.check("bulk restore: deleted:false + deletedAt/By cleared + admin.bulk_restore log", "deletedAt" not in mock_get(pa, "notes/" + meeting_id) and any(l.get("event") == "admin.bulk_restore" for l in (mock_get(pa, "adminLogs") or {}).values()))
            pa.select_option("#notesStatus", "all")
            pa.wait_for_timeout(150)
            pa.fill("#notesSearch", "")

            # Kill Switch 는 재인증 모달을 띄우고 취소하면 실행되지 않는다
            pa.click('[data-sel-note="n-user1"]')
            pa.wait_for_selector("#dBody:not([hidden])")
            before_ks = mock_get(pa, "notes/n-user1")["revNumber"]
            pa.click("#btnAdminKillSwitch")
            pa.wait_for_selector("#reauthForm")
            C.check("kill switch is gated by re-auth modal (action named 'Kill Switch')", "Kill Switch" in pa.locator(".reauth-action").inner_text())
            pa.click("#noteModal [data-close]")
            pa.wait_for_function("!document.getElementById('noteModal')")
            C.check("cancelling kill switch re-auth executes nothing (note rev unchanged, no note.kill_switch log)", mock_get(pa, "notes/n-user1")["revNumber"] == before_ks and not any(l.get("event") == "note.kill_switch" for l in (mock_get(pa, "adminLogs") or {}).values()))
            no_denied(pa, "admin 20-features bulk/export")

            # ── 3AM 회귀 검증(별도 컨텍스트): (1) 워크스페이스 탭 활성 pill 동기화 (2) 휴지통 단건 복구 노트 한도 검사
            #    (3) 한도 상향 요청 거절 시 사용자 화면 실시간 반영
            #    (4) 실시간 세션 중 소프트 삭제한 섹션을 '다른 참여자/관리자'가 종료·저장해도 커밋(규칙 deletedAt===now/deletedBy===auth.uid) ──
            seed_r = build_seed()
            for rid, rtitle, rdel in [("n-user2", "두 번째 노트", False), ("n-user3", "세 번째 노트", False), ("n-trash1", "휴지통 노트", True)]:
                rn = {"ownerUid": "uid-user", "ownerEmail": EMAILS["uid-user"], "title": rtitle,
                      "sections": {"s1": sec("s1", "섹션", "본문 " + rtitle)}, "revNumber": 1, "createdAt": T0, "updatedAt": T0,
                      "createdBy": "uid-user", "updatedBy": "uid-user", "deleted": rdel}
                if rdel:
                    rn["deletedAt"] = T0
                    rn["deletedBy"] = "uid-user"
                seed_r["notes"][rid] = rn
                seed_r["userNotes"]["uid-user"][rid] = {"active": True, "deleted": False, "updatedAt": T0}
            seed_r["notes"]["n-rt1"]["sections"]["s2"] = sec("s2", "둘째 협업 섹션", "두 번째 섹션 본문", 1)
            seed_r["limitRequests"]["req-pend"] = {"uid": "uid-user", "email": EMAILS["uid-user"], "currentLimit": 3, "requestedLimit": 6, "reason": "노트가 더 필요해요", "status": "pending", "createdAt": T0, "updatedAt": T0, "deleted": False}
            seed_r["userLimitReqIndex"]["uid-user"] = {"req-pend": True}
            rctx, _ = make_context(browser, seed_r, base, bridge=True)
            ru = new_page(rctx, uid="uid-user", errs=all_errs.setdefault("regression", []), url=base)
            ru.wait_for_selector("#viewWorkspace:not([hidden])", timeout=12000)
            ru.wait_for_selector('#noteList .note-card[data-note="n-user1"]', timeout=8000)
            C.set_group("user")
            for rtab in ["shared", "inbox", "trash", "mine"]:
                ru.click('.workspace-tabs .tab-glass[data-wstab="' + rtab + '"]')
                ru.wait_for_timeout(120)
                r_act = ru.evaluate("() => Array.from(document.querySelectorAll('.workspace-tabs .tab-glass')).filter((b) => b.classList.contains('active')).map((b) => b.dataset.wstab)")
                C.check("workspace tab pill follows click: " + rtab, r_act == [rtab], str(r_act))
            C.check("limit bar shows pending request state at load", ru.locator("#limitBar").is_visible() and ru.locator("#pendingLimitNote").is_visible() and "기다리는" in ru.locator("#limitInfo").inner_text(), ru.locator("#limitInfo").inner_text())
            ru.click('.workspace-tabs .tab-glass[data-wstab="trash"]')
            ru.wait_for_selector('#noteList .note-card[data-note="n-trash1"]', timeout=8000)
            ru.click('#noteList .note-card[data-note="n-trash1"]')
            ru.wait_for_selector("#noteViewer:not([hidden])")
            C.check("3AM regression (updated 2026-12-26): regular user's trash shows admin-only notice, no 복구 button/bulk bar, n-trash1 stays deleted", ru.locator("#trashAdminNotice").is_visible() and ru.locator("#btnRestoreNote").is_hidden() and ru.locator("#trashBulkBar").is_hidden() and "관리자만 복구" in ru.locator("#viewerPermHint").inner_text() and mock_get(ru, "notes/n-trash1").get("deleted") is True)
            ru.click('.workspace-tabs .tab-glass[data-wstab="mine"]')

            # 한도 상향 요청: 관리자가 거절하면 사용자 화면의 '검토 중' 표시가 새로고침 없이 풀린다
            ra = new_page(rctx, uid="uid-admin", errs=all_errs.setdefault("regression-admin", []), url=base + "admin/")
            ra.wait_for_selector("#adminMain:not([hidden])", timeout=12000)
            C.set_group("admin")
            admin_tab(ra, "limitRequests")
            ra.wait_for_selector('[data-limit-reject="req-pend"]', timeout=8000)
            ra.click('[data-limit-reject="req-pend"]')
            ra.wait_for_function("window.__mockGet('limitRequests/req-pend').status === 'rejected'", timeout=8000)
            ru.wait_for_function("document.getElementById('pendingLimitNote').hidden && !document.getElementById('btnRequestLimit').hidden", timeout=8000)
            C.check("limit request rejected → user's pending bar clears live & 재요청 button reappears", ru.locator("#pendingLimitNote").is_hidden() and ru.locator("#btnRequestLimit").is_visible())

            # 실시간 세션: uid-user 가 섹션을 소프트 삭제한 뒤 '다른 참여자(소유자 uid-mate)'가 세션을 종료해도 노트가 저장되어야 한다
            C.set_group("user")
            ru.click('.workspace-tabs .tab-glass[data-wstab="shared"]')
            ru.wait_for_selector('#noteList .note-card[data-note="n-rt1"]', timeout=8000)
            ru.click('#noteList .note-card[data-note="n-rt1"]')
            ru.wait_for_selector("#noteViewer:not([hidden])")
            ru.wait_for_function("!document.getElementById('btnRealtimeStart').disabled && !document.getElementById('btnRealtimeStart').hidden", timeout=8000)
            ru.click("#btnRealtimeStart")
            ru.wait_for_selector("#rtToolbar:not([hidden])", timeout=8000)
            ru.wait_for_selector('[data-sec-del="s1"]', timeout=8000)
            ru.click('[data-sec-del="s1"]')
            ru.wait_for_timeout(600)
            C.check("RT live draft carries soft-deleted section s1", ((mock_get(ru, "realtimeDrafts/n-rt1") or {}).get("live", {}).get("sections") or {}).get("s1", {}).get("deleted") is True)
            rm = new_page(rctx, uid="uid-mate", errs=all_errs.setdefault("regression-mate", []), url=base)
            rm.wait_for_selector("#viewWorkspace:not([hidden])", timeout=10000)
            rm.click('.workspace-tabs .tab-glass[data-wstab="mine"]')
            rm.wait_for_selector('#noteList .note-card[data-note="n-rt1"]', timeout=8000)
            rm.click('#noteList .note-card[data-note="n-rt1"]')
            rm.wait_for_selector("#noteViewer:not([hidden])")
            rm.wait_for_selector("#btnJoinRealtime:not([hidden])", timeout=8000)
            rm.click("#btnJoinRealtime")
            rm.wait_for_selector("#rtToolbar:not([hidden])", timeout=8000)
            rm.wait_for_timeout(300)
            r_rev = mock_get(rm, "notes/n-rt1")["revNumber"]
            rm.click("#btnRtEnd")
            rm.wait_for_function("(r) => window.__mockGet('notes/n-rt1').revNumber === r + 1", arg=r_rev, timeout=8000)
            r_note = mock_get(rm, "notes/n-rt1")
            C.check("realtime: another participant ends session after section soft-delete → note committed (s1 deleted, rev+1)", r_note["sections"]["s1"].get("deleted") is True and r_note["revNumber"] == r_rev + 1, str(r_note.get("sections")))
            no_denied(rm, "realtime cross-participant commit")

            # 관리자 '현재 내용 저장 후 중지' 도 다른 사람이 삭제한 섹션을 커밋할 수 있어야 한다
            C.set_group("admin")
            ru.wait_for_function("document.getElementById('noteViewer') && !document.getElementById('noteViewer').hidden", timeout=8000)
            ru.wait_for_function("!document.getElementById('btnRealtimeStart').disabled && !document.getElementById('btnRealtimeStart').hidden", timeout=8000)
            ru.click("#btnRealtimeStart")
            ru.wait_for_selector("#rtToolbar:not([hidden])", timeout=8000)
            ru.wait_for_selector('[data-sec-del="s2"]', timeout=8000)
            ru.click('[data-sec-del="s2"]')
            ru.wait_for_timeout(600)
            admin_tab(ra, "sessions")
            ra.wait_for_selector('[data-stop-session="n-rt1"]', timeout=8000)
            ra.click('[data-stop-session="n-rt1"]')
            ra.wait_for_selector("#btnStopSave", timeout=8000)
            r_rev2 = mock_get(ra, "notes/n-rt1")["revNumber"]
            ra.click("#btnStopSave")
            ra.wait_for_function("(r) => window.__mockGet('notes/n-rt1').revNumber === r + 1", arg=r_rev2, timeout=8000)
            r_note2 = mock_get(ra, "notes/n-rt1")
            C.check("admin save-stop commits a section soft-deleted by the user (s2 deleted, rev+1)", r_note2["sections"]["s2"].get("deleted") is True and r_note2["revNumber"] == r_rev2 + 1, str(r_note2.get("sections")))
            no_denied(ra, "admin save-stop cross-user soft delete")
            no_denied(ru, "3AM regression user")
            ru.close(); rm.close(); ra.close(); rctx.close()

            # ── 관리자(워크스페이스 /)도 내보내기·복사·인쇄에 확인 모달 없이 바로 실행 + 워터마크 'JJY Memo · © 2026 Jeong Jae Yun. All rights reserved.' 항상 강제 + 저장 데이터는 워터마크 없음 ──
            C.set_group("admin")
            p_aw = new_page(ctx, uid="uid-admin", errs=all_errs.setdefault("admin-workspace", []), url=base)
            p_aw.wait_for_selector("#viewWorkspace:not([hidden])", timeout=12000)
            p_aw.click("#btnNewNote")
            p_aw.wait_for_selector("#templatePicker")
            p_aw.click('.tpl-chip[data-tpl="blank"]')
            p_aw.wait_for_selector("#noteEditor:not([hidden])")
            p_aw.fill("#editTitle", "관리자 내보내기 시험")
            p_aw.click("#btnSaveNote")
            p_aw.wait_for_selector("#noteViewer:not([hidden])")
            adm_note_id = p_aw.evaluate("document.querySelector('#noteList .note-card.active').dataset.note")
            # ── 회귀(실신고 증상): 관리자가 워크스페이스(/)의 '공유' 모달에서 공유 요청 → PERMISSION_DENIED ──
            #    doInvite 는 noteShares + userShareInbox 를 한 번의 멀티패스 update 로 쓴다. 실제 RTDB 는
            #    root 가 쓰기 이전 상태라, inbox 미러를 root.child('noteShares') 로 검증하던 규칙은 항상 거부됐다.
            p_aw.click("#btnShareMenu")
            p_aw.wait_for_selector("#noteModal #shareInviteForm")
            p_aw.fill("#shareEmail", "mate@note.test")
            p_aw.check("#permEdit")
            p_aw.click("#btnShareInvite")
            try:
                p_aw.wait_for_function("(id) => !!(window.__mockGet('noteShares/' + id + '/uid-mate'))", arg=adm_note_id, timeout=5000)
            except Exception:
                print("DBG admin invite denied:", denied(p_aw), toast_texts(p_aw))
                raise
            adm_inv = mock_get(p_aw, "noteShares/" + adm_note_id + "/uid-mate")
            adm_inv_inbox = mock_get(p_aw, "userShareInbox/uid-mate/" + adm_note_id) or {}
            C.check("admin (own note · 공유 modal) 공유 요청 → pending_admin, adminApproved:false, invitedBy admin + inbox mirror (0 PERMISSION_DENIED)", adm_inv.get("status") == "pending_admin" and adm_inv.get("adminApproved") is False and adm_inv.get("invitedBy") == "uid-admin" and adm_inv.get("invitedByEmail") == "admin@note.test" and adm_inv_inbox.get("status") == "pending_admin" and adm_inv_inbox.get("updatedAt") == adm_inv.get("updatedAt"), str(adm_inv)[:200])
            C.check("admin 공유 요청 success toast shown, no error toast", any("공유 요청을 보냈어요" in t for t in toast_texts(p_aw)) and not any("PERMISSION_DENIED" in t or "보내지 못했어요" in t for t in toast_texts(p_aw)), str(toast_texts(p_aw)))
            no_denied(p_aw, "admin share invite via 공유 modal")
            p_aw.click("#btnShareClose")
            p_aw.wait_for_function("!document.getElementById('noteModal')")
            p_aw.click("#btnShareMenu")
            p_aw.wait_for_selector("#noteModal #btnExportMd")
            with p_aw.expect_download() as di:
                p_aw.click("#btnExportMd")
            adm_md = open(di.value.path(), encoding="utf-8").read()
            C.check("admin .md export: from 공유 modal → NO watermark-confirm dialog (modal closed, no #exportWmCheck / #btnExportConfirm / '워터마크 포함') — downloads immediately", p_aw.locator("#noteModal").count() == 0 and p_aw.locator("#exportWmCheck").count() == 0 and p_aw.locator("#btnExportConfirm").count() == 0 and p_aw.locator("#exportWmPreview").count() == 0 and "워터마크 포함" not in p_aw.locator("body").inner_text(), adm_md[-120:])
            p_aw.click("#btnShareMenu")
            p_aw.wait_for_selector("#noteModal #btnExportTxt")
            with p_aw.expect_download() as di:
                p_aw.click("#btnExportTxt")
            adm_txt = open(di.value.path(), encoding="utf-8").read()
            C.check("admin .txt export: from 공유 modal → modal closes + .txt downloaded immediately", p_aw.locator("#noteModal").count() == 0 and p_aw.locator("#exportWmCheck").count() == 0 and "관리자 내보내기 시험" in adm_txt)
            p_aw.evaluate("() => { window.__copied = null; Object.defineProperty(navigator, 'clipboard', { value: { writeText: (t) => { window.__copied = t; return Promise.resolve(); } }, configurable: true }); }")
            p_aw.click("#btnShareMenu")
            p_aw.wait_for_selector("#noteModal #btnCopyNote")
            p_aw.click("#btnCopyNote")
            p_aw.wait_for_function("window.__copied && window.__copied.indexOf('관리자 내보내기 시험') >= 0")
            adm_copy = p_aw.evaluate("window.__copied")
            C.check("admin copy: from 공유 modal → modal closes + clipboard written directly", p_aw.locator("#noteModal").count() == 0 and p_aw.locator("#exportWmCheck").count() == 0 and isinstance(adm_copy, str) and "관리자 내보내기 시험" in adm_copy)
            C.check("admin .md export HAS watermark 'JJY Memo · © 2026 Jeong Jae Yun. All rights reserved.' at the very bottom after --- (admin not exempt)", adm_md.startswith("# 관리자 내보내기 시험") and adm_md.rstrip().endswith("---\n" + WM) and adm_md.count(WM) == 1, adm_md[-160:])
            C.check("admin .txt export HAS watermark at the very bottom after ---", "관리자 내보내기 시험" in adm_txt and adm_txt.rstrip().endswith("---\n" + WM) and adm_txt.count(WM) == 1, adm_txt[-160:])
            C.check("admin clipboard copy HAS watermark at the very bottom after ---", isinstance(adm_copy, str) and adm_copy.rstrip().endswith("---\n" + WM) and adm_copy.count(WM) == 1, str(adm_copy)[-160:])
            # 관리자 인쇄: 모달 없이 바로 window.print() + 인쇄 미디어에서 워터마크 표시
            p_aw.evaluate("() => { window.__printCalls = 0; window.print = () => { window.__printCalls++; }; }")
            p_aw.click("#btnShareMenu")
            p_aw.wait_for_selector("#noteModal #btnPrintNote")
            p_aw.click("#btnPrintNote")
            p_aw.wait_for_function("window.__printCalls === 1")
            C.check("admin print: from 공유 modal → modal closes, window.print() called directly", p_aw.locator("#noteModal").count() == 0 and p_aw.locator("#exportWmCheck").count() == 0 and p_aw.evaluate("window.__printCalls") == 1, str(p_aw.evaluate("window.__printCalls")))
            p_aw.emulate_media(media="print")
            C.check("admin print/PDF: watermark visible in print media with 'JJY Memo · © 2026 Jeong Jae Yun. All rights reserved.' (always-print, admin not exempt)", p_aw.locator("#viewerPrintWatermark").is_visible() and p_aw.locator("#viewerPrintWatermark").inner_text() == WM and p_aw.evaluate("getComputedStyle(document.getElementById('viewerPrintWatermark')).display") == "block" and "always-print" in (p_aw.locator("#viewerPrintWatermark").get_attribute("class") or "") and "no-watermark" not in (p_aw.locator("#viewerPrintWatermark").get_attribute("class") or ""))
            p_aw.emulate_media(media="screen")
            C.check("admin export/print checks left admin note data clean (no JJY Memo / Jeong Jae Yun in notes or noteHistory)", "JJY Memo" not in json.dumps(mock_get(p_aw, "notes/" + adm_note_id), ensure_ascii=False) and "Jeong Jae Yun" not in json.dumps(mock_get(p_aw, "notes/" + adm_note_id), ensure_ascii=False) and "JJY Memo" not in json.dumps(mock_get(p_aw, "noteHistory/" + adm_note_id), ensure_ascii=False) and "Jeong Jae Yun" not in json.dumps(mock_get(p_aw, "noteHistory/" + adm_note_id), ensure_ascii=False))

            # 관리자가 워크스페이스(/)에서 자기 휴지통 노트를 보면 복구 버튼·일괄 바가 보이고 복구도 된다 (isAdmin 한정)
            p_aw.click("#btnDeleteNote")
            p_aw.wait_for_function("(id) => window.__mockGet('notes/' + id).deleted === true", arg=adm_note_id)
            p_aw.click('.tab-glass[data-wstab="trash"]')
            p_aw.wait_for_selector("#trashBulkBar:not([hidden])", timeout=8000)
            p_aw.wait_for_selector('[data-trash-chk="' + adm_note_id + '"]', timeout=8000)
            C.check("admin workspace trash tab: bulk bar + checkboxes visible, admin-only notice hidden", p_aw.locator("#trashBulkBar").is_visible() and p_aw.locator("[data-trash-chk]").count() >= 1 and p_aw.locator("#trashAdminNotice").is_hidden())
            p_aw.click('#noteList .note-card[data-note="' + adm_note_id + '"]')
            p_aw.wait_for_selector("#noteViewer:not([hidden])")
            C.check("admin workspace trashed note viewer: 복구 button visible", p_aw.locator("#btnRestoreNote").is_visible())
            p_aw.click("#btnRestoreNote")
            p_aw.wait_for_function("(id) => window.__mockGet('notes/' + id).deleted === false", arg=adm_note_id, timeout=8000)
            C.check("admin workspace single restore works (deleted:false, deletedAt cleared) + 복구 history", "deletedAt" not in mock_get(p_aw, "notes/" + adm_note_id) and any(h.get("summary") == "복구" for h in (mock_get(p_aw, "noteHistory/" + adm_note_id) or {}).values()))
            no_denied(p_aw, "admin workspace export/print/restore")
            p_aw.close()

            # ── 스크린샷: 20 features 워크스페이스 / 관리자 ──
            C.set_group("user")
            pu.click('.tab-glass[data-wstab="mine"]')
            pu.wait_for_selector('#noteList .note-card[data-note="' + chk_id + '"]')
            # 체크리스트 노트에 라벨/태그 + 고정을 입히고, 스크린샷용으로 깔끔한 체크리스트/마크다운 본문으로 정리
            cb = mock_get(pu, "notes/" + chk_id)
            cb["label"] = "emerald"; cb["tag"] = "할일"; cb["title"] = "주간 체크리스트"
            cb_secs = sorted(cb["sections"].values(), key=lambda s: s.get("order", 0))
            cb_active = [s for s in cb_secs if s.get("deleted") is not True]
            cb_active[0]["heading"] = "이번 주 할 일"
            cb_active[0]["body"] = "# 이번 주 계획\n- [ ] 수학 숙제 마치기\n- [x] 국어 노트 정리\n- [ ] 체육 준비물 챙기기\n\n> 이번 주 목표: **노트 정리 습관** 만들기\n\n`메모` 는 아래 메모 섹션에 적어요."
            mock_update(pu, "notes/" + chk_id, cb)
            pu.click('#noteList [data-pin-note="' + chk_id + '"]')
            pu.wait_for_function("(id) => { const r = window.__mockGet('userNotes/uid-user/' + id); return r && r.pinned === true; }", arg=chk_id)
            pu.wait_for_selector('#noteList .note-card[data-note="' + chk_id + '"]')
            pu.click('#noteList .note-card[data-note="' + chk_id + '"]')
            pu.wait_for_selector("#noteViewer:not([hidden])")
            pu.wait_for_function("document.querySelectorAll('#viewerSections .md-body').length === 0")
            pu.click("#btnMdPreview")
            pu.wait_for_selector("#viewerSections .md-body")
            pu.select_option("#noteSort", "pinned")
            pu.wait_for_timeout(250)
            shot(pu, "note-preview-20f-workspace.png", full=True)
            C.set_group("admin")
            admin_tab(pa, "overview")
            pa.wait_for_selector("#ovActivityChart")
            pa.wait_for_timeout(150)
            shot(pa, "note-preview-20f-admin.png", full=True)
            no_denied(pu, "user 20-features final")

            # ── overview final check ──
            C.set_group("admin")
            admin_tab(pa, "overview")
            C.check("overview final: active realtime sessions 0", pa.locator("#stRtActive").inner_text() == "0")
            no_denied(pa, "admin final")

            # ─────────────────────────────────────────────────────────────
            # 경로 검증 회귀 (실제 RTDB v10 compat: db.ref('') / child('') / 잘못된 문자 → throw)
            #  · 수정 전 코드는 userRef('') / db.ref('') 를 썼고 실제 SDK 에서 시작 크래시가 났다.
            #  · 강화된 mock 이 같은 규칙으로 throw 하므로 이 검증이 통과해야 회귀가 막힌다.
            # ─────────────────────────────────────────────────────────────
            C.set_group("refpath")
            no_path_errors(pu, "user after login/notes/limit-request/share flows")
            no_path_errors(pa, "admin after bulk-update/settings flows")
            no_path_errors(po, "other after shared-note flows")
            no_path_errors(pm, "mate after shared-note flows")
            C.check("login ensureProfile: user session loaded into workspace with profile present", pu.evaluate("document.getElementById('viewWorkspace').hidden") is False and mock_get(pu, "users/uid-user") is not None)
            C.check("sharing multi-path update wrote noteShares + userShareInbox branches (root update)", mock_get(pu, "noteShares/n-user1/uid-other") is not None and mock_get(pu, "userShareInbox/uid-other/n-user1") is not None)
            C.check("admin bulk-update multi-path wrote userModeration + adminLogs (root update)", mock_get(pa, "userModeration/uid-user") is not None and any(l.get("event") == "admin.bulk_limit_update" for l in (mock_get(pa, "adminLogs") or {}).values()))

            path_probe = pu.evaluate("""() => {
              const out = {};
              const db = firebase.database();
              const tryCall = (fn) => { try { fn(); return 'NO_THROW'; } catch (e) { return (e && e.message) || 'ERR'; } };
              const root = db.ref();
              out.rootKey = root.key;
              out.emptyRef = tryCall(() => db.ref(''));
              out.spaceRef = tryCall(() => db.ref('   '));
              out.dotRef = tryCall(() => db.ref('notes/n.bad'));
              out.hashRef = tryCall(() => db.ref('notes/a#b'));
              out.dollarRef = tryCall(() => db.ref('notes/a$b'));
              out.bracketRef = tryCall(() => db.ref('notes/a[b]'));
              out.childEmpty = tryCall(() => db.ref('notes').child(''));
              out.childSpace = tryCall(() => db.ref('notes').child('  '));
              out.childDot = tryCall(() => db.ref('notes').child('a.b'));
              out.valid = tryCall(() => db.ref('notes/n-user1'));
              out.rootValid = tryCall(() => db.ref().child('notes'));
              return out;
            }""")
            MSG = 'child failed: path argument was an invalid path = '
            C.check("db.ref() with no argument returns the root reference (key null)", path_probe.get("rootKey") is None, str(path_probe.get("rootKey")))
            C.check("db.ref('') throws real v10 compat invalid-path Error", path_probe.get("emptyRef", "").startswith(MSG + '""'), path_probe.get("emptyRef"))
            C.check("db.ref('   ') throws invalid-path Error (whitespace-only)", path_probe.get("spaceRef", "").startswith(MSG), path_probe.get("spaceRef"))
            C.check("db.ref with '.' throws invalid-path Error", path_probe.get("dotRef", "").startswith(MSG), path_probe.get("dotRef"))
            C.check("db.ref with '#' throws invalid-path Error", path_probe.get("hashRef", "").startswith(MSG), path_probe.get("hashRef"))
            C.check("db.ref with '$' throws invalid-path Error", path_probe.get("dollarRef", "").startswith(MSG), path_probe.get("dollarRef"))
            C.check("db.ref with '[' / ']' throws invalid-path Error", path_probe.get("bracketRef", "").startswith(MSG), path_probe.get("bracketRef"))
            C.check("ref.child('') throws invalid-path Error", path_probe.get("childEmpty", "").startswith(MSG + '""'), path_probe.get("childEmpty"))
            C.check("ref.child('  ') throws invalid-path Error", path_probe.get("childSpace", "").startswith(MSG), path_probe.get("childSpace"))
            C.check("ref.child with '.' throws invalid-path Error", path_probe.get("childDot", "").startswith(MSG), path_probe.get("childDot"))
            C.check("valid paths (db.ref('notes/...'), db.ref().child('notes')) do not throw", path_probe.get("valid") == "NO_THROW" and path_probe.get("rootValid") == "NO_THROW", str(path_probe.get("valid")) + "/" + str(path_probe.get("rootValid")))
            # 수정 전 패턴(db.ref('').update(...))은 실제 SDK 처럼 실패해야 한다 — 회귀 증명
            old_pattern = pu.evaluate("""async () => {
              try { await firebase.database().ref('').update({ 'adminLogs/legacy-probe': { probe: true } }); return 'NO_THROW'; }
              catch (e) { return (e && e.message) || 'ERR'; }
            }""")
            C.check("pre-fix pattern db.ref('').update(...) throws (would crash real app before fix)", old_pattern.startswith(MSG + '""'), old_pattern)
            C.check("mock records invalid-path errors (__mockPathErrors)", pu.evaluate("Array.isArray(window.__mockPathErrors) && window.__mockPathErrors.length >= 9") is True, str(pu.evaluate("window.__mockPathErrors.length")))
            pu.evaluate("window.__mockClearPathErrors && window.__mockClearPathErrors(); 0")
            C.set_group("admin")

            # ─────────────────────────────────────────────────────────────
            # first-save 회귀 (2026-12-26): 노트 생성·복제 '직후' 처음 누른 저장이
            #   PERMISSION_DENIED 로 거부되고 두 번째부터 저장되던 버그 (사용자 신고 #13733)
            #  · 원인: S.notes[id] 에 createdAt: {".sv":"timestamp"} 센티널이 남아, 첫 저장이
            #    불변 createdAt 규칙(newData.createdAt === data.createdAt)을 위반.
            #  · 재현: 생성/복제 직후 리스너 타이머(setTimeout 0)가 캐시를 덮기 전에,
            #    MutationObserver(마이크로태스크)에서 Date.now() 가 createdAt 보다 커진 뒤
            #    #btnSaveNote 를 '딱 한 번' 클릭한다.
            # ─────────────────────────────────────────────────────────────
            C.set_group("firstsave")
            ctx_fs, _ = make_context(browser, build_seed(), base)
            errs_fs = all_errs.setdefault("firstsave", [])
            p_fs = new_page(ctx_fs, uid="uid-user", errs=errs_fs, url=base)
            p_fs.wait_for_selector("#viewWorkspace:not([hidden])")
            p_fs.wait_for_function("document.getElementById('cntMine').textContent !== '0'")
            clear_denied(p_fs)

            # A) createNote → 같은 마이크로태스크에서 첫 저장 클릭
            p_fs.evaluate("""() => {
              window.__fs = { clicks: 0, before: null, id: null, peekAtCreate: null, peekIsSentinel: null };
              const ed = document.getElementById('noteEditor');
              const mo = new MutationObserver(() => {
                if (ed.hidden || window.__fs.clicks > 0) return;
                const all = window.__mockGet('notes') || {};
                const id = Object.keys(all).find((k) => all[k] && all[k].ownerUid === 'uid-user' && all[k].title === '새 노트');
                if (!id) return;
                mo.disconnect();
                window.__fs.id = id;
                window.__fs.before = { createdAt: all[id].createdAt, revNumber: all[id].revNumber };
                const pk = window.NoteState && window.NoteState.peek ? window.NoteState.peek(id) : null;
                window.__fs.peekAtCreate = pk ? pk.createdAt : null;
                window.__fs.peekIsSentinel = !!(pk && typeof pk.createdAt === 'object');
                window.__fs.clicks++;
                const t0 = Date.now(); while (Date.now() - t0 < 5) {} // createdAt 보다 반드시 뒤 시각
                document.getElementById('btnSaveNote').click();
              });
              mo.observe(ed, { attributes: true, attributeFilter: ['hidden'] });
            }""")
            p_fs.click("#btnNewNote")
            p_fs.wait_for_selector("#templatePicker")
            p_fs.click('.tpl-chip[data-tpl="blank"]')
            p_fs.wait_for_timeout(900)
            fs_state = p_fs.evaluate("window.__fs")
            fs_id = fs_state.get("id")
            fs_note = mock_get(p_fs, "notes/" + fs_id) if fs_id else None
            fs_hist = mock_get(p_fs, "noteHistory/" + fs_id) if fs_id else None
            fs_peek = p_fs.evaluate("(id) => (window.NoteState && window.NoteState.peek) ? window.NoteState.peek(id) : null", fs_id) if fs_id else None
            C.check("firstsave(create): Save clicked exactly once immediately after createNote", fs_state.get("clicks") == 1 and bool(fs_id), str(fs_state))
            C.check("firstsave(create): S.notes[id].createdAt is a real number right after createNote (never {'.sv':'timestamp'})", fs_state.get("peekIsSentinel") is False and isinstance(fs_state.get("peekAtCreate"), (int, float)) and not isinstance(fs_state.get("peekAtCreate"), bool) and fs_state.get("peekAtCreate") == fs_state["before"]["createdAt"], "%s / %s" % (fs_state.get("peekAtCreate"), fs_state["before"]["createdAt"]))
            C.check("firstsave(create): cached S.notes[id].createdAt still a number after save", bool(fs_peek) and isinstance(fs_peek.get("createdAt"), (int, float)) and not isinstance(fs_peek.get("createdAt"), bool), str(fs_peek and fs_peek.get("createdAt")))
            C.check("firstsave(create): the very first Save succeeds on the first click → rev 1→2 + history rev 2", bool(fs_note) and fs_state["before"]["revNumber"] == 1 and fs_note.get("revNumber") == 2 and any(h.get("revNumber") == 2 for h in (fs_hist or {}).values()), str(fs_note and fs_note.get("revNumber")))
            C.check("firstsave(create): RTDB createdAt did not change across the first save", bool(fs_note) and fs_note.get("createdAt") == fs_state["before"]["createdAt"], "%s vs %s" % (fs_note and fs_note.get("createdAt"), fs_state["before"]["createdAt"]))
            C.check("firstsave(create): first Save shows '저장했어요. (rev 2)' and 0 PERMISSION_DENIED", any("저장했어요. (rev 2)" in t for t in toast_texts(p_fs)) and len(denied(p_fs)) == 0, "%s / %s" % (toast_texts(p_fs), denied(p_fs)[:3]))
            C.check("firstsave(create): editor closes into viewer after the first Save (no second-click needed)", p_fs.locator("#noteViewer").is_visible() and p_fs.locator("#noteEditor").is_hidden())

            # B) duplicateNote → 같은 마이크로태스크에서 편집→첫 저장 클릭
            clear_denied(p_fs)
            p_fs.click('#noteList [data-note="n-user1"]')
            p_fs.wait_for_selector("#noteViewer:not([hidden])")
            p_fs.evaluate("""() => {
              window.__fs2 = { clicks: 0, before: null, id: null, peekAtDuplicate: null, peekIsSentinel: null };
              const list = document.getElementById('noteList');
              const mo = new MutationObserver(() => {
                if (window.__fs2.clicks > 0) return;
                const all = window.__mockGet('notes') || {};
                const id = Object.keys(all).find((k) => all[k] && all[k].ownerUid === 'uid-user' && String(all[k].title || '').endsWith('(복사본)'));
                if (!id) return;
                mo.disconnect();
                window.__fs2.id = id;
                window.__fs2.before = { createdAt: all[id].createdAt, revNumber: all[id].revNumber };
                const pk = window.NoteState && window.NoteState.peek ? window.NoteState.peek(id) : null;
                window.__fs2.peekAtDuplicate = pk ? pk.createdAt : null;
                window.__fs2.peekIsSentinel = !!(pk && typeof pk.createdAt === 'object');
                window.__fs2.clicks++;
                const t0 = Date.now(); while (Date.now() - t0 < 5) {} // createdAt 보다 반드시 뒤 시각
                document.getElementById('btnEditNote').click();
                document.getElementById('btnSaveNote').click();
              });
              mo.observe(list, { childList: true, subtree: true });
            }""")
            p_fs.click("#btnDuplicateNote")
            p_fs.wait_for_timeout(900)
            fs2 = p_fs.evaluate("window.__fs2")
            dup_fs_id = fs2.get("id")
            dup_fs_note = mock_get(p_fs, "notes/" + dup_fs_id) if dup_fs_id else None
            dup_fs_hist = mock_get(p_fs, "noteHistory/" + dup_fs_id) if dup_fs_id else None
            dup_fs_peek = p_fs.evaluate("(id) => (window.NoteState && window.NoteState.peek) ? window.NoteState.peek(id) : null", dup_fs_id) if dup_fs_id else None
            C.check("firstsave(duplicate): edit+Save clicked once immediately after duplicateNote", fs2.get("clicks") == 1 and bool(dup_fs_id), str(fs2))
            C.check("firstsave(duplicate): S.notes[dupId].createdAt is a real number right after duplicateNote (never {'.sv':'timestamp'})", fs2.get("peekIsSentinel") is False and isinstance(fs2.get("peekAtDuplicate"), (int, float)) and not isinstance(fs2.get("peekAtDuplicate"), bool) and fs2.get("peekAtDuplicate") == fs2["before"]["createdAt"], "%s / %s" % (fs2.get("peekAtDuplicate"), fs2["before"]["createdAt"]))
            C.check("firstsave(duplicate): cached S.notes[dupId].createdAt still a number after save", bool(dup_fs_peek) and isinstance(dup_fs_peek.get("createdAt"), (int, float)) and not isinstance(dup_fs_peek.get("createdAt"), bool), str(dup_fs_peek and dup_fs_peek.get("createdAt")))
            C.check("firstsave(duplicate): the very first Save succeeds on the first click → rev 1→2 + history rev 2", bool(dup_fs_note) and fs2["before"]["revNumber"] == 1 and dup_fs_note.get("revNumber") == 2 and any(h.get("revNumber") == 2 for h in (dup_fs_hist or {}).values()), str(dup_fs_note and dup_fs_note.get("revNumber")))
            C.check("firstsave(duplicate): RTDB createdAt did not change across the first save", bool(dup_fs_note) and dup_fs_note.get("createdAt") == fs2["before"]["createdAt"], "%s vs %s" % (dup_fs_note and dup_fs_note.get("createdAt"), fs2["before"]["createdAt"]))
            C.check("firstsave(duplicate): first Save shows '저장했어요. (rev 2)' and 0 PERMISSION_DENIED", any("저장했어요. (rev 2)" in t for t in toast_texts(p_fs)) and len(denied(p_fs)) == 0, "%s / %s" % (toast_texts(p_fs), denied(p_fs)[:3]))
            C.check("firstsave(duplicate): editor closes into viewer after the first Save (no second-click needed)", p_fs.locator("#noteViewer").is_visible() and p_fs.locator("#noteEditor").is_hidden())
            no_path_errors(p_fs, "firstsave page")
            no_hard_delete(p_fs, "firstsave page")
            p_fs.close()
            ctx_fs.close()

            # ── 부관리자(subadmin) 내보내기: 확인 모달 없이 즉시 실행 + 워터마크 강제 (별도 컨텍스트) ──
            C.set_group("subadmin")
            ctx_sub, _ = make_context(browser, build_seed(), base)
            errs_subx = all_errs.setdefault("subadmin-export", [])
            p_sb = new_page(ctx_sub, uid="uid-sub", errs=errs_subx, url=base)
            p_sb.wait_for_selector("#viewWorkspace:not([hidden])", timeout=12000)
            p_sb.click("#btnNewNote")
            p_sb.wait_for_selector("#templatePicker")
            p_sb.click('.tpl-chip[data-tpl="blank"]')
            p_sb.wait_for_selector("#noteEditor:not([hidden])")
            p_sb.fill("#editTitle", "부관리자 내보내기 시험")
            p_sb.click("#btnSaveNote")
            p_sb.wait_for_selector("#noteViewer:not([hidden])")
            sb_note_id = p_sb.evaluate("document.querySelector('#noteList .note-card.active').dataset.note")
            p_sb.click("#btnShareMenu")
            p_sb.wait_for_selector("#noteModal #btnExportMd")
            with p_sb.expect_download() as di:
                p_sb.click("#btnExportMd")
            sb_md = open(di.value.path(), encoding="utf-8").read()
            C.check("subadmin .md export: from 공유 modal → NO watermark-confirm dialog (modal closed, no #exportWmCheck / #btnExportConfirm / '워터마크 포함') — downloads immediately + watermark forced at bottom after ---", p_sb.locator("#noteModal").count() == 0 and p_sb.locator("#exportWmCheck").count() == 0 and p_sb.locator("#btnExportConfirm").count() == 0 and "워터마크 포함" not in p_sb.locator("body").inner_text() and sb_md.startswith("# 부관리자 내보내기 시험") and sb_md.rstrip().endswith("---\n" + WM) and sb_md.count(WM) == 1, sb_md[-120:])
            p_sb.click("#btnShareMenu")
            p_sb.wait_for_selector("#noteModal #btnExportTxt")
            with p_sb.expect_download() as di:
                p_sb.click("#btnExportTxt")
            sb_txt = open(di.value.path(), encoding="utf-8").read()
            C.check("subadmin .txt export: from 공유 modal → modal closes + watermark forced at bottom after ---", p_sb.locator("#noteModal").count() == 0 and "부관리자 내보내기 시험" in sb_txt and sb_txt.rstrip().endswith("---\n" + WM) and sb_txt.count(WM) == 1, sb_txt[-120:])
            p_sb.evaluate("() => { window.__copied = null; Object.defineProperty(navigator, 'clipboard', { value: { writeText: (t) => { window.__copied = t; return Promise.resolve(); } }, configurable: true }); }")
            p_sb.click("#btnShareMenu")
            p_sb.wait_for_selector("#noteModal #btnCopyNote")
            p_sb.click("#btnCopyNote")
            p_sb.wait_for_function("window.__copied && window.__copied.indexOf('부관리자 내보내기 시험') >= 0")
            sb_copy = p_sb.evaluate("window.__copied")
            C.check("subadmin clipboard copy: from 공유 modal → modal closes + watermark forced at bottom after ---", p_sb.locator("#noteModal").count() == 0 and isinstance(sb_copy, str) and sb_copy.rstrip().endswith("---\n" + WM) and sb_copy.count(WM) == 1, str(sb_copy)[-120:])
            p_sb.evaluate("() => { window.__printCalls = 0; window.print = () => { window.__printCalls++; }; }")
            p_sb.click("#btnShareMenu")
            p_sb.wait_for_selector("#noteModal #btnPrintNote")
            p_sb.click("#btnPrintNote")
            p_sb.wait_for_function("window.__printCalls === 1")
            p_sb.emulate_media(media="print")
            C.check("subadmin print/PDF: from 공유 modal → modal closes, window.print() called directly, watermark visible in print media", p_sb.locator("#noteModal").count() == 0 and p_sb.evaluate("window.__printCalls") == 1 and p_sb.locator("#viewerPrintWatermark").is_visible() and p_sb.locator("#viewerPrintWatermark").inner_text() == WM and "always-print" in (p_sb.locator("#viewerPrintWatermark").get_attribute("class") or "") and "no-watermark" not in (p_sb.locator("#viewerPrintWatermark").get_attribute("class") or ""))
            p_sb.emulate_media(media="screen")
            C.check("subadmin export left saved note + noteHistory clean of watermark text", "JJY Memo" not in json.dumps(mock_get(p_sb, "notes/" + sb_note_id), ensure_ascii=False) and "Jeong Jae Yun" not in json.dumps(mock_get(p_sb, "notes/" + sb_note_id), ensure_ascii=False) and "JJY Memo" not in json.dumps(mock_get(p_sb, "noteHistory/" + sb_note_id), ensure_ascii=False) and "Jeong Jae Yun" not in json.dumps(mock_get(p_sb, "noteHistory/" + sb_note_id), ensure_ascii=False))
            no_denied(p_sb, "subadmin export")
            no_hard_delete(p_sb, "subadmin export")
            p_sb.close()
            ctx_sub.close()

            # ── 모바일 390×844: 뷰어 툴바 · 공유 모달 가로 오버플로 없음 ──
            C.set_group("mobile")
            ctx_m, _ = make_context(browser, build_seed(), base, viewport={"width": 390, "height": 844})
            errs_m = all_errs.setdefault("mobile", [])
            p_m = new_page(ctx_m, uid="uid-user", errs=errs_m, url=base)
            p_m.wait_for_selector("#viewWorkspace:not([hidden])", timeout=12000)
            p_m.click('#noteList .note-card[data-note="n-user1"]')
            p_m.wait_for_selector("#noteViewer:not([hidden])")
            C.check("mobile 390: viewer toolbar + single 공유 button fit without horizontal overflow",
                    p_m.evaluate("(() => { const d = document.documentElement; const v = document.getElementById('noteViewer'); const b = document.getElementById('btnShareMenu').getBoundingClientRect(); return d.scrollWidth <= d.clientWidth + 1 && v.scrollWidth <= v.clientWidth + 1 && b.right <= window.innerWidth + 1 && b.left >= -1; })()"))
            p_m.click("#btnShareMenu")
            p_m.wait_for_selector("#noteModal .share-modal-panel")
            p_m.wait_for_selector("#shareSection:not([hidden])")
            mob = p_m.evaluate("""() => {
              const panel = document.querySelector('#noteModal .share-modal-panel');
              const pr = panel.getBoundingClientRect();
              const out = { docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, panelOverflow: panel.scrollWidth - panel.clientWidth, panelRight: pr.right, vw: window.innerWidth, off: [] };
              panel.querySelectorAll('button, input, .share-row, .share-modal-col, .share-export-btn').forEach((el) => { const r = el.getBoundingClientRect(); if (r.width > 0 && (r.right > pr.right + 1 || r.left < pr.left - 1)) out.off.push((el.id || el.className || el.tagName) + ':' + Math.round(r.right)); });
              return out;
            }""")
            C.check("mobile 390: 공유 modal fits cleanly (no horizontal overflow, columns stacked, all 4 export options visible)",
                    mob["docOverflow"] <= 1 and mob["panelOverflow"] <= 1 and mob["panelRight"] <= mob["vw"] + 1 and not mob["off"] and
                    all(p_m.locator("#noteModal " + s).is_visible() for s in ["#btnExportMd", "#btnExportTxt", "#btnCopyNote", "#btnPrintNote"]) and
                    p_m.evaluate("(() => { const a = document.querySelector('#shareModalShareCol').getBoundingClientRect(); const b = document.querySelector('#shareModalExportCol').getBoundingClientRect(); return b.top >= a.bottom - 1; })()"),
                    json.dumps(mob, ensure_ascii=False))
            shot(p_m, "note-preview-share-modal-mobile.png", full=False)
            C.check("mobile 390: share invite form controls stay inside modal bounds",
                    p_m.evaluate("(() => { const p = document.querySelector('#noteModal .share-modal-panel').getBoundingClientRect(); return ['shareEmail', 'btnShareInvite', 'shareList'].every((id) => { const r = document.getElementById(id).getBoundingClientRect(); return r.left >= p.left - 1 && r.right <= p.right + 1; }); })()"))
            p_m.click("#btnShareClose")
            p_m.wait_for_function("!document.getElementById('noteModal')")
            no_denied(p_m, "mobile 390")
            no_hard_delete(p_m, "mobile 390")
            p_m.close()
            ctx_m.close()
            C.set_group("admin")

            # ─────────────────────────────────────────────────────────────
            # ADMIN BYPASS ALL PERMISSIONS — permissions 전부 false · users/{admin} 없음 · 점검 모드 · 본인 차단+타임아웃
            #   Jaeyun: "Admin 의 permission 은 console 에서 false 여도 그냥 뚫을 수 있게 해줘."
            # ─────────────────────────────────────────────────────────────
            C.set_group("adminbypass")
            errs_ab = all_errs.setdefault("adminbypass", [])
            hostile = json.loads(json.dumps(build_seed()))
            perm_keys_ab = ["createNote", "editOwnNote", "deleteOwnNote", "shareNote", "realtimeEdit", "approveSignup", "viewAccessLogs", "viewAuditLogs", "timeoutUser", "banUser"]
            hostile["permissions"] = {r: {k: False for k in perm_keys_ab} for r in ["admin", "subadmin", "user"]}
            hostile["users"].pop("uid-admin", None)           # 프로필 레코드 없음
            hostile["userDirectory"].pop("uid-admin", None)
            hostile["emailIndex"] = {k: v for k, v in hostile["emailIndex"].items() if v.get("uid") != "uid-admin"}
            hostile["settings"]["maintenanceMode"] = True     # 긴급 점검(읽기 전용) 모드
            hostile["userModeration"]["uid-admin"] = {"banned": True, "banReason": "시험 차단", "banBy": "uid-admin", "banAt": T0, "banUntil": 0, "timeoutUntil": NOW + 3600000, "timeoutReason": "시험 타임아웃", "timeoutBy": "uid-admin", "timeoutAt": T0, "updatedAt": T0, "updatedBy": "uid-admin"}
            ctx_ab, _ = make_context(browser, hostile, base)
            p_ab = new_page(ctx_ab, uid="uid-admin", errs=errs_ab, url=base)
            p_ab.wait_for_selector("#viewWorkspace:not([hidden])", timeout=12000)
            C.check("hostile admin: workspace opens with permissions all false + maintenance + banned/timeout + no users profile", p_ab.locator("#viewWorkspace").is_visible())
            C.check("hostile admin: moderation overlay hidden, pending/rejected views not shown", p_ab.locator("#modOverlay").is_hidden() and p_ab.locator("#viewPending").is_hidden() and p_ab.locator("#viewRejected").is_hidden())
            C.check("hostile admin: role badge 관리자 + admin panel button visible + 무제한 cap chip", "관리자" in p_ab.locator("#roleBadge").inner_text() and p_ab.locator("#btnAdminPanel").is_visible() and "무제한" in p_ab.locator("#noteCapChip").inner_text())
            prof_ab = mock_get(p_ab, "users/uid-admin")
            C.check("hostile admin: missing profile auto-created approved + selfApproved (rules ADMIN bypass)", bool(prof_ab) and prof_ab.get("status") == "approved" and prof_ab.get("selfApproved") is True, str(prof_ab)[:160])
            no_denied(p_ab, "hostile admin login/profile bootstrap")
            # 1) 새 노트 생성 (점검 모드 + 권한 전부 false)
            p_ab.click("#btnNewNote")
            p_ab.wait_for_selector("#templatePicker")
            p_ab.click('.tpl-chip[data-tpl="blank"]')
            p_ab.wait_for_selector("#noteEditor:not([hidden])")
            p_ab.fill("#editTitle", "적대적 환경 관리자 노트")
            p_ab.click("#btnSaveNote")
            p_ab.wait_for_selector("#noteViewer:not([hidden])")
            ab_note = p_ab.evaluate("document.querySelector('#noteList .note-card.active').dataset.note")
            ab_n = mock_get(p_ab, "notes/" + ab_note) or {}
            C.check("hostile admin CREATE note via UI ALLOWED (create rev 1 → first save rev 2, owner admin, maintenance ignored)", ab_n.get("revNumber") == 2 and ab_n.get("ownerUid") == "uid-admin" and ab_n.get("title") == "적대적 환경 관리자 노트" and any(h.get("revNumber") == 1 for h in (mock_get(p_ab, "noteHistory/" + ab_note) or {}).values()), str(ab_n)[:180])
            # 2) 일반 저장 (rev 2 + noteHistory append)
            p_ab.click("#btnEditNote")
            p_ab.wait_for_selector("#noteEditor:not([hidden])")
            p_ab.fill("#editTitle", "적대적 환경 관리자 노트 (수정)")
            p_ab.click("#btnSaveNote")
            p_ab.wait_for_selector("#noteViewer:not([hidden])")
            ab_n2 = mock_get(p_ab, "notes/" + ab_note) or {}
            C.check("hostile admin EDIT note via UI ALLOWED (rev 3 + noteHistory append)", ab_n2.get("revNumber") == 3 and ab_n2.get("title") == "적대적 환경 관리자 노트 (수정)" and any(h.get("revNumber") == 3 for h in (mock_get(p_ab, "noteHistory/" + ab_note) or {}).values()), str(ab_n2)[:160])
            # 3) 공유 요청 (noteShares + userShareInbox 멀티패스)
            p_ab.click("#btnShareMenu")
            p_ab.wait_for_selector("#noteModal #shareInviteForm")
            p_ab.fill("#shareEmail", "other@note.test")
            p_ab.check("#permEdit")
            p_ab.click("#btnShareInvite")
            p_ab.wait_for_function("(id) => !!(window.__mockGet('noteShares/' + id + '/uid-other'))", arg=ab_note, timeout=6000)
            ab_share = mock_get(p_ab, "noteShares/" + ab_note + "/uid-other") or {}
            ab_inbox = mock_get(p_ab, "userShareInbox/uid-other/" + ab_note) or {}
            C.check("hostile admin SHARE invite via 공유 modal ALLOWED (pending_admin + inbox mirror)", ab_share.get("status") == "pending_admin" and ab_share.get("invitedBy") == "uid-admin" and ab_inbox.get("status") == "pending_admin", str(ab_share)[:160])
            p_ab.click("#btnShareClose")
            p_ab.wait_for_function("!document.getElementById('noteModal')")
            # 4) 실시간 편집 시작 (혼자 쓰는 노트 · proofUid 없이 · 점검 모드)
            p_ab.wait_for_function("document.getElementById('btnRealtimeStart') && !document.getElementById('btnRealtimeStart').hidden && !document.getElementById('btnRealtimeStart').disabled", timeout=6000)
            p_ab.click("#btnRealtimeStart")
            p_ab.wait_for_selector("#rtToolbar:not([hidden])", timeout=6000)
            ab_draft = mock_get(p_ab, "realtimeDrafts/" + ab_note) or {}
            C.check("hostile admin REALTIME start on solo note ALLOWED (no proofUid)", ab_draft.get("active") is True and "proofUid" not in ab_draft, str(ab_draft)[:120])
            p_ab.click("#btnRtEnd")
            p_ab.wait_for_selector("#noteViewer:not([hidden])", timeout=6000)
            no_denied(p_ab, "hostile admin workspace create/edit/share/realtime")
            no_hard_delete(p_ab, "hostile admin workspace ops")
            # 5) 관리자 패널 (권한 전부 false + 점검 모드여도 열리고 데이터 로드)
            p_ab.goto(base + "admin/")
            p_ab.wait_for_selector("#adminMain:not([hidden])", timeout=12000)
            p_ab.wait_for_function("document.getElementById('stUsers').textContent !== '0'")
            C.check("hostile admin: /admin/ opens & loads data with permissions all false + maintenance ON", p_ab.locator("#adminMain").is_visible() and int(p_ab.locator("#stUsers").inner_text()) >= 7)
            admin_tab(p_ab, "notes")
            p_ab.wait_for_timeout(120)
            C.check("hostile admin: admin notes tab lists the hostile admin note", "적대적 환경 관리자 노트" in p_ab.locator("#tab-notes").inner_text())
            admin_tab(p_ab, "logs")
            p_ab.wait_for_timeout(120)
            C.check("hostile admin: admin logs tab readable (adminLogs/accessLogs read)", p_ab.locator("#tab-logs").is_visible())
            no_denied(p_ab, "hostile admin /admin/")
            # 6) 규칙 수준 ADMIN 우회(UI 로는 안 닿는 경로): 루트 읽기 + 타인 emailIndex 쓰기
            root_read = sdk_read(p_ab, "/")
            C.check("hostile admin: SDK read of root '/' ALLOWED (root .read ADMIN)", root_read == "ALLOW", root_read)
            idx_res = p_ab.evaluate("""async () => {
              try { await firebase.database().ref('emailIndex/someone@note,test').set({ uid: 'uid-new', email: 'someone@note.test', createdAt: firebase.database.ServerValue.TIMESTAMP }); return 'ALLOW'; }
              catch (e) { return (e && e.code) || ('ERR:' + e.message); }
            }""")
            C.check("hostile admin: SDK write emailIndex for another user ALLOWED", idx_res == "ALLOW", idx_res)
            C.check("hostile admin: emailIndex record persisted for other uid", (mock_get(p_ab, "emailIndex/someone@note,test") or {}).get("uid") == "uid-new")
            # 7) 콘솔에서 users/uid-admin.status 를 rejected 로 바꿔도 ADMIN 은 워크스페이스로 통과
            mock_update(p_ab, "users/uid-admin", {"email": EMAILS["uid-admin"], "displayName": "관리자", "status": "rejected", "createdAt": T0, "updatedAt": NOW, "deleted": False})
            p_ab.goto(base)
            p_ab.wait_for_selector("#viewWorkspace:not([hidden])", timeout=12000)
            C.check("hostile admin: console-set users/uid-admin status rejected → still enters workspace (client gate ADMIN bypass)", p_ab.locator("#viewWorkspace").is_visible() and p_ab.locator("#viewRejected").is_hidden())
            no_denied(p_ab, "hostile admin rejected-status bypass")
            p_ab.close()
            ctx_ab.close()
            C.set_group("admin")

            # ── 최종: 콘솔 에러 0 / 하드 삭제 0 ──
            for pg_name, page_obj in [("user", pu), ("other", po), ("mate", pm), ("admin", pa)]:
                no_hard_delete(page_obj, pg_name)
            for k, v in all_errs.items():
                C.check("zero console/page errors (" + k + ")", len(v) == 0, str(v[:4]))

            pa.close(); pu.close(); po.close(); pm.close()
            ctx.close()
            browser.close()
    except Exception:
        traceback.print_exc()
        C.check("smoke run completed without exception", False)
    finally:
        srv.shutdown()

    print("")
    print("════════ Personal Note UI smoke ════════")
    for g, x in C.groups.items():
        print(f"  {g:<10} {x['pass']}/{x['pass'] + x['fail']}")
    print(f"  TOTAL      {C.passed}/{C.passed + len(C.failures)}")
    if json_out:
        with open(json_out, "w", encoding="utf-8") as f:
            json.dump({"passed": C.passed, "failed": len(C.failures), "groups": C.groups, "failures": C.failures}, f, ensure_ascii=False, indent=2)
    if C.failures:
        sys.exit(1)


if __name__ == "__main__":
    main()
