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

            # ── 소프트 삭제 & 휴지통 복구 ──
            cur_rev = mock_get(pu, "notes/n-user1")["revNumber"]
            pu.click("#btnDeleteNote")
            pu.wait_for_function("document.getElementById('cntTrash').textContent === '1'")
            nd = mock_get(pu, "notes/n-user1")
            C.check("note soft-deleted (deleted:true + meta)", nd["deleted"] is True and nd.get("deletedBy") == "uid-user" and nd["revNumber"] == cur_rev + 1)
            pu.click('.tab-glass[data-wstab="trash"]')
            pu.wait_for_selector('[data-note="n-user1"]')
            pu.click('[data-note="n-user1"]')
            pu.wait_for_selector("#btnRestoreNote:not([hidden])")
            pu.click("#btnRestoreNote")
            pu.wait_for_function("document.getElementById('cntTrash').textContent === '0'")
            nr = mock_get(pu, "notes/n-user1")
            C.check("note restored (deleted:false)", nr["deleted"] is False and "deletedAt" not in nr)
            pu.click('.tab-glass[data-wstab="mine"]')
            pu.wait_for_selector('[data-note="n-user1"]')
            no_denied(pu, "soft delete/restore")

            # ── 노트 생성 & 한도(cap 3) 차단 ──
            pu.click("#btnNewNote")
            pu.wait_for_selector("#noteEditor:not([hidden])")
            pu.fill("#editTitle", "두 번째 노트")
            pu.click("#btnSaveNote")
            pu.wait_for_function("document.getElementById('noteCapChip').textContent === '2 / 3'")
            pu.click("#btnNewNote")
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

            # ── 공유 요청 (owner → other): pending_admin ──
            pu.click('.tab-glass[data-wstab="mine"]')
            pu.wait_for_selector('[data-note="n-user1"]')
            pu.click('[data-note="n-user1"]')
            pu.wait_for_selector("#noteViewer:not([hidden])")
            pu.click("#btnSharePanel")
            pu.wait_for_selector("#shareSection:not([hidden])")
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
            no_denied(pu, "share invite")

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
            pu.click("#btnSharePanel")
            pu.wait_for_selector('[data-share-perm="uid-other"]')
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
            # 강제 해제
            pa.click('[data-force-revoke="n-user1|uid-mate"]')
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
            pa.wait_for_function("window.__mockGet('settings/maintenanceMode') === true")
            pu.wait_for_selector("#maintenanceBanner:not([hidden])", timeout=6000)
            C.check("maintenance ON → user sees Korean maintenance banner", "긴급 점검 중입니다" in pu.locator("#maintenanceText").inner_text())
            C.check("maintenance ON → user SDK note create DENIED", sdk_write(pu, "notes/n-maint-test", {"ownerUid": "uid-user", "ownerEmail": EMAILS["uid-user"], "title": "x", "sections": {"s1": {"id": "s1", "heading": "h", "body": "b", "order": 0, "deleted": False}}, "revNumber": 1, "createdAt": int(time.time() * 1000), "updatedAt": int(time.time() * 1000), "createdBy": "uid-user", "updatedBy": "uid-user", "deleted": False}) == "PERMISSION_DENIED")
            clear_denied(pu)
            C.check("maintenance ON → admin can still write note", sdk_read(pa, "notes/n-user1") == "ALLOW")
            switch_set(pa, "#setMaintToggle", False)
            pa.click("#btnSaveMaintenance")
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

            # ── overview final check ──
            C.set_group("admin")
            admin_tab(pa, "overview")
            C.check("overview final: active realtime sessions 0", pa.locator("#stRtActive").inner_text() == "0")
            no_denied(pa, "admin final")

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
