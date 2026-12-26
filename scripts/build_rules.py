#!/usr/bin/env python3
"""
Personal Note — Firebase RTDB 보안 규칙 생성 스크립트.

  python3 scripts/build_rules.py   →  database.rules.json (pretty, 2-space)

원칙
  · roles/{uid} 는 오직 Firebase 콘솔에서만 편집 (.write: false 무조건).
  · 계층 불변식: admin > subadmin > user.
      - admin 권한은 항상 ON(검증으로 강제), 끌 수 없음.
      - subadmin === true 가 아니면 user 는 절대 true 불가(부모 OFF → 자식 OFF).
      - 승인·로그·제재 권한(approveSignup/viewAccessLogs/viewAuditLogs/timeoutUser/banUser)은
        user 역할에 절대 위임 불가 (USER_NEVER_PERMS).
  · 승인된 사용자(users/{uid}.status === 'approved' && deleted !== true)만 활동.
  · 모든 삭제는 soft delete: 쓰기 가능한 모든 노드의 .write 는 newData.exists() 를 요구.
    하드 삭제(null)는 admin 을 포함해 누구도 불가.
  · noteHistory 는 ADMIN 전용 읽기 + append-only(생성 후 불변).
  · 노트 공유는 관리자 승인제: pending_admin → (admin) pending_recipient → (recipient) accepted.
    강제 공유(forced)만 두 관문을 건너뜀.
  · 비밀번호 재인증 없이는 permissions 변경 불가(UI 강제) + adminLogs 에 감사 기록.
  · 순서 비교(<,<=,>,>=)는 반드시 isNumber()/exists() 로 가드한다
    (null/누락 값과의 순서 비교는 실제 RTDB 규칙에서 타입 오류 → 거부).
"""
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(os.path.dirname(HERE), "database.rules.json")

EMAIL_RE = r"^[^@\s]+@[^@\s]+\.[^@\s]+$"
ID_RE = r"^[A-Za-z0-9_-]{1,64}$"
UKEY_RE = r"^[a-z0-9@,_%+-]{3,200}$"
IPKEY_RE = r"^ip[46]_[A-Za-z0-9_-]{2,60}$"

PERMS = [
    "createNote",
    "editOwnNote",
    "deleteOwnNote",
    "shareNote",
    "realtimeEdit",
    "approveSignup",
    "viewAccessLogs",
    "viewAuditLogs",
    "timeoutUser",
    "banUser",
]
# user 역할에는 절대 위임되지 않는 권한 (matrix 검증에서 강제 false)
USER_NEVER_PERMS = ["approveSignup", "viewAccessLogs", "viewAuditLogs", "timeoutUser", "banUser"]

ADMIN = "auth != null && root.child('roles').child(auth.uid).val() === 'admin'"
ROLE_SUB = "(root.child('roles').child(auth.uid).val() === 'subadmin')"
ROLE_USER = "(root.child('roles').child(auth.uid).val() !== 'admin' && root.child('roles').child(auth.uid).val() !== 'subadmin')"
APPROVED = (
    "auth != null && root.child('users').child(auth.uid).child('status').val() === 'approved' "
    "&& root.child('users').child(auth.uid).child('deleted').val() !== true"
)
SELF_APPROVED = (
    "root.child('users').child(auth.uid).child('status').val() === 'approved' "
    "&& root.child('users').child(auth.uid).child('deleted').val() !== true"
)
AUTO_APPROVE_ON = "root.child('settings').child('autoApproveSignup').val() === true"
AUTO_SHARE_ON = "root.child('settings').child('autoApproveShare').val() === true"
MAINT_OK = "root.child('settings').child('maintenanceMode').val() !== true"
# 가입/프로필 생성 시 이메일 일치 검사는 대소문자 무시 ("User@Test.com" 과 "user@test.com" 이
# 서로 다른 계정처럼 거부되어 로그인/가입이 막히지 않도록 auth.token.email 과 toLowerCase() 로 비교한다).
AUTH_EMAIL_EQ = "(newData.child('email').val().toLowerCase() === auth.token.email.toLowerCase())"


def perm(p):
    """subadmin/user 권한(둘 중 하나라도 true). admin 은 별도."""
    return (
        f"(({ROLE_SUB} && root.child('permissions').child('subadmin').child('{p}').val() === true) "
        f"|| ({ROLE_USER} && root.child('permissions').child('user').child('{p}').val() === true))"
    )


def can(p):
    """승인된 subadmin/user 가 권한 p 를 가진 경우(관리자 제외)."""
    return f"({APPROVED} && {perm(p)})"


def can_admin(p):
    return f"({ADMIN} || {can(p)})"


# ── 제재(userModeration) 활성 상태 — null/타입 안전 가드 ────────────────────
# 차단: banned === true && (banUntil 없음/0(영구) || banUntil > now)
# 타임아웃: timeoutUntil > now
# ⚠ 존재하지 않는 노드/타입이 다른 값과의 순서 비교는 실제 RTDB 규칙에서 타입 오류 → 거부다.
#   반드시 exists()/isNumber() 로 먼저 가드한다 (null <= now 버그 금지).
MOD_SELF = "root.child('userModeration').child(auth.uid)"
MOD_BAN_ACTIVE = (
    f"({MOD_SELF}.child('banned').val() === true && "
    f"(!{MOD_SELF}.child('banUntil').exists() || "
    f"({MOD_SELF}.child('banUntil').isNumber() && "
    f"({MOD_SELF}.child('banUntil').val() === 0 || {MOD_SELF}.child('banUntil').val() > now))))"
)
MOD_TIMEOUT_ACTIVE = (
    f"({MOD_SELF}.child('timeoutUntil').isNumber() && {MOD_SELF}.child('timeoutUntil').val() > now)"
)
MOD_BLOCKED = f"({MOD_BAN_ACTIVE} || {MOD_TIMEOUT_ACTIVE})"
# 승인 + 제재(차단·타임아웃) 중이 아닌 일반 활동 가능 상태
ACTIVE = f"({APPROVED} && !{MOD_BLOCKED})"
ADMIN_UID_GUARD = "root.child('roles').child($uid).val() !== 'admin'"


def js_arr(items):
    return "[" + ",".join("'" + i + "'" for i in items) + "]"


def lit(fields):
    """허용 필드의 리터럴 규칙(빈 객체 = 통과). 부모 .validate 가 형식을 검증한다."""
    return {f: {} for f in fields}


def str_child(field, max_len, min_len=0):
    n = f"newData.child('{field}')"
    if min_len > 0:
        return f"({n}.isString() && {n}.val().length >= {min_len} && {n}.val().length <= {max_len})"
    return f"({n}.isString() && {n}.val().length <= {max_len})"


def int_child(field, lo, hi):
    n = f"newData.child('{field}')"
    return f"({n}.isNumber() && {n}.val() >= {lo} && {n}.val() <= {hi} && {n}.val() % 1 === 0)"


def child_int(field, lo, hi):
    n = f"newData.child('{field}')"
    return f"({n}.isNumber() && {n}.val() >= {lo} && {n}.val() <= {hi} && {n}.val() % 1 === 0)"


def is_ts_child(field):
    n = f"newData.child('{field}')"
    return f"({n}.isNumber() && {n}.val() > 0)"


def opt_str(field, max_len=128):
    n = f"newData.child('{field}')"
    return f"(!{n}.exists() || ({n}.isString() && {n}.val().length <= {max_len}))"


def opt_ts(field):
    n = f"newData.child('{field}')"
    return f"(!{n}.exists() || ({n}.isNumber() && {n}.val() > 0))"


def opt_bool_true(field):
    n = f"newData.child('{field}')"
    return f"(!{n}.exists() || {n}.val() === true)"


def opt_bool(field):
    n = f"newData.child('{field}')"
    return f"(!{n}.exists() || {n}.isBoolean())"


# ── roles ────────────────────────────────────────────────────────────────────
roles = {
    ".read": ADMIN,
    ".write": False,
    "$uid": {
        ".read": "auth != null && (auth.uid === $uid || " + ADMIN + ")",
        ".write": False,
        ".validate": "newData.isString() && (newData.val() === 'admin' || newData.val() === 'subadmin' || newData.val() === 'user')",
    },
}

# ── permissions ──────────────────────────────────────────────────────────────
perm_flags = "[" + ",".join(f"'{p}'" for p in PERMS) + "]"
admin_perms_node = {}
for p in PERMS:
    # 엄격한 리터럴 true: false · 문자열 · 누락 모두 거부 (관리자 권한은 절대 낮출 수 없다)
    admin_perms_node[p] = {".validate": "newData.val() === true"}
admin_perms_node["$other"] = {".validate": False}

sub_cascade = " && ".join(
    f"(newData.child('subadmin').child('{p}').val() !== true || newData.child('admin').child('{p}').val() === true)" for p in PERMS
)
user_cascade_new = " && ".join(
    f"(newData.child('user').child('{p}').val() !== true || newData.child('subadmin').child('{p}').val() === true)" for p in PERMS
)
user_never = " && ".join(f"(newData.child('user').child('{p}').val() !== true)" for p in USER_NEVER_PERMS)
sub_children = "newData.hasChildren(" + perm_flags + ")"
sub_bool = " && ".join(f"newData.child('{p}').isBoolean()" for p in PERMS)
admin_all_true = " && ".join(f"newData.child('admin').child('{p}').val() === true" for p in PERMS)

perm_state_rules = (
    "newData.exists() "
    f"&& newData.hasChildren(['admin','subadmin','user']) "
    f"&& newData.child('admin').hasChildren({perm_flags}) "
    f"&& {admin_all_true} "
    f"&& newData.child('subadmin').hasChildren({perm_flags}) "
    f"&& newData.child('user').hasChildren({perm_flags}) "
    f"&& ({sub_cascade}) "
    f"&& ({user_cascade_new}) "
    f"&& ({user_never})"
)
permissions = {
    ".read": "auth != null",
    ".write": "auth != null && root.child('roles').child(auth.uid).val() === 'admin' && " + perm_state_rules,
    ".validate": perm_state_rules,
    "admin": admin_perms_node,
    "subadmin": {
        ".validate": f"{sub_children} && {sub_bool}",
        **{p: {".validate": "newData.isBoolean()"} for p in PERMS},
        "$other": {".validate": False},
    },
    "user": {
        ".validate": f"{sub_children} && {sub_bool}",
        **{p: {".validate": "newData.isBoolean()"} for p in PERMS},
        "$other": {".validate": False},
    },
    "$other": {".validate": False},
}

# ── users ────────────────────────────────────────────────────────────────────
USER_FIELDS = ["email", "displayName", "status", "createdAt", "updatedAt", "deleted"]
USER_PRESENT = js_arr(USER_FIELDS)
STATUS_ENUM = "['pending','approved','rejected']"

SELF_SIGNUP_CREATE = (
    "(auth.uid === $uid && data.exists() === false && newData.child('deleted').val() === false && ("
    "(newData.child('status').val() === 'pending' && newData.child('autoApproved').val() !== true) "
    f"|| ({AUTO_APPROVE_ON} && newData.child('status').val() === 'approved' && newData.child('autoApproved').val() === true)"
    "))"
)

users_uid_write = (
    "newData.exists() && auth != null && ("
    + ADMIN + " "
    "|| (root.child('roles').child($uid).val() !== 'admin' && ("
    + SELF_SIGNUP_CREATE + " "
    "|| (auth != null && " + ROLE_SUB + f" && root.child('permissions').child('subadmin').child('approveSignup').val() === true && {SELF_APPROVED} "
    "&& data.exists() === true && data.child('status').val() === 'pending' && root.child('roles').child($uid).val() !== 'subadmin')"
    "))"
    ")"
)

users_uid_validate = (
    "$uid.matches(/" + ID_RE + "/) && newData.exists() "
    f"&& newData.hasChildren({USER_PRESENT}) "
    "&& (newData.child('email').isString() && newData.child('email').val().length <= 160 && newData.child('email').val().matches(/" + EMAIL_RE + "/)) "
    "&& (newData.child('displayName').isString() && newData.child('displayName').val().length <= 60) "
    "&& newData.child('status').isString() && (newData.child('status').val() === 'pending' || newData.child('status').val() === 'approved' || newData.child('status').val() === 'rejected') "
    "&& newData.child('deleted').isBoolean() "
    "&& newData.child('updatedAt').isNumber() && newData.child('updatedAt').val() === now "
    "&& (!newData.child('autoApproved').exists() || newData.child('autoApproved').isBoolean()) "
    "&& " + opt_str("approvedBy", 64) + " && " + opt_str("approvedByEmail", 160) + " && " + opt_ts("approvedAt") + " && " + opt_bool_true("selfApproved") + " "
    "&& (newData.child('selfApproved').val() !== true || (" + ADMIN + " && newData.child('status').val() === 'approved' && newData.child('approvedBy').val() === auth.uid && newData.child('approvedAt').isNumber())) "
    "&& (data.exists() === true || newData.child('selfApproved').val() !== true || newData.child('approvedAt').val() === now) "
    "&& (data.exists() === true || newData.child('autoApproved').val() !== true || newData.child('selfApproved').val() !== true) "
    "&& newData.child('createdAt').isNumber() && newData.child('createdAt').val() > 0 "
    "&& (!newData.child('deletedAt').exists() || (newData.child('deletedAt').isNumber() && newData.child('deletedAt').val() > 0)) "
    "&& (!newData.child('deletedBy').exists() || (newData.child('deletedBy').isString() && newData.child('deletedBy').val().length <= 128)) "
    "&& (newData.child('deleted').val() === false || (newData.child('deleted').val() === true && newData.child('deletedAt').isNumber() && newData.child('deletedBy').isString() && ((data.exists() === true && data.child('deleted').val() === true) || (newData.child('deletedAt').val() === now && newData.child('deletedBy').val() === auth.uid)))) "
    # 관리자 역할(roles/{uid} === 'admin')은 절대 잠글 수 없다
    "&& (root.child('roles').child($uid).val() !== 'admin' || (newData.child('status').val() === 'approved' && newData.child('deleted').val() === false)) "
    "&& (!newData.child('selfApproved').exists() || (newData.child('selfApproved').val() === true && " + ADMIN + " && newData.child('approvedBy').val() === auth.uid && newData.child('approvedAt').isNumber())) "
    "&& (data.exists() === false ? ("
    "newData.child('createdAt').val() === now && newData.child('deleted').val() === false "
    "&& !newData.child('deletedAt').exists() && !newData.child('deletedBy').exists() "
    f"&& ({ADMIN} "
    f"|| (newData.child('status').val() === 'pending' && {AUTH_EMAIL_EQ} && newData.child('autoApproved').val() !== true) "
    f"|| ({AUTO_APPROVE_ON} && newData.child('status').val() === 'approved' && {AUTH_EMAIL_EQ} && newData.child('autoApproved').val() === true))"
    ") : ("
    "newData.child('createdAt').val() === data.child('createdAt').val() "
    "&& newData.child('email').val() === data.child('email').val() "
    "&& newData.child('autoApproved').val() === data.child('autoApproved').val() "
    "&& (newData.child('deleted').val() !== true || data.child('deleted').val() === true || (newData.child('deletedAt').val() === now && newData.child('deletedBy').val() === auth.uid)) "
    f"&& ({ROLE_SUB} !== true || (newData.child('deleted').val() === data.child('deleted').val() && newData.child('deletedAt').val() === data.child('deletedAt').val() && newData.child('deletedBy').val() === data.child('deletedBy').val() && newData.child('status').val() !== data.child('status').val())) "
    "))"
)

users = {
    ".read": ADMIN,
    "$uid": {
        ".read": "auth != null && (auth.uid === $uid || " + ADMIN + ")",
        ".write": users_uid_write,
        ".validate": users_uid_validate,
        **lit(USER_FIELDS + ["deletedAt", "deletedBy", "autoApproved", "approvedBy", "approvedByEmail", "approvedAt", "selfApproved"]),
        "$other": {".validate": False},
    },
}

# ── userDirectory ────────────────────────────────────────────────────────────
DIR_FIELDS = ["email", "emailLower", "displayName", "createdAt", "updatedAt"]
dir_validate = (
    "$uid.matches(/" + ID_RE + "/) && newData.exists() "
    f"&& newData.hasChildren({js_arr(DIR_FIELDS)}) "
    "&& (newData.child('email').isString() && newData.child('email').val().length <= 160 && newData.child('email').val().matches(/" + EMAIL_RE + "/)) "
    "&& newData.child('emailLower').isString() && newData.child('emailLower').val() === newData.child('email').val().toLowerCase() "
    "&& (newData.child('displayName').isString() && newData.child('displayName').val().length <= 60) "
    "&& newData.child('createdAt').isNumber() && newData.child('createdAt').val() > 0 "
    "&& newData.child('updatedAt').isNumber() && newData.child('updatedAt').val() === now "
    "&& (data.exists() === false ? ("
    "newData.child('createdAt').val() === now "
    "&& (auth.uid === $uid || " + ADMIN + ") "
    "&& (" + ADMIN + " || " + AUTH_EMAIL_EQ + ")"
    ") : ("
    "newData.child('createdAt').val() === data.child('createdAt').val() "
    "&& newData.child('email').val() === data.child('email').val() "
    "&& newData.child('emailLower').val() === data.child('emailLower').val() "
    "))"
)
userDirectory = {
    ".read": ADMIN,
    "$uid": {
        ".read": "auth != null",
        ".write": "newData.exists() && auth != null && (" + ADMIN + " || auth.uid === $uid)",
        ".validate": dir_validate,
        **lit(DIR_FIELDS),
        "$other": {".validate": False},
    },
}

# ── emailIndex (이메일 → uid 조회 인덱스) ─────────────────────────────────────
emailIndex = {
    ".read": ADMIN,
    "$emailKey": {
        ".read": "auth != null",
        # ADMIN 은 어떤 사용자의 이메일 인덱스든 만들 수 있다(권한·승인 상태·점검 모드 무관).
        # 일반 사용자는 기존처럼 본인 이메일만, 아직 없는 키에만.
        ".write": (
            "newData.exists() && auth != null && ("
            + ADMIN + " "
            "|| (data.exists() === false "
            "&& newData.child('uid').val() === auth.uid "
            "&& " + AUTH_EMAIL_EQ + " "
            "&& newData.child('createdAt').val() === now))"
        ),
        ".validate": (
            "$emailKey.matches(/" + UKEY_RE + "/) && newData.exists() "
            "&& newData.hasChildren(['uid','email','createdAt']) "
            "&& newData.child('uid').isString() && newData.child('uid').val().length <= 64 "
            "&& (newData.child('email').isString() && newData.child('email').val().length <= 160 && newData.child('email').val().matches(/" + EMAIL_RE + "/)) "
            "&& newData.child('createdAt').isNumber() && newData.child('createdAt').val() === now "
            # RTDB 규칙의 String.replace(substring, replacement) 는 "모든" 일치 항목을 치환한다
            # (JS String.replace 와 달리 첫 번째만 바꾸지 않음) → 플래그 없는 일반 문자열 인자만 사용.
            # 정규식 플래그는 i 만 허용되므로 /g 는 컴파일 오류("regular expressions do not support flags other than i").
            "&& newData.child('email').val().toLowerCase().replace('.', ',') === $emailKey"
        ),
        **lit(["uid", "email", "createdAt"]),
        "$other": {".validate": False},
    },
}

# ── signupPending ────────────────────────────────────────────────────────────
SP_FIELDS = ["email", "displayName", "status", "createdAt", "updatedAt", "deleted"]
sp_read = (
    "auth != null && (" + ADMIN + " || auth.uid === $uid "
    + f"|| ({ROLE_SUB} && root.child('permissions').child('subadmin').child('approveSignup').val() === true && {SELF_APPROVED} "
    "&& root.child('roles').child($uid).val() !== 'admin' && root.child('roles').child($uid).val() !== 'subadmin'))"
)
sp_write = (
    "newData.exists() && auth != null && ("
    + ADMIN + " "
    "|| (root.child('roles').child($uid).val() !== 'admin' && ("
    "(auth.uid === $uid && data.exists() === false && newData.child('status').val() === 'pending' && newData.child('deleted').val() === false) "
    "|| (auth != null && " + ROLE_SUB + f" && root.child('permissions').child('subadmin').child('approveSignup').val() === true && {SELF_APPROVED} "
    "&& data.exists() === true && data.child('status').val() === 'pending' && root.child('roles').child($uid).val() !== 'subadmin')"
    "))"
    ")"
)
sp_validate = (
    "$uid.matches(/" + ID_RE + "/) && newData.exists() "
    f"&& newData.hasChildren({js_arr(SP_FIELDS)}) "
    "&& (newData.child('email').isString() && newData.child('email').val().length <= 160 && newData.child('email').val().matches(/" + EMAIL_RE + "/)) "
    "&& (newData.child('displayName').isString() && newData.child('displayName').val().length <= 60) "
    "&& newData.child('status').isString() && (newData.child('status').val() === 'pending' || newData.child('status').val() === 'approved' || newData.child('status').val() === 'rejected') "
    "&& newData.child('deleted').isBoolean() "
    "&& newData.child('updatedAt').isNumber() && newData.child('updatedAt').val() === now "
    "&& newData.child('createdAt').isNumber() && newData.child('createdAt').val() > 0 "
    "&& (!newData.child('deletedAt').exists() || (newData.child('deletedAt').isNumber() && newData.child('deletedAt').val() > 0)) "
    "&& (!newData.child('deletedBy').exists() || (newData.child('deletedBy').isString() && newData.child('deletedBy').val().length <= 128)) "
    "&& (newData.child('deleted').val() === false || (newData.child('deleted').val() === true && newData.child('deletedAt').isNumber() && newData.child('deletedBy').isString() && ((data.exists() === true && data.child('deleted').val() === true) || (newData.child('deletedAt').val() === now && newData.child('deletedBy').val() === auth.uid)))) "
    "&& (root.child('roles').child($uid).val() !== 'admin' || (newData.child('status').val() === 'approved' && newData.child('deleted').val() === false)) "
    "&& (data.exists() === false ? ("
    "newData.child('createdAt').val() === now && newData.child('deleted').val() === false "
    "&& !newData.child('deletedAt').exists() && !newData.child('deletedBy').exists() "
    f"&& ({ADMIN} || (newData.child('status').val() === 'pending' && {AUTH_EMAIL_EQ}))"
    ") : ("
    "newData.child('createdAt').val() === data.child('createdAt').val() "
    "&& newData.child('email').val() === data.child('email').val() "
    "&& newData.child('displayName').val() === data.child('displayName').val() "
    "&& (newData.child('deleted').val() !== true || data.child('deleted').val() === true || (newData.child('deletedAt').val() === now && newData.child('deletedBy').val() === auth.uid)) "
    f"&& ({ROLE_SUB} !== true || (newData.child('deleted').val() === data.child('deleted').val() && newData.child('deletedAt').val() === data.child('deletedAt').val() && newData.child('deletedBy').val() === data.child('deletedBy').val() && newData.child('status').val() !== data.child('status').val())) "
    "))"
)
signupPending = {
    ".read": ADMIN,
    "$uid": {
        ".read": sp_read,
        ".write": sp_write,
        ".validate": sp_validate,
        **lit(SP_FIELDS + ["deletedAt", "deletedBy", "approvedBy", "approvedByEmail", "approvedAt", "selfApproved"]),
        "$other": {".validate": False},
    },
}

# ── signupQueue (승인 대기 uid 인덱스, write-once) ───────────────────────────
sq_parent_read = (
    "auth != null && (" + ADMIN
    + f" || ({ROLE_SUB} && root.child('permissions').child('subadmin').child('approveSignup').val() === true && {SELF_APPROVED}))"
)
signupQueue = {
    ".read": sq_parent_read,
    ".write": False,
    "$uid": {
        ".read": sq_parent_read,
        ".write": (
            "newData.exists() && auth != null && data.exists() === false "
            "&& (auth.uid === $uid || " + ADMIN + ") "
            "&& root.child('roles').child($uid).val() !== 'admin'"
        ),
        ".validate": "$uid.matches(/" + ID_RE + "/) && newData.isBoolean() && newData.val() === true",
    },
}

# ── settings ─────────────────────────────────────────────────────────────────
# 자식 노드마다 .write 를 두어 하드 삭제(null)를 차단한다 (settings 전체 .write: false).
settings = {
    ".read": "auth != null",
    ".write": False,
    "maxNotesPerUser": {
        ".write": "newData.exists() && " + ADMIN,
        ".validate": "newData.isNumber() && newData.val() >= 1 && newData.val() <= 500 && newData.val() % 1 === 0",
    },
    "autoApproveSignup": {
        ".write": "newData.exists() && " + ADMIN,
        ".validate": "newData.isBoolean()",
    },
    "autoApproveShare": {
        ".write": "newData.exists() && " + ADMIN,
        ".validate": "newData.isBoolean()",
    },
    "autoApproveShareChanges": {
        ".write": "newData.exists() && " + ADMIN,
        ".validate": "newData.isBoolean()",
    },
    "maintenanceMode": {
        ".write": "newData.exists() && " + ADMIN,
        ".validate": "newData.isBoolean()",
    },
    "maintenanceMessage": {
        ".write": "newData.exists() && " + ADMIN,
        ".validate": "newData.isString() && newData.val().length <= 200",
    },
    # 전역 공지 배너: 로그인 없이도 /share/ 게스트 페이지에 보여야 하므로 이 두 자식만 공개 읽기 허용
    # (settings 부모 .read 는 auth != null 유지 → 비로그인은 이 두 필드 외 settings 읽기 불가)
    "noticeBanner": {
        ".read": True,
        ".write": "newData.exists() && " + ADMIN,
        ".validate": "newData.isString() && newData.val().length <= 300",
    },
    "noticeBannerEnabled": {
        ".read": True,
        ".write": "newData.exists() && " + ADMIN,
        ".validate": "newData.isBoolean()",
    },
    "realtimeLimits": {
        ".write": "newData.exists() && " + ADMIN,
        ".validate": (
            "newData.exists() && newData.hasChildren(['daily','weekly','monthly','sessionMinutes']) "
            "&& " + child_int("daily", -1, 999) + " && " + child_int("weekly", -1, 999) + " && " + child_int("monthly", -1, 999) + " "
            "&& (newData.child('sessionMinutes').isNumber() && newData.child('sessionMinutes').val() >= -1 && newData.child('sessionMinutes').val() <= 480 "
            "&& newData.child('sessionMinutes').val() % 1 === 0 && (newData.child('sessionMinutes').val() === -1 || newData.child('sessionMinutes').val() >= 1))"
        ),
        "daily": {".validate": "newData.isNumber() && newData.val() >= -1 && newData.val() <= 999 && newData.val() % 1 === 0"},
        "weekly": {".validate": "newData.isNumber() && newData.val() >= -1 && newData.val() <= 999 && newData.val() % 1 === 0"},
        "monthly": {".validate": "newData.isNumber() && newData.val() >= -1 && newData.val() <= 999 && newData.val() % 1 === 0"},
        "sessionMinutes": {".validate": "newData.isNumber() && newData.val() >= -1 && newData.val() <= 480 && newData.val() % 1 === 0 && (newData.val() === -1 || newData.val() >= 1)"},
        "$other": {".validate": False},
    },
    "updatedAt": {
        ".write": "newData.exists() && " + ADMIN,
        ".validate": "newData.isNumber() && newData.val() === now",
    },
    "updatedBy": {
        ".write": "newData.exists() && " + ADMIN,
        ".validate": "newData.isString() && newData.val() === auth.uid",
    },
    "$other": {".validate": False},
}

# ── 공유 레코드 검증 (noteShares / userShareInbox 공용) ──────────────────────
SHARE_STATUS_ENUM = ["pending_admin", "pending_recipient", "accepted", "declined", "admin_rejected", "revoked"]
SHARE_PERMS_FIELDS = ["view", "edit", "realtime", "delete"]
SHARE_REQUIRED = ["targetUid", "status", "adminApproved", "forced", "perms", "invitedBy", "invitedByEmail", "createdAt", "updatedAt", "deleted"]
SHARE_OPTIONAL = [
    "approvedBy", "approvedByEmail", "approvedAt",
    "rejectedBy", "rejectedByEmail", "rejectedAt",
    "respondedAt",
    "grantedBy", "grantedByEmail", "grantedAt",
    "revokedBy", "revokedByEmail", "revokedAt", "forcedRevoke",
    "deletedAt", "deletedBy",
    "pendingPerms", "changeStatus", "changeRequestedBy", "changeRequestedAt",
    "changeDecidedBy", "changeDecidedAt", "autoApprovedChange",
]
AUTO_SHARE_CHANGE_ON = "root.child('settings').child('autoApproveShareChanges').val() === true"
AUTO_SHARE_CHANGE_OFF = "root.child('settings').child('autoApproveShareChanges').val() !== true"
CHANGE_STATUS_ENUM = ["pending_admin", "approved", "rejected"]

def perms_validate_expr(prefix):
    """prefix = 'newData.child(\'perms\')' 같은 스냅샷 경로"""
    return (
        f"({prefix}.hasChildren(['view','edit','realtime','delete']) "
        f"&& {prefix}.child('view').val() === true "
        f"&& {prefix}.child('edit').isBoolean() && {prefix}.child('realtime').isBoolean() && {prefix}.child('delete').isBoolean() "
        f"&& ({prefix}.child('realtime').val() !== true || {prefix}.child('edit').val() === true) "
        f"&& {prefix}.hasChildren(['view','edit','realtime','delete']))"
    )

NEW_STATUS_ACTIVE = "['pending_admin','pending_recipient','accepted']"

# 재요청(re-invite): 소프트 삭제된 공유 레코드를 새 pending_* 요청으로 되살리는 전이다.
# 새 라이프사이클이므로 이전 응답·권한변경 요청·강제공유 표식을 지울 수 있다.
# (pending_admin 은 respondedAt 이 없어야 하고, 새 pending_admin 의 changeRequestedAt 은 now 여야 해서
#  이전 값을 그대로 들고 갈 수 없다 — 예전에는 수락 뒤 해제된 공유를 재요청하면 respondedAt 불변
#  검증에 걸려 PERMISSION_DENIED 였다.)
REINVITE_RESET = (
    "data.exists() === true && data.child('deleted').val() === true && newData.child('deleted').val() === false "
    "&& (newData.child('status').val() === 'pending_admin' || newData.child('status').val() === 'pending_recipient') "
    "&& !newData.child('respondedAt').exists() && !newData.child('pendingPerms').exists() && !newData.child('changeStatus').exists() "
    "&& !newData.child('forcedRevoke').exists() && !newData.child('grantedBy').exists() && !newData.child('grantedAt').exists()"
)

share_validate = (
    "$noteId.matches(/" + ID_RE + "/) && $targetUid.matches(/" + ID_RE + "/) && newData.exists() "
    f"&& newData.hasChildren({js_arr(SHARE_REQUIRED)}) "
    "&& (newData.child('targetUid').isString() && newData.child('targetUid').val() === $targetUid) "
    "&& newData.child('status').isString() && (" + " || ".join(f"newData.child('status').val() === '{s}'" for s in SHARE_STATUS_ENUM) + ") "
    "&& newData.child('adminApproved').isBoolean() && newData.child('forced').isBoolean() && newData.child('deleted').isBoolean() "
    "&& " + perms_validate_expr("newData.child('perms')") + " "
    "&& (newData.child('invitedBy').isString() && newData.child('invitedBy').val().length >= 1 && newData.child('invitedBy').val().length <= 64) "
    "&& " + str_child("invitedByEmail", 160) + " "
    "&& newData.child('createdAt').isNumber() && newData.child('createdAt').val() > 0 "
    "&& newData.child('updatedAt').isNumber() && newData.child('updatedAt').val() === now "
    + "&& " + opt_str("approvedBy", 64) + " && " + opt_str("approvedByEmail", 160) + " && " + opt_ts("approvedAt")
    + " && " + opt_str("rejectedBy", 64) + " && " + opt_str("rejectedByEmail", 160) + " && " + opt_ts("rejectedAt")
    + " && " + opt_ts("respondedAt")
    + " && " + opt_str("grantedBy", 64) + " && " + opt_str("grantedByEmail", 160) + " && " + opt_ts("grantedAt")
    + " && " + opt_str("revokedBy", 64) + " && " + opt_str("revokedByEmail", 160) + " && " + opt_ts("revokedAt")
    + " && " + opt_bool_true("forcedRevoke") + " && " + opt_ts("deletedAt") + " && " + opt_str("deletedBy", 64)
    + " "
    # deleted ↔ status
    "&& (newData.child('status').val() === 'pending_admin' || newData.child('status').val() === 'pending_recipient' || newData.child('status').val() === 'accepted' ? newData.child('deleted').val() === false : newData.child('deleted').val() === true) "
    "&& (newData.child('deleted').val() === false ? (!newData.child('deletedAt').exists() && !newData.child('deletedBy').exists()) : (newData.child('deletedAt').isNumber() && newData.child('deletedBy').isString() && newData.child('deletedAt').val() > 0)) "
    # forced 는 즉시 accepted이거나, 강제 해제(revoked + forcedRevoke) 상태만
    "&& (newData.child('forced').val() !== true || (newData.child('adminApproved').val() === true && (newData.child('status').val() === 'accepted' || (newData.child('status').val() === 'revoked' && newData.child('forcedRevoke').val() === true)))) "
    # adminApproved === true 면 승인자/시각 존재
    "&& (newData.child('adminApproved').val() !== true || (newData.child('approvedBy').isString() && newData.child('approvedBy').val().length >= 1 && newData.child('approvedAt').isNumber() && newData.child('approvedAt').val() > 0)) "
    # 상태별 필수 필드
    "&& (newData.child('status').val() !== 'pending_admin' || (newData.child('adminApproved').val() === false && newData.child('forced').val() === false && !newData.child('respondedAt').exists())) "
    "&& (newData.child('status').val() !== 'pending_recipient' || (newData.child('adminApproved').val() === true && newData.child('forced').val() === false)) "
    "&& (newData.child('status').val() !== 'accepted' || (newData.child('forced').val() === true || newData.child('respondedAt').isNumber())) "
    "&& (newData.child('status').val() !== 'declined' || (newData.child('respondedAt').isNumber() && newData.child('adminApproved').val() === true)) "
    "&& (newData.child('status').val() !== 'admin_rejected' || (newData.child('rejectedBy').isString() && newData.child('rejectedAt').isNumber())) "
    "&& (newData.child('status').val() !== 'revoked' || (newData.child('revokedBy').isString() && newData.child('revokedAt').isNumber())) "
    # 권한 변경 요청(재승인) 필드
    "&& (!newData.child('pendingPerms').exists() || (newData.child('pendingPerms').hasChildren(['view','edit','realtime','delete']) "
    "   && newData.child('pendingPerms').child('view').val() === true "
    "   && newData.child('pendingPerms').child('edit').isBoolean() && newData.child('pendingPerms').child('realtime').isBoolean() && newData.child('pendingPerms').child('delete').isBoolean() "
    "   && (newData.child('pendingPerms').child('realtime').val() !== true || newData.child('pendingPerms').child('edit').val() === true))) "
    "&& (!newData.child('changeStatus').exists() || newData.child('changeStatus').val() === 'pending_admin' || newData.child('changeStatus').val() === 'approved' || newData.child('changeStatus').val() === 'rejected') "
    + "&& " + opt_str("changeRequestedBy", 64) + " && " + opt_ts("changeRequestedAt") + " && " + opt_str("changeDecidedBy", 64) + " && " + opt_ts("changeDecidedAt") + " && " + opt_bool_true("autoApprovedChange") + " "
    + "&& (newData.child('changeStatus').val() !== 'pending_admin' || (newData.child('pendingPerms').exists() && newData.child('changeRequestedBy').isString() && newData.child('changeRequestedAt').isNumber() && !newData.child('changeDecidedBy').exists() && !newData.child('changeDecidedAt').exists())) "
    + "&& (newData.child('changeStatus').val() !== 'approved' && newData.child('changeStatus').val() !== 'rejected' ? true : (newData.child('pendingPerms').exists() && newData.child('changeDecidedBy').isString() && newData.child('changeDecidedAt').isNumber())) "
    # 생성 vs 수정
    "&& (data.exists() === false ? ("
    "newData.child('createdAt').val() === now "
    "&& (newData.child('deleted').val() === false || newData.child('deleted').val() === true) "
    ") : ("
    "newData.child('createdAt').val() === data.child('createdAt').val() "
    "&& newData.child('targetUid').val() === data.child('targetUid').val() "
    # 새로 승인되면 approvedAt === now
    "&& (newData.child('adminApproved').val() !== true || data.child('adminApproved').val() === true || newData.child('approvedAt').val() === now) "
    # 새로 거절되면 rejectedAt === now
    "&& (newData.child('status').val() !== 'admin_rejected' || data.child('status').val() === 'admin_rejected' || (newData.child('rejectedAt').val() === now && newData.child('rejectedBy').val() === auth.uid)) "
    # 새로 해제되면 revokedAt/deletedAt === now
    "&& (newData.child('status').val() !== 'revoked' || data.child('status').val() === 'revoked' || (newData.child('revokedAt').val() === now && newData.child('revokedBy').val() === auth.uid && newData.child('deletedAt').val() === now && newData.child('deletedBy').val() === auth.uid)) "
    # 새로 응답하면 respondedAt === now (재요청은 이전 respondedAt 을 지울 수 있다)
    "&& (newData.child('respondedAt').val() === data.child('respondedAt').val() || (newData.child('respondedAt').isNumber() && newData.child('respondedAt').val() === now) || (" + REINVITE_RESET + ")) "
    # 강제 해제 플래그는 ADMIN 만
    "&& (newData.child('forcedRevoke').val() !== true || " + ADMIN + ") "
    # 강제 공유(grantedBy/grantedAt)는 ADMIN 만 새로 설정 가능 (재요청은 이전 표식을 지울 수 있다)
    "&& (newData.child('grantedBy').val() === data.child('grantedBy').val() || " + ADMIN + " || (" + REINVITE_RESET + ")) "
    # 권한 변경 상태 전이: 유지 / owner→pending_admin / ADMIN 결정 / 재요청 리셋
    "&& (newData.child('changeStatus').val() === data.child('changeStatus').val() || (newData.child('changeStatus').val() === 'pending_admin' && newData.child('changeRequestedBy').val() === auth.uid) || " + ADMIN + " || (" + REINVITE_RESET + ")) "
    # pending_admin 요청을 '새로' 만들 때만 changeRequestedAt === now 를 요구한다.
    # (이미 pending_admin 인 레코드를 유지하는 다른 전이 — 예: 소유자가 해제·수락 — 는
    #  이전 요청 시각을 그대로 들고 간다. 예전에는 해제가 항상 PERMISSION_DENIED 였다.)
    "&& (newData.child('changeStatus').val() !== 'pending_admin' || data.child('changeStatus').val() === 'pending_admin' || (newData.child('changeRequestedBy').val() === auth.uid && newData.child('changeRequestedAt').val() === now)) "
    "&& (newData.child('changeStatus').val() !== 'approved' && newData.child('changeStatus').val() !== 'rejected' ? true : (data.child('changeStatus').val() === newData.child('changeStatus').val() || (newData.child('changeDecidedBy').val() === auth.uid && newData.child('changeDecidedAt').val() === now))) "
    "&& (newData.child('autoApprovedChange').val() !== true || data.child('autoApprovedChange').val() === true || " + AUTO_SHARE_CHANGE_ON + ") "
    "))"
)

SHARE_ME = "root.child('noteShares').child($noteId).child(auth.uid)"
SHARE_ACTIVE_ME = (
    f"({SHARE_ME}.child('deleted').val() === false && {SHARE_ME}.child('status').val() === 'accepted' "
    f"&& {SHARE_ME}.child('adminApproved').val() === true && ({SHARE_ME}.child('forced').val() === true || {SHARE_ME}.child('adminApproved').val() === true))"
)
SHARE_PERM_EDIT = f"({SHARE_ME}.child('perms').child('edit').val() === true)"
SHARE_PERM_REALTIME = f"({SHARE_ME}.child('perms').child('realtime').val() === true)"
SHARE_PERM_DELETE = f"({SHARE_ME}.child('perms').child('delete').val() === true)"
NOTE_OWNER = "root.child('notes').child($noteId).child('ownerUid')"

perm_same = " && ".join(
    f"(newData.child('perms').child('{f}').val() === data.child('perms').child('{f}').val())" for f in SHARE_PERMS_FIELDS
)
share_create_auto = (
    f"({AUTO_SHARE_ON} && newData.child('status').val() === 'pending_recipient' && newData.child('adminApproved').val() === true)"
)
share_create_manual = (
    "(newData.child('status').val() === 'pending_admin' && newData.child('adminApproved').val() === false)"
)
share_owner_create = (
    "data.exists() === false && newData.child('forced').val() === false "
    "&& newData.child('invitedBy').val() === auth.uid "
    "&& newData.child('deleted').val() === false "
    f"&& ({AUTO_SHARE_ON} ? {share_create_auto} : {share_create_manual})"
)
share_owner_revoke = (
    "data.exists() === true && newData.child('status').val() === 'revoked' && newData.child('deleted').val() === true "
    "&& newData.child('revokedBy').val() === auth.uid && newData.child('revokedAt').val() === now "
    "&& newData.child('deletedAt').val() === now && newData.child('deletedBy').val() === auth.uid "
    "&& newData.child('forcedRevoke').val() !== true"
)
share_owner_reinvite = (
    "data.exists() === true && data.child('deleted').val() === true && newData.child('deleted').val() === false "
    "&& newData.child('forced').val() === false && newData.child('invitedBy').val() === auth.uid "
    f"&& ({AUTO_SHARE_ON} ? {share_create_auto} : {share_create_manual})"
)
pending_same = " && ".join(
    f"(newData.child('{f}').val() === data.child('{f}').val())"
    for f in ["changeStatus", "changeRequestedBy", "changeRequestedAt", "changeDecidedBy", "changeDecidedAt"]
) + " && " + " && ".join(
    f"(newData.child('pendingPerms').child('{f}').val() === data.child('pendingPerms').child('{f}').val())" for f in SHARE_PERMS_FIELDS
)
share_recipient_respond = (
    "auth.uid === $targetUid && data.exists() === true "
    "&& data.child('status').val() === 'pending_recipient' && data.child('adminApproved').val() === true "
    "&& data.child('deleted').val() === false && data.child('forced').val() !== true "
    "&& ("
    "(newData.child('status').val() === 'accepted' && newData.child('deleted').val() === false && newData.child('respondedAt').val() === now) "
    "|| (newData.child('status').val() === 'declined' && newData.child('deleted').val() === true && newData.child('respondedAt').val() === now && newData.child('deletedAt').val() === now && newData.child('deletedBy').val() === auth.uid) "
    ") "
    "&& newData.child('adminApproved').val() === true && newData.child('forced').val() === false "
    "&& newData.child('invitedBy').val() === data.child('invitedBy').val() "
    "&& " + perm_same + " "
    "&& " + pending_same
)
share_active_target = (
    "data.exists() === true && data.child('deleted').val() === false "
    "&& (data.child('status').val() === 'accepted' || data.child('status').val() === 'pending_recipient' || data.child('status').val() === 'pending_admin') "
    "&& newData.child('deleted').val() === false && newData.child('status').val() === data.child('status').val() "
    "&& newData.child('adminApproved').val() === data.child('adminApproved').val() && newData.child('forced').val() === data.child('forced').val() "
    "&& newData.child('invitedBy').val() === data.child('invitedBy').val() "
)
share_owner_perm_change = (
    share_active_target + " "
    "&& " + AUTO_SHARE_CHANGE_OFF + " "
    "&& " + perm_same + " "
    "&& newData.child('pendingPerms').exists() && newData.child('changeStatus').val() === 'pending_admin' "
    "&& newData.child('changeRequestedBy').val() === auth.uid && newData.child('changeRequestedAt').val() === now"
)
share_owner_perm_direct = (
    "data.exists() === true && data.child('deleted').val() === false "
    "&& (data.child('status').val() === 'accepted' || data.child('status').val() === 'pending_recipient') "
    "&& newData.child('deleted').val() === false && newData.child('status').val() === data.child('status').val() "
    "&& newData.child('adminApproved').val() === data.child('adminApproved').val() && newData.child('forced').val() === data.child('forced').val() "
    "&& newData.child('invitedBy').val() === data.child('invitedBy').val() "
    "&& " + AUTO_SHARE_CHANGE_ON + " "
    "&& newData.child('autoApprovedChange').val() === true"
)
share_write = (
    "newData.exists() && auth != null && ("
    + ADMIN + " "
    + "|| (" + ACTIVE + " && " + MAINT_OK + f" && {perm('shareNote')} && {NOTE_OWNER}.val() === auth.uid && ({share_owner_create} || {share_owner_revoke} || {share_owner_reinvite} || {share_owner_perm_change} || {share_owner_perm_direct})) "
    + "|| (" + ACTIVE + " && " + MAINT_OK + f" && ({share_recipient_respond})) "
    ")"
)
noteShares = {
    ".read": ADMIN,
    ".write": False,
    "$noteId": {
        # 소유자는 자기 노트의 공유 목록 전체를 읽을 수 있다(공유 관리 패널). 그 외에는 ADMIN 또는 대상자 본인($targetUid)만.
        ".read": "auth != null && (" + ADMIN + f" || ({NOTE_OWNER}.val() === auth.uid))",
        ".write": False,
        "$targetUid": {
            ".read": "auth != null && (auth.uid === $targetUid || " + ADMIN + f" || ({NOTE_OWNER}.val() === auth.uid))",
            ".write": share_write,
            ".validate": share_validate,
            **lit(SHARE_REQUIRED + SHARE_OPTIONAL + ["perms", "pendingPerms"]),
            "perms": {
                ".validate": perms_validate_expr("newData"),
                "view": {".validate": "newData.val() === true"},
                "edit": {".validate": "newData.isBoolean()"},
                "realtime": {".validate": "newData.isBoolean()"},
                "delete": {".validate": "newData.isBoolean()"},
                "$other": {".validate": False},
            },
            "pendingPerms": {
                ".validate": "newData.exists() && newData.hasChildren(['view','edit','realtime','delete']) && newData.child('view').val() === true",
                "view": {".validate": "newData.val() === true"},
                "edit": {".validate": "newData.isBoolean()"},
                "realtime": {".validate": "newData.isBoolean()"},
                "delete": {".validate": "newData.isBoolean()"},
                "$other": {".validate": False},
            },
            "$other": {".validate": False},
        },
    },
}

# ── userShareInbox (받은 공유 인덱스, noteShares 미러) ───────────────────────
# ⚠ 실제 RTDB 규칙에서 root 는 쓰기 "이전" 상태다. 초대는 noteShares + userShareInbox 를
#   한 번의 원자적 멀티패스 업데이트로 쓰므로, userShareInbox/$uid/$noteId 의 .write/.validate
#   안에서 root.child('noteShares') 를 읽으면 같은 업데이트의 noteShares 레코드가 아직 없어
#   미러 검증이 항상 실패한다(= doInvite PERMISSION_DENIED).
#   newData 는 업데이트가 반영된 결과이고 .parent() 로 위로 올라갈 수 있으므로
#   newData.parent() × 3 (= 업데이트 후 루트) 아래의 noteShares 를 읽는다.
INBOX_AFTER_ROOT = "newData.parent().parent().parent()"
INBOX_FIELDS = ["noteId", "ownerUid", "ownerEmail", "status", "adminApproved", "forced", "perms", "invitedBy", "createdAt", "updatedAt", "deleted"]

def _mirror(field):
    return (
        f"{INBOX_AFTER_ROOT}.child('noteShares').child($noteId).child($uid).child('{field}').val() === newData.child('{field}').val()"
    )

inbox_mirror = (
    f"{INBOX_AFTER_ROOT}.child('noteShares').child($noteId).child($uid).exists() "
    "&& " + _mirror("status") + " && " + _mirror("deleted") + " && " + _mirror("forced") + " && " + _mirror("adminApproved")
    + " && " + _mirror("createdAt") + " && " + _mirror("updatedAt")
    + " && " + " && ".join(
        f"{INBOX_AFTER_ROOT}.child('noteShares').child($noteId).child($uid).child('perms').child('{f}').val() === newData.child('perms').child('{f}').val()"
        for f in SHARE_PERMS_FIELDS
    )
)
inbox_validate = (
    "$uid.matches(/" + ID_RE + "/) && $noteId.matches(/" + ID_RE + "/) && newData.exists() "
    f"&& newData.hasChildren({js_arr(INBOX_FIELDS)}) "
    "&& newData.child('noteId').isString() && newData.child('noteId').val() === $noteId "
    "&& newData.child('ownerUid').isString() && newData.child('ownerUid').val().length <= 64 "
    "&& " + str_child("ownerEmail", 160) + " "
    "&& newData.child('status').isString() && (" + " || ".join(f"newData.child('status').val() === '{s}'" for s in SHARE_STATUS_ENUM) + ") "
    "&& newData.child('adminApproved').isBoolean() && newData.child('forced').isBoolean() && newData.child('deleted').isBoolean() "
    "&& " + perms_validate_expr("newData.child('perms')") + " "
    "&& newData.child('invitedBy').isString() && newData.child('invitedBy').val().length <= 64 "
    "&& newData.child('createdAt').isNumber() && newData.child('createdAt').val() > 0 "
    "&& newData.child('updatedAt').isNumber() && newData.child('updatedAt').val() === now "
    "&& " + inbox_mirror
)
inbox_write = (
    "newData.exists() && auth != null && ("
    + ADMIN + " "
    + "|| (" + ACTIVE + f" && ({NOTE_OWNER}.val() === auth.uid && {perm('shareNote')})) "
    + "|| (" + ACTIVE + " && auth.uid === $uid) "
    ") && " + inbox_mirror
)
userShareInbox = {
    ".read": ADMIN,
    ".write": False,
    "$uid": {
        ".read": "auth != null && (auth.uid === $uid || " + ADMIN + ")",
        ".write": False,
        "$noteId": {
            ".read": "auth != null && (auth.uid === $uid || " + ADMIN + ")",
            ".write": inbox_write,
            ".validate": inbox_validate,
            **lit(INBOX_FIELDS + ["perms"]),
            "perms": {
                ".validate": perms_validate_expr("newData"),
                "view": {".validate": "newData.val() === true"},
                "edit": {".validate": "newData.isBoolean()"},
                "realtime": {".validate": "newData.isBoolean()"},
                "delete": {".validate": "newData.isBoolean()"},
                "$other": {".validate": False},
            },
            "$other": {".validate": False},
        },
    },
}

# ── notes ────────────────────────────────────────────────────────────────────
NOTE_REQUIRED = ["ownerUid", "ownerEmail", "title", "sections", "revNumber", "createdAt", "updatedAt", "createdBy", "updatedBy", "deleted"]
NOTE_OPTIONAL = ["links", "deletedAt", "deletedBy", "previousOwnerUid", "transferredAt", "forcedOpen", "createdByAdmin", "locked", "lockReason", "lockedBy", "lockedAt", "publicSlug", "singleMode", "label", "tag"]
NOTE_LABEL_RE = r"^(none|indigo|emerald|amber|rose|sky)$"
NOTE_TAG_RE = r"^[^<>]{0,20}$"

SNIP_VALIDATE_MAIN = (
    "newData.exists() && newData.hasChildren(['title','deleted']) "
    "&& newData.child('title').isString() && newData.child('title').val().length <= 200 "
    "&& newData.child('deleted').isBoolean() "
    "&& (!newData.child('empty').exists() || newData.child('empty').val() === true) "
    "&& (!newData.child('revNumber').exists() || (newData.child('revNumber').isNumber() && newData.child('revNumber').val() >= 0 && newData.child('revNumber').val() % 1 === 0)) "
    "&& (!newData.child('ownerUid').exists() || (newData.child('ownerUid').isString() && newData.child('ownerUid').val().length <= 64)) "
    "&& (!newData.child('ownerEmail').exists() || (newData.child('ownerEmail').isString() && newData.child('ownerEmail').val().length <= 160)) "
    "&& (!newData.child('singleMode').exists() || newData.child('singleMode').isBoolean())"
)

# ── 외부 공개 링크(publicLinks) 게스트 접근 헬퍼 ──────────────────────────────
# (section_validate 보다 먼저 정의 — 게스트가 섹션을 소프트 삭제할 때 재사용)
NOTE_PUBLIC_SLUG = "root.child('notes').child($noteId).child('publicSlug')"


def gpl(field_name):
    return f"root.child('publicLinks').child({NOTE_PUBLIC_SLUG}.val()).child('{field_name}')"


GUEST_LINK_OK = (
    f"({NOTE_PUBLIC_SLUG}.isString() && {NOTE_PUBLIC_SLUG}.val() !== '' "
    f"&& {gpl('active')}.val() === true && {gpl('deleted')}.val() !== true && {gpl('noteId')}.val() === $noteId "
    f"&& (!{gpl('expiresAt')}.exists() || !{gpl('expiresAt')}.isNumber() || {gpl('expiresAt')}.val() === 0 || {gpl('expiresAt')}.val() > now))"
)
GUEST_PERM_EDIT = f"({gpl('perms')}.child('edit').val() === true)"
GUEST_PERM_REALTIME = f"({gpl('perms')}.child('realtime').val() === true)"
GUEST_LOCKED_OK = (
    "root.child('notes').child($noteId).child('locked').val() !== true "
    "&& root.child('settings').child('maintenanceMode').val() !== true"
)
GUEST_UID_RE = r"^guest_[A-Za-z0-9_-]{1,56}$"

section_validate = (
    "$sid.matches(/" + ID_RE + "/) && newData.exists() " 
    "&& newData.hasChildren(['id','heading','body','order','deleted']) "
    "&& newData.child('id').isString() && newData.child('id').val() === $sid "
    "&& newData.child('heading').isString() && newData.child('heading').val().length <= 200 "
    "&& newData.child('body').isString() && newData.child('body').val().length <= 20000 "
    "&& newData.child('order').isNumber() && newData.child('order').val() >= 0 && newData.child('order').val() <= 100000 && newData.child('order').val() % 1 === 0 "
    "&& newData.child('deleted').isBoolean() "
    "&& (!newData.child('deletedAt').exists() || (newData.child('deletedAt').isNumber() && newData.child('deletedAt').val() > 0)) "
    "&& (!newData.child('deletedBy').exists() || (newData.child('deletedBy').isString() && newData.child('deletedBy').val().length <= 64)) "
    "&& (newData.child('deleted').val() === false ? (!newData.child('deletedAt').exists() && !newData.child('deletedBy').exists()) "
    ": (newData.child('deletedAt').isNumber() && newData.child('deletedBy').isString() && ((data.exists() === true && data.child('deleted').val() === true) "
    "|| (auth != null && newData.child('deletedAt').val() === now && newData.child('deletedBy').val() === auth.uid) "
    # 게스트 공개 링크 편집: 통노트 전환 시 섹션 소프트 삭제(deletedBy 'guest') 허용
    f"|| (auth == null && newData.child('deletedAt').val() === now && newData.child('deletedBy').val() === 'guest' && {GUEST_LINK_OK} && {GUEST_PERM_EDIT} && {GUEST_LOCKED_OK}))))"
)

link_validate = (
    "$lid.matches(/" + ID_RE + "/) && newData.exists() "
    "&& newData.hasChildren(['id','label','url','order','deleted']) "
    "&& newData.child('id').isString() && newData.child('id').val() === $lid "
    "&& newData.child('label').isString() && newData.child('label').val().length <= 120 "
    "&& newData.child('url').isString() && newData.child('url').val().length <= 2048 && newData.child('url').val().matches(/^https?:\/\/[^\s]+$/) "
    "&& newData.child('order').isNumber() && newData.child('order').val() >= 0 && newData.child('order').val() <= 100000 && newData.child('order').val() % 1 === 0 "
    "&& newData.child('deleted').isBoolean() "
    "&& (!newData.child('deletedAt').exists() || (newData.child('deletedAt').isNumber() && newData.child('deletedAt').val() > 0)) "
    "&& (!newData.child('deletedBy').exists() || (newData.child('deletedBy').isString() && newData.child('deletedBy').val().length <= 64)) "
    "&& (newData.child('deleted').val() === false ? (!newData.child('deletedAt').exists() && !newData.child('deletedBy').exists()) "
    ": (newData.child('deletedAt').isNumber() && newData.child('deletedBy').isString() && ((data.exists() === true && data.child('deleted').val() === true) || (newData.child('deletedAt').val() === now && newData.child('deletedBy').val() === auth.uid))))"
)

note_validate = (
    "$noteId.matches(/" + ID_RE + "/) && newData.exists() "
    f"&& newData.hasChildren({js_arr(NOTE_REQUIRED)}) "
    "&& newData.child('ownerUid').isString() && newData.child('ownerUid').val().length <= 64 "
    "&& newData.child('ownerEmail').isString() && newData.child('ownerEmail').val().length <= 160 "
    "&& newData.child('title').isString() && newData.child('title').val().length <= 200 "
    "&& newData.child('sections').hasChildren() "
    "&& (!newData.child('links').exists() || newData.child('links').hasChildren()) "
    "&& newData.child('revNumber').isNumber() && newData.child('revNumber').val() >= 1 && newData.child('revNumber').val() % 1 === 0 "
    "&& newData.child('createdAt').isNumber() && newData.child('createdAt').val() > 0 "
    "&& newData.child('updatedAt').isNumber() && newData.child('updatedAt').val() === now "
    "&& newData.child('createdBy').isString() && newData.child('createdBy').val().length <= 64 "
    "&& newData.child('updatedBy').isString() && (auth != null ? newData.child('updatedBy').val() === auth.uid : newData.child('updatedBy').val() === 'guest') "
    "&& newData.child('deleted').isBoolean() "
    "&& (newData.child('deleted').val() === false ? (!newData.child('deletedAt').exists() && !newData.child('deletedBy').exists()) "
    ": (newData.child('deletedAt').isNumber() && newData.child('deletedBy').isString() && newData.child('deletedAt').val() > 0)) "
    "&& " + opt_str("previousOwnerUid", 64) + " && " + opt_ts("transferredAt")
    + " && " + opt_bool_true("forcedOpen") + " && " + opt_str("createdByAdmin", 64) + " "
    + "&& " + opt_bool("locked") + " && " + opt_str("lockReason", 200) + " && " + opt_str("lockedBy", 64) + " && " + opt_ts("lockedAt") + " "
    + "&& " + opt_bool("singleMode") + " "
    # 색상 라벨(열거형) + 짧은 태그(≤20자, 꺾쇠 금지) — 선택 필드
    + "&& (!newData.child('label').exists() || (newData.child('label').isString() && newData.child('label').val().matches(/" + NOTE_LABEL_RE + "/))) "
    + "&& " + opt_str("tag", 20) + " && (!newData.child('tag').exists() || newData.child('tag').val().matches(/" + NOTE_TAG_RE + "/)) "
    "&& (newData.child('locked').val() !== true || (newData.child('lockedBy').isString() && newData.child('lockedAt').isNumber() && newData.child('lockedAt').val() > 0)) "
    "&& (newData.child('locked').val() === true || (!newData.child('lockReason').exists() || newData.child('lockReason').isString())) "
    "&& (data.exists() === false || newData.child('forcedOpen').val() === data.child('forcedOpen').val() || (" + ADMIN + " && newData.child('forcedOpen').val() === true)) "
    "&& (data.exists() === true || newData.child('forcedOpen').val() !== true || " + ADMIN + ") "
    + "&& " + opt_str("publicSlug", 40) + " "
    "&& (data.exists() === true || " + ADMIN + " || !newData.child('publicSlug').exists() || newData.child('publicSlug').val() === '') "
    "&& (data.exists() === false || newData.child('publicSlug').val() === data.child('publicSlug').val() || " + ADMIN + ") "
    "&& (data.exists() === false || newData.child('locked').val() === data.child('locked').val() "
    "    || (" + ADMIN + " && (newData.child('locked').val() !== true || (newData.child('lockedBy').val() === auth.uid && newData.child('lockedAt').val() === now)))) "
    "&& (data.exists() === true || newData.child('locked').val() !== true) "
    "&& (data.exists() === false ? ("
    "newData.child('createdAt').val() === now && newData.child('createdBy').val() === auth.uid "
    "&& newData.child('revNumber').val() === 1 && newData.child('deleted').val() === false "
    "&& !newData.child('deletedAt').exists() && !newData.child('deletedBy').exists() "
    "&& !newData.child('previousOwnerUid').exists() && !newData.child('transferredAt').exists() "
    f"&& ({ADMIN} || newData.child('ownerUid').val() === auth.uid) "
    ") : ("
    "newData.child('createdAt').val() === data.child('createdAt').val() "
    "&& newData.child('createdBy').val() === data.child('createdBy').val() "
    "&& newData.child('revNumber').val() === data.child('revNumber').val() + 1 "
    f"&& ({ADMIN} || (newData.child('ownerUid').val() === data.child('ownerUid').val() && newData.child('ownerEmail').val() === data.child('ownerEmail').val())) "
    "&& (newData.child('forcedOpen').val() === data.child('forcedOpen').val()) "
    "&& (newData.child('createdByAdmin').val() === data.child('createdByAdmin').val()) "
    # 소유권 이전 메타(ADMIN 전용): ownerUid 가 바뀌면 previousOwnerUid/transferredAt 필수
    "&& (newData.child('ownerUid').val() === data.child('ownerUid').val() "
    "     || (" + ADMIN + " && newData.child('previousOwnerUid').val() === data.child('ownerUid').val() && newData.child('transferredAt').val() === now)) "
    # 삭제 상태 전이 — 소프트 삭제(false→true)는 소유자·권한자, 휴지통 복구(true→false)는 ADMIN 전용
    "&& (data.exists() === false || ((newData.child('deleted').val() === data.child('deleted').val()) "
    "     ? (newData.child('deleted').val() === false || (newData.child('deletedAt').val() === data.child('deletedAt').val() && newData.child('deletedBy').val() === data.child('deletedBy').val())) "
    "     : ((newData.child('deleted').val() === true && newData.child('deletedAt').val() === now && newData.child('deletedBy').val() === auth.uid) || (" + ADMIN + " && newData.child('deleted').val() === false)))) "
    "))"
)

note_write = (
    "newData.exists() && ("
    # 게스트 공개 링크 편집 (로그인 없음)
    "(auth == null && " + GUEST_LINK_OK + " && " + GUEST_PERM_EDIT + " && " + GUEST_LOCKED_OK + " && data.exists() === true "
    "  && data.child('deleted').val() !== true "
    "  && newData.child('deleted').val() === false "
    "  && newData.child('ownerUid').val() === data.child('ownerUid').val() && newData.child('ownerEmail').val() === data.child('ownerEmail').val() "
    "  && newData.child('createdAt').val() === data.child('createdAt').val() && newData.child('createdBy').val() === data.child('createdBy').val() "
    "  && newData.child('forcedOpen').val() === data.child('forcedOpen').val() "
    "  && newData.child('publicSlug').val() === data.child('publicSlug').val() "
    "  && newData.child('locked').val() === data.child('locked').val()) "
    "|| (auth != null && ("
    # 생성
    "(data.exists() === false && (" + ADMIN + " || (" + ACTIVE + " && " + MAINT_OK + f" && {can('createNote')} && newData.child('ownerUid').val() === auth.uid))) "
    "|| (data.exists() === true && ("
    + ADMIN
    + " || (data.child('locked').val() !== true && data.child('deleted').val() !== true && " + ACTIVE + " && " + MAINT_OK + " && data.child('ownerUid').val() === auth.uid && ("
    "    (data.child('deleted').val() === false && newData.child('deleted').val() === true && newData.child('deletedAt').val() === now && newData.child('deletedBy').val() === auth.uid && " + can("deleteOwnNote") + ") "
    "    || (newData.child('deleted').val() === data.child('deleted').val() && " + can("editOwnNote") + ")"
    "  )) "
    " || (data.child('locked').val() !== true && data.child('deleted').val() !== true && " + ACTIVE + " && " + MAINT_OK + f" && {SHARE_ACTIVE_ME} && newData.child('ownerUid').val() === data.child('ownerUid').val() && ("
    "    (newData.child('deleted').val() === data.child('deleted').val() && " + SHARE_PERM_EDIT + ") "
    "    || (data.child('deleted').val() === false && newData.child('deleted').val() === true && newData.child('deletedAt').val() === now && newData.child('deletedBy').val() === auth.uid && " + SHARE_PERM_DELETE + ")"
    "  ))"
    "))"
    "))"
    ")"
)

note_read = (
    ADMIN
    + " || (auth != null && root.child('notes').child($noteId).child('ownerUid').val() === auth.uid)"
    + f" || ({APPROVED} && {SHARE_ACTIVE_ME})"
    + f" || (auth == null && {GUEST_LINK_OK})"
)

notes = {
    ".read": ADMIN,
    ".write": False,
    "$noteId": {
        ".read": note_read,
        ".write": note_write,
        ".validate": note_validate,
        **lit(NOTE_REQUIRED + NOTE_OPTIONAL),
        "sections": {
            ".validate": "newData.exists() && newData.hasChildren()",
            "$sid": {
                ".validate": section_validate,
                **lit(["id", "heading", "body", "order", "deleted", "deletedAt", "deletedBy"]),
                "$other": {".validate": False},
            },
        },
        "links": {
            ".validate": "newData.exists() && newData.hasChildren()",
            "$lid": {
                ".validate": link_validate,
                **lit(["id", "label", "url", "order", "deleted", "deletedAt", "deletedBy"]),
                "$other": {".validate": False},
            },
        },
        "$other": {".validate": False},
    },
}

# ── noteHistory (ADMIN 전용 읽기 · append-only) ──────────────────────────────
HIST_REQUIRED = ["revNumber", "editType", "editorUid", "editorEmail", "editorRole", "createdAt", "summary", "before", "after"]
HIST_OPTIONAL = ["startedBy", "startedByEmail", "startedAt", "endedBy", "endedByEmail", "endedAt", "participants", "stoppedByAdmin", "stopReason", "stoppedBy", "stoppedAt"]
STOP_REASONS = ["normal_end", "admin_save_stop", "admin_discard_stop", "time_limit"]

participant_validate = (
    "$puid.matches(/" + ID_RE + "/) && newData.exists() "
    "&& newData.hasChildren(['email','role']) "
    "&& newData.child('email').isString() && newData.child('email').val().length <= 160 "
    "&& newData.child('role').isString() && (newData.child('role').val() === 'admin' || newData.child('role').val() === 'subadmin' || newData.child('role').val() === 'user' || newData.child('role').val() === 'guest') "
    "&& (!newData.child('joinedAt').exists() || newData.child('joinedAt').isNumber()) "
    "&& (!newData.child('lastEditAt').exists() || newData.child('lastEditAt').isNumber())"
)

history_validate = (
    "$noteId.matches(/" + ID_RE + "/) && $revId.matches(/" + ID_RE + "/) && newData.exists() "
    f"&& newData.hasChildren({js_arr(HIST_REQUIRED)}) "
    "&& newData.child('revNumber').isNumber() && newData.child('revNumber').val() >= 1 && newData.child('revNumber').val() % 1 === 0 "
    "&& newData.child('editType').isString() && (newData.child('editType').val() === 'normal' || newData.child('editType').val() === 'realtime') "
    "&& newData.child('editorUid').isString() && (auth != null ? newData.child('editorUid').val() === auth.uid : (newData.child('editorUid').val() === 'guest' && " + GUEST_LINK_OK + " && " + GUEST_PERM_EDIT + ")) "
    "&& " + str_child("editorEmail", 160) + " "
    "&& newData.child('editorRole').isString() && (auth != null ? (newData.child('editorRole').val() === 'admin' || newData.child('editorRole').val() === 'subadmin' || newData.child('editorRole').val() === 'user') : newData.child('editorRole').val() === 'guest') "
    "&& newData.child('createdAt').isNumber() && newData.child('createdAt').val() === now "
    "&& newData.child('summary').isString() && newData.child('summary').val().length <= 120 "
    "&& " + SNIP_VALIDATE_MAIN.replace("newData", "newData.child('before')") + " "
    "&& " + SNIP_VALIDATE_MAIN.replace("newData", "newData.child('after')") + " "
    "&& (newData.child('editType').val() !== 'realtime' || ((auth != null || (" + GUEST_LINK_OK + " && " + GUEST_PERM_REALTIME + ")) && ("
    "newData.child('startedBy').isString() && newData.child('startedBy').val().length >= 1 "
    "&& newData.child('startedByEmail').isString() && newData.child('startedByEmail').val().length <= 160 "
    "&& newData.child('startedAt').isNumber() && newData.child('startedAt').val() > 0 "
    "&& newData.child('endedBy').isString() && (auth != null ? newData.child('endedBy').val() === auth.uid : newData.child('endedBy').val() === 'guest') "
    "&& newData.child('endedByEmail').isString() && newData.child('endedByEmail').val().length <= 160 "
    "&& newData.child('endedAt').isNumber() && newData.child('endedAt').val() === now "
    "&& newData.child('participants').hasChildren() "
    "))) "
    "&& (newData.child('stoppedByAdmin').val() !== true || " + ADMIN + ") "
    "&& (!newData.child('stopReason').exists() || " + " || ".join(f"newData.child('stopReason').val() === '{s}'" for s in STOP_REASONS) + ") "
    "&& (newData.child('stopReason').val() !== 'admin_save_stop' && newData.child('stopReason').val() !== 'admin_discard_stop' || " + ADMIN + ") "
    "&& " + opt_str("startedBy", 64) + " && " + opt_str("startedByEmail", 160) + " && " + opt_ts("startedAt")
    + " && " + opt_str("endedBy", 64) + " && " + opt_str("endedByEmail", 160) + " && " + opt_ts("endedAt")
    + " && " + opt_str("stoppedBy", 64) + " && " + opt_ts("stoppedAt") + " && " + opt_bool_true("stoppedByAdmin")
)

history_write = (
    "newData.exists() && data.exists() === false && ("
    "(auth == null && " + GUEST_LINK_OK + " && " + GUEST_PERM_EDIT + " && " + GUEST_LOCKED_OK + " && newData.child('editorUid').val() === 'guest') "
    "|| (auth != null && ("
    + ADMIN
    + " || (" + ACTIVE + " && " + MAINT_OK + " && " + NOTE_OWNER.replace("ownerUid", "locked") + ".val() !== true && ("
    f"  ({NOTE_OWNER}.val() === auth.uid && ({can('editOwnNote')} || {can('deleteOwnNote')})) "
    f"  || ({SHARE_ACTIVE_ME} && ({SHARE_PERM_EDIT} || {SHARE_PERM_DELETE}))"
    "))))"
    ") "
    "&& newData.child('revNumber').val() === " + NOTE_OWNER.replace("ownerUid", "revNumber") + ".val()"
)

noteHistory = {
    ".read": ADMIN,
    ".write": False,
    "$noteId": {
        ".read": ADMIN,
        ".write": False,
        "$revId": {
            ".read": ADMIN,
            ".write": history_write,
            ".validate": history_validate,
            **lit(HIST_REQUIRED + HIST_OPTIONAL),
            "before": {".validate": SNIP_VALIDATE_MAIN},
            "after": {".validate": SNIP_VALIDATE_MAIN},
            "participants": {
                ".validate": "newData.exists() && newData.hasChildren()",
                "$puid": {
                    ".validate": participant_validate,
                    **lit(["email", "role", "joinedAt", "lastEditAt"]),
                    "$other": {".validate": False},
                },
            },
            "$other": {".validate": False},
        },
    },
}

# ── userNotes (소유 인덱스 — 소유권 이전 시에도 소프트 상태 변경) ─────────────
UN_FIELDS = ["active", "deleted", "updatedAt"]
UN_OPTIONAL = ["transferred", "transferredTo", "transferredFrom", "pinned"]

un_validate = (
    "$uid.matches(/" + ID_RE + "/) && $noteId.matches(/" + ID_RE + "/) && newData.exists() "
    "&& newData.hasChildren(['active','deleted','updatedAt']) "
    "&& newData.child('active').isBoolean() && newData.child('deleted').isBoolean() "
    "&& newData.child('updatedAt').isNumber() && newData.child('updatedAt').val() === now "
    "&& " + opt_bool("pinned") + " "
    "&& " + opt_bool_true("transferred") + " && " + opt_str("transferredTo", 64) + " && " + opt_str("transferredFrom", 64) + " "
    "&& (newData.child('active').val() !== true || newData.child('deleted').val() === false) "
    "&& (newData.child('deleted').val() !== true || (newData.child('active').val() === false && newData.child('updatedAt').isNumber())) "
    "&& (newData.child('transferred').val() !== true || (newData.child('active').val() === false && newData.child('deleted').val() === true && newData.child('transferredTo').isString()))"
)

un_write = (
    "newData.exists() && auth != null && ("
    # 소유자(자기 인덱스 최초 등록)
    "(auth.uid === $uid && data.exists() === false && newData.child('active').val() === true && newData.child('deleted').val() === false "
    + " && !newData.child('transferred').exists() && !newData.child('transferredTo').exists() && !newData.child('transferredFrom').exists() "
    + " && " + can_admin("createNote") + ") "
    # 소유자: 고정(pinned) 토글 등 개인 인덱스 갱신 — active/deleted 상태 변경 불가, transferred 메타 금지
    + "|| (auth.uid === $uid && data.exists() === true && data.child('active').val() === true && data.child('deleted').val() === false "
    + " && newData.child('active').val() === true && newData.child('deleted').val() === false "
    + " && " + ACTIVE + " && " + can("createNote") + " "
    + " && !newData.child('transferred').exists() && !newData.child('transferredTo').exists() && !newData.child('transferredFrom').exists())"
    # ADMIN: 소유권 이전/인덱스 복구 등
    "|| (" + ADMIN + " && newData.child('transferredFrom').val() !== $uid)"
    ")"
)
userNotes = {
    ".read": ADMIN,
    ".write": False,
    "$uid": {
        ".read": "auth != null && (auth.uid === $uid || " + ADMIN + ")",
        ".write": False,
        "$noteId": {
            ".read": "auth != null && (auth.uid === $uid || " + ADMIN + ")",
            ".write": un_write,
            ".validate": un_validate,
            **lit(UN_FIELDS + UN_OPTIONAL),
            "$other": {".validate": False},
        },
    },
}

# ── realtimeDrafts ───────────────────────────────────────────────────────────
RD_REQUIRED = ["active", "baseSnapshot", "baseRevNumber", "startedBy", "startedByEmail", "startedAt", "live", "liveUpdatedAt", "liveUpdatedBy", "participants"]
RD_OPTIONAL = ["endedBy", "endedByEmail", "endedAt", "stopReason", "stoppedBy", "stoppedAt", "stoppedByAdmin", "maxDurationMs", "expiresAt", "proofUid"]

# 실시간 협업은 '공유된 노트' 에서만 — 관리자 아닌 사용자가 세션을 새로 열거나 재활성화할 때는
# (1) 활성 상태(만료 전)인 공개 링크에 실시간 권한이 있거나, (2) 협업자 증명(proofUid)이 필요하다.
# proofUid 는 실제 noteShares/$noteId 에 accepted + not deleted + (forced || adminApproved) 로 존재해야 하며
# 클라이언트가 임의의 uid 로 위조할 수 없다. 관리자는 예외(ADMIN)다.
RD_PROOF_SHARE = "root.child('noteShares').child($noteId).child(newData.child('proofUid').val())"
RD_PROOF_OK = (
    "(" + ADMIN + " "
    f"|| ({GUEST_LINK_OK} && {GUEST_PERM_REALTIME}) "
    "|| (newData.child('proofUid').isString() "
    f"&& {RD_PROOF_SHARE}.child('status').val() === 'accepted' "
    f"&& {RD_PROOF_SHARE}.child('deleted').val() !== true "
    f"&& ({RD_PROOF_SHARE}.child('forced').val() === true || {RD_PROOF_SHARE}.child('adminApproved').val() === true)))"
)

rd_read = (
    ADMIN
    + " || (auth != null && " + APPROVED + f" && ({NOTE_OWNER}.val() === auth.uid || {SHARE_ACTIVE_ME}))"
    + f" || (auth == null && {GUEST_LINK_OK} && {GUEST_PERM_REALTIME})"
)
rd_write = (
    "newData.exists() && ("
    "(auth == null && " + GUEST_LINK_OK + " && " + GUEST_PERM_REALTIME + " && " + GUEST_LOCKED_OK + ") "
    "|| (auth != null && ("
    + ADMIN
    + " || (" + ACTIVE + " && " + MAINT_OK + " && " + NOTE_OWNER.replace("ownerUid", "locked") + ".val() !== true && "
    + f"{can('realtimeEdit')} && ({NOTE_OWNER}.val() === auth.uid || ({SHARE_ACTIVE_ME} && {SHARE_PERM_REALTIME} && {SHARE_PERM_EDIT}))"
    + ")))"
    ")"
)
rd_validate = (
    "$noteId.matches(/" + ID_RE + "/) && newData.exists() "
    f"&& newData.hasChildren({js_arr(RD_REQUIRED)}) "
    "&& newData.child('active').isBoolean() "
    "&& " + SNIP_VALIDATE_MAIN.replace("newData.child('before')", "newData.child('baseSnapshot')").replace("newData", "newData.child('baseSnapshot')") + " "
    "&& newData.child('baseSnapshot').child('revNumber').isNumber() "
    "&& newData.child('baseRevNumber').isNumber() && newData.child('baseRevNumber').val() >= 0 && newData.child('baseRevNumber').val() % 1 === 0 "
    "&& newData.child('baseRevNumber').val() === newData.child('baseSnapshot').child('revNumber').val() "
    "&& newData.child('startedBy').isString() && newData.child('startedBy').val().length >= 1 && newData.child('startedBy').val().length <= 64 "
    "&& " + str_child("startedByEmail", 160) + " "
    "&& newData.child('startedAt').isNumber() && newData.child('startedAt').val() > 0 "
    "&& " + SNIP_VALIDATE_MAIN.replace("newData", "newData.child('live')") + " "
    "&& newData.child('liveUpdatedAt').isNumber() && newData.child('liveUpdatedAt').val() > 0 "
    "&& newData.child('liveUpdatedBy').isString() && newData.child('liveUpdatedBy').val().length <= 64 "
    "&& newData.child('participants').hasChildren() "
    + "&& " + opt_str("endedBy", 64) + " && " + opt_str("endedByEmail", 160) + " && " + opt_ts("endedAt")
    + " && " + opt_str("stoppedBy", 64) + " && " + opt_ts("stoppedAt") + " && " + opt_bool_true("stoppedByAdmin") + " "
    "&& (!newData.child('maxDurationMs').exists() || (newData.child('maxDurationMs').isNumber() && newData.child('maxDurationMs').val() >= 0 && newData.child('maxDurationMs').val() <= 172800000 && newData.child('maxDurationMs').val() % 1 === 0)) "
    "&& (!newData.child('expiresAt').exists() || (newData.child('expiresAt').isNumber() && newData.child('expiresAt').val() >= 0)) "
    "&& (!newData.child('maxDurationMs').exists() || newData.child('maxDurationMs').val() <= 0 || (newData.child('expiresAt').isNumber() && newData.child('expiresAt').val() > newData.child('startedAt').val())) "
    "&& (!newData.child('stopReason').exists() || " + " || ".join(f"newData.child('stopReason').val() === '{s}'" for s in STOP_REASONS) + ") "
    "&& (newData.child('stoppedByAdmin').val() !== true || " + ADMIN + ") "
    "&& (newData.child('stopReason').val() !== 'admin_save_stop' && newData.child('stopReason').val() !== 'admin_discard_stop' || " + ADMIN + ") "
    "&& (!newData.child('proofUid').exists() || (newData.child('proofUid').isString() && newData.child('proofUid').val().length >= 1 && newData.child('proofUid').val().length <= 64)) "
    # 시작/재시작(active true & (신규 or 이전 비활성))
    "&& (newData.child('active').val() !== true || ("
    "  (data.exists() === false || data.child('active').val() === false) ? ("
    "     newData.child('startedBy').val() === (auth != null ? auth.uid : 'guest') && newData.child('startedAt').val() === now "
    "     && newData.child('liveUpdatedBy').val() === (auth != null ? auth.uid : 'guest') && newData.child('liveUpdatedAt').val() === now "
    "     && newData.child('baseRevNumber').val() === " + NOTE_OWNER.replace("ownerUid", "revNumber") + ".val() "
    "     && " + RD_PROOF_OK + " "
    "     && !newData.child('stopReason').exists() && !newData.child('stoppedBy').exists() && !newData.child('endedAt').exists() "
    "  ) : ("
    "     newData.child('startedBy').val() === data.child('startedBy').val() && newData.child('startedAt').val() === data.child('startedAt').val() "
    "     && newData.child('baseRevNumber').val() === data.child('baseRevNumber').val() "
    "     && newData.child('baseSnapshot').child('title').val() === data.child('baseSnapshot').child('title').val() "
    "     && newData.child('baseSnapshot').child('revNumber').val() === data.child('baseSnapshot').child('revNumber').val() "
    "     && newData.child('baseSnapshot').child('deleted').val() === data.child('baseSnapshot').child('deleted').val() "
    "     && newData.child('liveUpdatedBy').val() === (auth != null ? auth.uid : 'guest') && newData.child('liveUpdatedAt').val() === now "
    "     && !newData.child('stopReason').exists() && !newData.child('stoppedBy').exists() && !newData.child('endedAt').exists() "
    "  )"
    ")) "
    # 종료(active false): data.active === true 에서 전이
    "&& (newData.child('active').val() !== false || ("
    "  data.exists() === true && data.child('active').val() === true "
    "  && newData.child('stopReason').isString() "
    "  && newData.child('stoppedAt').val() === now && newData.child('stoppedBy').val() === (auth != null ? auth.uid : 'guest') "
    "  && newData.child('endedAt').val() === now && newData.child('endedBy').val() === (auth != null ? auth.uid : 'guest') "
    "  && newData.child('endedByEmail').isString() "
    "  && newData.child('startedBy').val() === data.child('startedBy').val() && newData.child('startedAt').val() === data.child('startedAt').val() "
    "  && newData.child('baseRevNumber').val() === data.child('baseRevNumber').val() "
    "  && newData.child('baseSnapshot').child('title').val() === data.child('baseSnapshot').child('title').val() "
    "  && newData.child('baseSnapshot').child('revNumber').val() === data.child('baseSnapshot').child('revNumber').val() "
    "  && newData.child('baseSnapshot').child('deleted').val() === data.child('baseSnapshot').child('deleted').val() "
    "))"
)

realtimeDrafts = {
    ".read": ADMIN,
    ".write": False,
    "$noteId": {
        ".read": rd_read,
        ".write": rd_write,
        ".validate": rd_validate,
        **lit(RD_REQUIRED + RD_OPTIONAL),
        "baseSnapshot": {".validate": SNIP_VALIDATE_MAIN},
        "live": {".validate": SNIP_VALIDATE_MAIN},
        "participants": {
            ".validate": "newData.exists() && newData.hasChildren()",
            "$puid": {
                ".validate": participant_validate,
                **lit(["email", "role", "joinedAt", "lastEditAt"]),
                "$other": {".validate": False},
            },
        },
        "$other": {".validate": False},
    },
}

# ── realtimePresence ─────────────────────────────────────────────────────────
rp_read = (
    ADMIN
    + " || (auth != null && " + APPROVED + f" && ({NOTE_OWNER}.val() === auth.uid || {SHARE_ACTIVE_ME}))"
    + f" || (auth == null && {GUEST_LINK_OK} && {GUEST_PERM_REALTIME})"
)
rp_write = (
    "newData.exists() && ("
    "(auth == null && " + GUEST_LINK_OK + " && " + GUEST_PERM_REALTIME + " && " + GUEST_LOCKED_OK + " && $uid.matches(/" + GUEST_UID_RE + "/)) "
    "|| (auth != null && ("
    + ADMIN + " "
    # ADMIN 은 어떤 $uid 자리의 presence 든 쓸 수 있다(권한·승인 상태·점검 모드·잠금 무관).
    "|| (auth.uid === $uid && (" + ACTIVE + " && " + MAINT_OK + " && " + NOTE_OWNER.replace("ownerUid", "locked") + ".val() !== true && "
    + f"({NOTE_OWNER}.val() === auth.uid || ({SHARE_ACTIVE_ME} && {SHARE_PERM_REALTIME} && {SHARE_PERM_EDIT}))"
    + "))"
    "))"
    ")"
)
rp_validate = (
    "$noteId.matches(/" + ID_RE + "/) && $uid.matches(/^(guest_[A-Za-z0-9_-]{1,56}|[A-Za-z0-9_-]{1,64})$/) && newData.exists() "
    "&& newData.hasChildren(['online','email','role','lastSeen']) "
    "&& newData.child('online').isBoolean() "
    "&& newData.child('email').isString() && newData.child('email').val().length <= 160 "
    "&& newData.child('role').isString() && (auth != null ? (newData.child('role').val() === 'admin' || newData.child('role').val() === 'subadmin' || newData.child('role').val() === 'user') : (newData.child('role').val() === 'guest' && $uid.matches(/" + GUEST_UID_RE + "/))) "
    "&& (!newData.child('displayName').exists() || (newData.child('displayName').isString() && newData.child('displayName').val().length <= 160)) "
    "&& newData.child('lastSeen').isNumber() && newData.child('lastSeen').val() === now"
)
realtimePresence = {
    ".read": ADMIN,
    ".write": False,
    "$noteId": {
        ".read": rp_read,
        ".write": False,
        "$uid": {
            ".read": rp_read,
            ".write": rp_write,
            ".validate": rp_validate,
            **lit(["online", "email", "role", "displayName", "lastSeen"]),
            "$other": {".validate": False},
        },
    },
}

# ── adminLogs (append-only) ──────────────────────────────────────────────────
LOG_FIELDS = ["event", "actorUid", "actorEmail", "actorRole", "ts", "detail", "deleted"]
LOG_OPTIONAL = ["targetUid", "targetEmail", "noteId", "reauthenticated", "selfApproved"]
ADMIN_LOG_EVENTS = [
    "note.create", "note.edit", "note.realtime_end", "note.delete", "note.restore", "note.force_open", "note.transfer_ownership",
    "share.request", "share.admin_approve", "share.admin_reject", "share.accept", "share.decline", "share.revoke",
    "share.force", "share.force_revoke", "share.perms_update",
    "signup.approve", "signup.reject", "signup.pending", "signup.autoapprove_toggle", "share.autoapprove_toggle",
    "permission.update", "perm.reauth_fail", "settings.update",
    "realtime.join", "realtime.force_stop",
    "moderation.timeout_set", "moderation.timeout_clear", "moderation.ban_set", "moderation.ban_clear",
    "ipban.ban_set", "ipban.ban_clear", "ipban.timeout_set", "ipban.timeout_clear",
    "note.lock", "note.unlock", "note.kill_switch", "user.limit_override", "user.memo_update",
    "maintenance.toggle", "admin.export_accounts_csv", "limit.request", "limit.approve", "limit.reject",
    "admin.bulk_limit_update", "admin.bulk_rt_limit_update",
    "share.perm_change_request", "share.perm_change_approve", "share.perm_change_reject", "share.perm_change_auto", "publiclink.create", "publiclink.update", "publiclink.revoke", "signup.admin_self_approve",
    "admin.reauth_fail", "admin.export_json", "admin.export_access_csv", "admin.export_logs_csv",
    "admin.bulk_lock", "admin.bulk_unlock", "admin.bulk_trash", "admin.bulk_restore",
]
ADMIN_ONLY_LOG_EVENTS = [
    "share.admin_approve", "share.admin_reject", "share.force", "share.force_revoke", "share.perms_update",
    "signup.autoapprove_toggle", "share.autoapprove_toggle",
    "permission.update", "perm.reauth_fail", "settings.update", "realtime.force_stop",
    "note.force_open", "note.transfer_ownership",
    "ipban.ban_set", "ipban.ban_clear", "ipban.timeout_set", "ipban.timeout_clear",
    "note.lock", "note.unlock", "note.kill_switch", "user.limit_override", "user.memo_update",
    "maintenance.toggle", "admin.export_accounts_csv", "limit.approve", "limit.reject",
    "admin.bulk_limit_update", "admin.bulk_rt_limit_update",
    "share.perm_change_approve", "share.perm_change_reject", "publiclink.create", "publiclink.update", "publiclink.revoke", "signup.admin_self_approve",
    "admin.reauth_fail", "admin.export_json", "admin.export_access_csv", "admin.export_logs_csv",
    "admin.bulk_lock", "admin.bulk_unlock", "admin.bulk_trash", "admin.bulk_restore",
]

log_validate = (
    "$logId.matches(/" + ID_RE + "/) && newData.exists() "
    f"&& newData.hasChildren({js_arr(LOG_FIELDS)}) "
    "&& newData.child('event').isString() && (" + " || ".join(f"newData.child('event').val() === '{e}'" for e in ADMIN_LOG_EVENTS) + ") "
    "&& newData.child('actorUid').isString() && newData.child('actorUid').val() === auth.uid "
    "&& " + str_child("actorEmail", 160) + " "
    # actorRole 은 '신고한 역할' 이 아니라 auth.uid 의 실제 역할과 일치해야 한다 (감사 로그 역할 위조 차단)
    "&& newData.child('actorRole').isString() && ((" + ADMIN + " && newData.child('actorRole').val() === 'admin') || (" + ROLE_SUB + " && newData.child('actorRole').val() === 'subadmin') || (" + ROLE_USER + " && newData.child('actorRole').val() === 'user')) "
    "&& newData.child('ts').isNumber() && newData.child('ts').val() === now "
    "&& newData.child('detail').isString() && newData.child('detail').val().length <= 500 "
    "&& newData.child('deleted').isBoolean() && newData.child('deleted').val() === false "
    "&& " + opt_str("targetUid", 64) + " && " + opt_str("targetEmail", 160) + " && " + opt_str("noteId", 64)
    + " && " + opt_bool("reauthenticated") + " && " + opt_bool("selfApproved") + " "
    "&& (newData.child('selfApproved').val() !== true || (" + ADMIN + " && newData.child('actorUid').val() === newData.child('targetUid').val())) "
    "&& (" + " && ".join(f"newData.child('event').val() !== '{e}'" for e in ADMIN_ONLY_LOG_EVENTS) + " || " + ADMIN + ")"
)
log_write = (
    "newData.exists() && data.exists() === false && auth != null "
    "&& newData.child('actorUid').val() === auth.uid && newData.child('ts').val() === now "
    "&& newData.child('deleted').val() === false"
)
# 읽기 권한은 반드시 실제 역할(ROLE_SUB/ROLE_USER)까지 확인한다 — permissions.subadmin 만 보면
# 관리자가 부관리자에게 로그 열람 권한을 켠 순간 모든 승인된 일반 user 도 adminLogs 를 읽을 수 있다.
log_read = "auth != null && (" + ADMIN + f" || {can('viewAuditLogs')})"
adminLogs = {
    ".read": log_read,
    ".write": False,
    "$logId": {
        ".write": log_write,
        ".validate": log_validate,
        **lit(LOG_FIELDS + LOG_OPTIONAL),
        "$other": {".validate": False},
    },
}

# ── accessLogs (append-only) ─────────────────────────────────────────────────
ACCESS_FIELDS = ["event", "uid", "email", "role", "path", "ts", "screenW", "screenH", "aspect", "dpr", "ua", "ip", "deleted"]
ACCESS_OPTIONAL = ["noteId"]
ACCESS_EVENTS = ["auth.login", "auth.signup", "auth.logout", "page.open", "note.open", "realtime.start", "realtime.end", "admin.open"]
access_validate = (
    "$logId.matches(/" + ID_RE + "/) && newData.exists() "
    f"&& newData.hasChildren({js_arr(ACCESS_FIELDS)}) "
    "&& newData.child('event').isString() && (" + " || ".join(f"newData.child('event').val() === '{e}'" for e in ACCESS_EVENTS) + ") "
    "&& newData.child('uid').isString() && newData.child('uid').val() === auth.uid "
    "&& " + str_child("email", 160) + " "
    # role 은 auth.uid 의 실제 역할과 일치해야 한다 (접속 기록 역할 위조 차단)
    "&& newData.child('role').isString() && ((" + ADMIN + " && newData.child('role').val() === 'admin') || (" + ROLE_SUB + " && newData.child('role').val() === 'subadmin') || (" + ROLE_USER + " && newData.child('role').val() === 'user')) "
    "&& " + str_child("path", 200) + " "
    "&& newData.child('ts').isNumber() && newData.child('ts').val() === now "
    "&& " + int_child("screenW", 0, 20000) + " && " + int_child("screenH", 0, 20000) + " "
    "&& " + str_child("aspect", 16) + " "
    "&& newData.child('dpr').isNumber() && newData.child('dpr').val() >= 0 && newData.child('dpr').val() <= 10 "
    "&& " + str_child("ua", 512) + " && " + str_child("ip", 64) + " "
    "&& newData.child('deleted').isBoolean() && newData.child('deleted').val() === false "
    "&& " + opt_str("noteId", 64)
)
# (log_read 와 같은 이유로 실제 역할까지 확인)
access_read = "auth != null && (" + ADMIN + f" || {can('viewAccessLogs')})"
accessLogs = {
    ".read": access_read,
    ".write": False,
    "$logId": {
        ".write": (
            "newData.exists() && data.exists() === false && auth != null "
            "&& newData.child('uid').val() === auth.uid && newData.child('ts').val() === now && newData.child('deleted').val() === false"
        ),
        ".validate": access_validate,
        **lit(ACCESS_FIELDS + ACCESS_OPTIONAL),
        "$other": {".validate": False},
    },
}

# ── userModeration (UID 차단 · 타임아웃) ─────────────────────────────────────
MOD_FIELDS = [
    "banned", "banReason", "banBy", "banAt", "banUntil",
    "timeoutUntil", "timeoutReason", "timeoutBy", "timeoutAt",
    "updatedAt", "updatedBy",
]
MOD_OPTIONAL = ["releasedBy", "releasedAt", "maxNotesOverride", "adminMemo", "realtimeLimitsOverride"]
TIMEOUT_FIELDS = ["timeoutUntil", "timeoutReason", "timeoutBy", "timeoutAt"]
BAN_FIELDS = ["banned", "banReason", "banBy", "banAt", "banUntil"]

timeout_same = (
    "((data.exists() === false && newData.child('timeoutUntil').val() === 0 && newData.child('timeoutReason').val() === '' "
    "&& newData.child('timeoutBy').val() === '' && newData.child('timeoutAt').val() === 0) "
    "|| (data.exists() === true && "
    + " && ".join(f"newData.child('{f}').val() === data.child('{f}').val()" for f in TIMEOUT_FIELDS)
    + "))"
)
ban_same = (
    "((data.exists() === false && newData.child('banned').val() === false && newData.child('banReason').val() === '' "
    "&& newData.child('banBy').val() === '' && newData.child('banAt').val() === 0 && newData.child('banUntil').val() === 0) "
    "|| (data.exists() === true && "
    + " && ".join(f"newData.child('{f}').val() === data.child('{f}').val()" for f in BAN_FIELDS)
    + "))"
)
mod_write = (
    "newData.exists() && auth != null "
    "&& root.child('roles').child($uid).val() !== 'admin' "
    "&& (" + ADMIN + " "
    "|| (" + ACTIVE + " && root.child('roles').child($uid).val() !== 'subadmin' "
    "&& (" + perm("timeoutUser") + " || " + perm("banUser") + ")))"
)
RT_OVR_FIELDS = "['daily','weekly','monthly','sessionMinutes']"
rt_ovr_expr = (
    "newData.child('realtimeLimitsOverride').hasChildren(['daily','weekly','monthly','sessionMinutes']) "
    "&& newData.child('realtimeLimitsOverride').child('daily').isNumber() && newData.child('realtimeLimitsOverride').child('daily').val() >= -1 && newData.child('realtimeLimitsOverride').child('daily').val() <= 999 && newData.child('realtimeLimitsOverride').child('daily').val() % 1 === 0 "
    "&& newData.child('realtimeLimitsOverride').child('weekly').isNumber() && newData.child('realtimeLimitsOverride').child('weekly').val() >= -1 && newData.child('realtimeLimitsOverride').child('weekly').val() <= 999 && newData.child('realtimeLimitsOverride').child('weekly').val() % 1 === 0 "
    "&& newData.child('realtimeLimitsOverride').child('monthly').isNumber() && newData.child('realtimeLimitsOverride').child('monthly').val() >= -1 && newData.child('realtimeLimitsOverride').child('monthly').val() <= 999 && newData.child('realtimeLimitsOverride').child('monthly').val() % 1 === 0 "
    "&& newData.child('realtimeLimitsOverride').child('sessionMinutes').isNumber() && newData.child('realtimeLimitsOverride').child('sessionMinutes').val() >= -1 && newData.child('realtimeLimitsOverride').child('sessionMinutes').val() <= 480 && newData.child('realtimeLimitsOverride').child('sessionMinutes').val() % 1 === 0 "
    "&& (newData.child('realtimeLimitsOverride').child('sessionMinutes').val() === -1 || newData.child('realtimeLimitsOverride').child('sessionMinutes').val() >= 1)"
)
rt_ovr_same = " && ".join(
    f"newData.child('realtimeLimitsOverride').child('{f}').val() === data.child('realtimeLimitsOverride').child('{f}').val()" for f in ["daily", "weekly", "monthly", "sessionMinutes"]
)

mod_validate = (
    "$uid.matches(/" + ID_RE + "/) && newData.exists() "
    f"&& newData.hasChildren({js_arr(MOD_FIELDS)}) "
    "&& newData.child('banned').isBoolean() "
    "&& newData.child('banReason').isString() && newData.child('banReason').val().length <= 200 "
    "&& newData.child('banBy').isString() && newData.child('banBy').val().length <= 128 "
    "&& newData.child('banAt').isNumber() && newData.child('banAt').val() >= 0 "
    "&& newData.child('banUntil').isNumber() && newData.child('banUntil').val() >= 0 "
    "&& newData.child('timeoutUntil').isNumber() && newData.child('timeoutUntil').val() >= 0 && newData.child('timeoutUntil').val() <= 4102444800000 "
    "&& newData.child('timeoutReason').isString() && newData.child('timeoutReason').val().length <= 200 "
    "&& newData.child('timeoutBy').isString() && newData.child('timeoutBy').val().length <= 128 "
    "&& newData.child('timeoutAt').isNumber() && newData.child('timeoutAt').val() >= 0 "
    "&& newData.child('updatedAt').isNumber() && newData.child('updatedAt').val() === now "
    "&& newData.child('updatedBy').isString() && newData.child('updatedBy').val() === auth.uid "
    "&& " + opt_str("releasedBy", 64) + " && " + opt_ts("releasedAt") + " "
    "&& (!newData.child('maxNotesOverride').exists() || (newData.child('maxNotesOverride').isNumber() && newData.child('maxNotesOverride').val() >= -1 && newData.child('maxNotesOverride').val() <= 500 && newData.child('maxNotesOverride').val() % 1 === 0)) "
    "&& (!newData.child('adminMemo').exists() || (newData.child('adminMemo').isString() && newData.child('adminMemo').val().length <= 500)) "
    "&& (newData.child('maxNotesOverride').val() === data.child('maxNotesOverride').val() || " + ADMIN + ") "
    "&& (newData.child('adminMemo').val() === data.child('adminMemo').val() || " + ADMIN + ") "
    "&& (!newData.child('realtimeLimitsOverride').exists() || (" + rt_ovr_expr + ")) "
    "&& (newData.child('realtimeLimitsOverride').exists() === false || data.child('realtimeLimitsOverride').exists() === false ? (newData.child('realtimeLimitsOverride').exists() === data.child('realtimeLimitsOverride').exists() || " + ADMIN + ") : true) "
    "&& ((newData.child('realtimeLimitsOverride').exists() && data.child('realtimeLimitsOverride').exists()) ? (" + rt_ovr_same + " || " + ADMIN + ") : true) "
    "&& (newData.child('banned').val() === true ? (newData.child('banReason').val().length >= 1 && newData.child('banBy').val().length >= 1 && newData.child('banAt').val() > 0) : (newData.child('banReason').val() === '' && newData.child('banBy').val() === '' && newData.child('banAt').val() === 0 && newData.child('banUntil').val() === 0)) "
    "&& (newData.child('timeoutUntil').val() > 0 ? (newData.child('timeoutReason').val().length >= 1 && newData.child('timeoutBy').val().length >= 1 && newData.child('timeoutAt').val() > 0) : (newData.child('timeoutReason').val() === '' && newData.child('timeoutBy').val() === '' && newData.child('timeoutAt').val() === 0)) "
    "&& (newData.child('banned').val() !== true || (data.exists() === true && data.child('banned').val() === true) || newData.child('banBy').val() === auth.uid) "
    "&& (newData.child('timeoutUntil').val() <= 0 || (data.exists() === true && data.child('timeoutUntil').isNumber() && data.child('timeoutUntil').val() > 0) || newData.child('timeoutBy').val() === auth.uid) "
    "&& root.child('roles').child($uid).val() !== 'admin' "
    "&& (newData.child('releasedBy').val() === data.child('releasedBy').val() || (newData.child('releasedBy').isString() && newData.child('releasedBy').val() === auth.uid && newData.child('releasedAt').val() === now)) "
    "&& (" + timeout_same + " || " + ADMIN + " || " + perm("timeoutUser") + ") "
    "&& (" + ban_same + " || " + ADMIN + " || " + perm("banUser") + ")"
)
# 본인은 비밀 필드(adminMemo)를 제외한 제재 상태만 필드 단위로 읽을 수 있다.
# (userModeration/{uid} 통째 읽기는 ADMIN 전용 → adminMemo·타인 제재는 절대 비노출)
MOD_SELF_READ_FIELDS = ["banned", "banReason", "banUntil", "timeoutUntil", "timeoutReason", "maxNotesOverride", "realtimeLimitsOverride"]
userModeration = {
    ".read": ADMIN,
    ".write": False,
    "$uid": {
        ".read": ADMIN,
        ".write": mod_write,
        ".validate": mod_validate,
        **{f: {".read": "auth != null && (auth.uid === $uid || " + ADMIN + ")"} if f in MOD_SELF_READ_FIELDS else {}
           for f in MOD_FIELDS + MOD_OPTIONAL},
        "realtimeLimitsOverride": {
            ".read": "auth != null && (auth.uid === $uid || " + ADMIN + ")",
            ".validate": "newData.exists() && newData.hasChildren(['daily','weekly','monthly','sessionMinutes']) && " + rt_ovr_expr.replace("newData.child('realtimeLimitsOverride')", "newData"),
            "daily": {".validate": "newData.isNumber() && newData.val() >= -1 && newData.val() <= 999 && newData.val() % 1 === 0"},
            "weekly": {".validate": "newData.isNumber() && newData.val() >= -1 && newData.val() <= 999 && newData.val() % 1 === 0"},
            "monthly": {".validate": "newData.isNumber() && newData.val() >= -1 && newData.val() <= 999 && newData.val() % 1 === 0"},
            "sessionMinutes": {".validate": "newData.isNumber() && newData.val() >= -1 && newData.val() <= 480 && newData.val() % 1 === 0 && (newData.val() === -1 || newData.val() >= 1)"},
            "$other": {".validate": False},
        },
        "$other": {".validate": False},
    },
}

# ── ipBans (IP 차단 · 타임아웃 — ADMIN 전용) ─────────────────────────────────
IPBAN_FIELDS = [
    "ip", "family", "banned", "banReason", "banBy", "banAt", "banUntil",
    "timeoutUntil", "timeoutReason", "timeoutBy", "timeoutAt",
    "createdAt", "createdBy", "updatedAt", "updatedBy", "deleted",
]
IPBAN_OPTIONAL = ["releasedBy", "releasedAt"]

ipban_validate = (
    "$ipKey.matches(/" + IPKEY_RE + "/) && newData.exists() "
    f"&& newData.hasChildren({js_arr(IPBAN_FIELDS)}) "
    "&& newData.child('ip').isString() && newData.child('ip').val().length >= 3 && newData.child('ip').val().length <= 64 "
    "&& newData.child('family').isString() && (newData.child('family').val() === 'v4' || newData.child('family').val() === 'v6') "
    "&& newData.child('banned').isBoolean() "
    "&& newData.child('banReason').isString() && newData.child('banReason').val().length <= 200 "
    "&& newData.child('banBy').isString() && newData.child('banBy').val().length <= 128 "
    "&& newData.child('banAt').isNumber() && newData.child('banAt').val() >= 0 "
    "&& newData.child('banUntil').isNumber() && newData.child('banUntil').val() >= 0 "
    "&& newData.child('timeoutUntil').isNumber() && newData.child('timeoutUntil').val() >= 0 && newData.child('timeoutUntil').val() <= 4102444800000 "
    "&& newData.child('timeoutReason').isString() && newData.child('timeoutReason').val().length <= 200 "
    "&& newData.child('timeoutBy').isString() && newData.child('timeoutBy').val().length <= 128 "
    "&& newData.child('timeoutAt').isNumber() && newData.child('timeoutAt').val() >= 0 "
    "&& newData.child('createdAt').isNumber() && newData.child('createdAt').val() > 0 "
    "&& newData.child('createdBy').isString() && newData.child('createdBy').val().length >= 1 "
    "&& newData.child('updatedAt').isNumber() && newData.child('updatedAt').val() === now "
    "&& newData.child('updatedBy').isString() && newData.child('updatedBy').val() === auth.uid "
    "&& newData.child('deleted').isBoolean() "
    "&& " + opt_str("releasedBy", 64) + " && " + opt_ts("releasedAt") + " "
    "&& (!newData.child('maxNotesOverride').exists() || (newData.child('maxNotesOverride').isNumber() && newData.child('maxNotesOverride').val() >= -1 && newData.child('maxNotesOverride').val() <= 500 && newData.child('maxNotesOverride').val() % 1 === 0)) "
    "&& (!newData.child('adminMemo').exists() || (newData.child('adminMemo').isString() && newData.child('adminMemo').val().length <= 500)) "
    "&& (newData.child('maxNotesOverride').val() === data.child('maxNotesOverride').val() || " + ADMIN + ") "
    "&& (newData.child('adminMemo').val() === data.child('adminMemo').val() || " + ADMIN + ") "
    "&& (!newData.child('realtimeLimitsOverride').exists() || (" + rt_ovr_expr + ")) "
    "&& (newData.child('realtimeLimitsOverride').exists() === false || data.child('realtimeLimitsOverride').exists() === false ? (newData.child('realtimeLimitsOverride').exists() === data.child('realtimeLimitsOverride').exists() || " + ADMIN + ") : true) "
    "&& ((newData.child('realtimeLimitsOverride').exists() && data.child('realtimeLimitsOverride').exists()) ? (" + rt_ovr_same + " || " + ADMIN + ") : true) "
    "&& (newData.child('banned').val() === true ? (newData.child('banReason').val().length >= 1 && newData.child('banBy').val().length >= 1 && newData.child('banAt').val() > 0) : (newData.child('banReason').val() === '' && newData.child('banBy').val() === '' && newData.child('banAt').val() === 0 && newData.child('banUntil').val() === 0)) "
    "&& (newData.child('timeoutUntil').val() > 0 ? (newData.child('timeoutReason').val().length >= 1 && newData.child('timeoutBy').val().length >= 1 && newData.child('timeoutAt').val() > 0) : (newData.child('timeoutReason').val() === '' && newData.child('timeoutBy').val() === '' && newData.child('timeoutAt').val() === 0)) "
    # 해제 상태(deleted: true)는 차단·타임아웃 모두 비어 있어야 한다
    "&& (newData.child('deleted').val() !== true || (newData.child('banned').val() === false && newData.child('timeoutUntil').val() === 0)) "
    "&& (newData.child('deleted').val() !== true || (newData.child('releasedBy').isString() && newData.child('releasedAt').isNumber() && newData.child('releasedAt').val() > 0)) "
    "&& (newData.child('banned').val() !== true && newData.child('timeoutUntil').val() <= 0 ? true : newData.child('deleted').val() === false) "
    "&& (data.exists() === false ? ("
    "  newData.child('createdAt').val() === now && newData.child('createdBy').val() === auth.uid "
    "  && newData.child('deleted').val() === false && !newData.child('releasedBy').exists() && !newData.child('releasedAt').exists() "
    "  && (newData.child('banned').val() === true || newData.child('timeoutUntil').val() > 0) "
    ") : ("
    "  newData.child('createdAt').val() === data.child('createdAt').val() "
    "  && newData.child('createdBy').val() === data.child('createdBy').val() "
    "  && newData.child('ip').val() === data.child('ip').val() "
    "  && newData.child('family').val() === data.child('family').val() "
    # 새로 해제(deleted true) 되면 releasedBy/At = now/auth.uid
    "  && (newData.child('deleted').val() !== true || data.child('deleted').val() === true || (newData.child('releasedBy').val() === auth.uid && newData.child('releasedAt').val() === now)) "
    # 새로 차단/타임아웃 발급 시 발급자 = auth.uid
    "  && (newData.child('banned').val() !== true || (data.exists() === true && data.child('banned').val() === true) || newData.child('banBy').val() === auth.uid) "
    "  && (newData.child('timeoutUntil').val() <= 0 || (data.exists() === true && data.child('timeoutUntil').isNumber() && data.child('timeoutUntil').val() > 0) || newData.child('timeoutBy').val() === auth.uid) "
    "))"
)
ipBans = {
    ".read": ADMIN,
    ".write": False,
    "$ipKey": {
        ".read": True,
        ".write": "newData.exists() && " + ADMIN,
        ".validate": ipban_validate,
        **lit(IPBAN_FIELDS + IPBAN_OPTIONAL),
        "$other": {".validate": False},
    },
}

# ── limitRequests (노트 개수 상향 요청) ─────────────────────────────────────
LR_REQUIRED = ["uid", "email", "currentLimit", "requestedLimit", "reason", "status", "createdAt", "updatedAt", "deleted"]
LR_OPTIONAL = ["approvedLimit", "decidedBy", "decidedByEmail", "decidedAt", "adminNote"]
LR_RE = "root.child('limitRequests').child($reqId).child('uid')"
lr_read = "auth != null && (" + ADMIN + " || " + LR_RE + ".val() === auth.uid)"
lr_write = (
    "newData.exists() && auth != null && ("
    + ADMIN + " "
    + "|| (data.exists() === false && " + APPROVED + " && newData.child('uid').val() === auth.uid "
    "   && newData.child('status').val() === 'pending' && newData.child('deleted').val() === false "
    "   && newData.child('createdAt').val() === now) "
    + "|| (data.exists() === true && " + LR_RE + ".val() === auth.uid && data.child('status').val() === 'pending' "
    "   && newData.child('status').val() === 'cancelled' && newData.child('deleted').val() === true "
    "   && newData.child('deletedAt').val() === now && newData.child('deletedBy').val() === auth.uid) "
    ")"
)
lr_validate = (
    "$reqId.matches(/" + ID_RE + "/) && newData.exists() "
    f"&& newData.hasChildren({js_arr(LR_REQUIRED)}) "
    "&& newData.child('uid').isString() && newData.child('uid').val().length <= 64 "
    "&& newData.child('email').isString() && newData.child('email').val().length <= 160 "
    "&& newData.child('currentLimit').isNumber() && newData.child('currentLimit').val() >= 0 && newData.child('currentLimit').val() <= 500 && newData.child('currentLimit').val() % 1 === 0 "
    "&& newData.child('requestedLimit').isNumber() && newData.child('requestedLimit').val() >= 1 && newData.child('requestedLimit').val() <= 500 && newData.child('requestedLimit').val() % 1 === 0 "
    "&& newData.child('requestedLimit').val() > newData.child('currentLimit').val() "
    "&& newData.child('reason').isString() && newData.child('reason').val().length <= 300 "
    "&& newData.child('status').isString() && (newData.child('status').val() === 'pending' || newData.child('status').val() === 'approved' || newData.child('status').val() === 'rejected' || newData.child('status').val() === 'cancelled') "
    "&& newData.child('deleted').isBoolean() "
    "&& newData.child('createdAt').isNumber() && newData.child('createdAt').val() > 0 "
    "&& newData.child('updatedAt').isNumber() && newData.child('updatedAt').val() === now "
    "&& (!newData.child('approvedLimit').exists() || (newData.child('approvedLimit').isNumber() && newData.child('approvedLimit').val() >= 0 && newData.child('approvedLimit').val() <= 500 && newData.child('approvedLimit').val() % 1 === 0)) "
    "&& (!newData.child('decidedBy').exists() || (newData.child('decidedBy').isString() && newData.child('decidedBy').val().length <= 64)) "
    "&& (!newData.child('decidedByEmail').exists() || (newData.child('decidedByEmail').isString() && newData.child('decidedByEmail').val().length <= 160)) "
    "&& (!newData.child('decidedAt').exists() || (newData.child('decidedAt').isNumber() && newData.child('decidedAt').val() > 0)) "
    "&& (!newData.child('adminNote').exists() || (newData.child('adminNote').isString() && newData.child('adminNote').val().length <= 300)) "
    "&& (!newData.child('deletedAt').exists() || newData.child('deletedAt').isNumber()) "
    "&& (!newData.child('deletedBy').exists() || newData.child('deletedBy').isString()) "
    "&& (newData.child('status').val() !== 'approved' || (newData.child('approvedLimit').isNumber() && newData.child('decidedBy').isString() && newData.child('decidedAt').isNumber())) "
    "&& (newData.child('status').val() !== 'rejected' || (newData.child('deleted').val() === true && newData.child('decidedBy').isString() && newData.child('decidedAt').isNumber())) "
    "&& (newData.child('status').val() !== 'approved' || newData.child('deleted').val() === false) "
    "&& (newData.child('status').val() !== 'pending' || newData.child('deleted').val() === false) "
    "&& (newData.child('status').val() === 'approved' || newData.child('status').val() === 'rejected' || newData.child('status').val() === 'cancelled' || !newData.child('decidedBy').exists()) "
    "&& (data.exists() === false ? ("
    "  newData.child('createdAt').val() === now && newData.child('deleted').val() === false "
    f"  && ({ADMIN} || newData.child('uid').val() === auth.uid) "
    ") : ("
    "  newData.child('createdAt').val() === data.child('createdAt').val() "
    "  && newData.child('uid').val() === data.child('uid').val() "
    "  && newData.child('requestedLimit').val() === data.child('requestedLimit').val() "
    "  && newData.child('currentLimit').val() === data.child('currentLimit').val() "
    "  && newData.child('reason').val() === data.child('reason').val() "
    "  && (newData.child('status').val() === data.child('status').val() || " + ADMIN + ") "
    "  && (newData.child('status').val() !== data.child('status').val() && data.child('status').val() === 'pending' "
    "       ? (newData.child('decidedBy').val() === auth.uid && newData.child('decidedAt').val() === now) : true) "
    "  && (newData.child('deleted').val() !== true || data.child('deleted').val() === true || (newData.child('deletedAt').val() === now && newData.child('deletedBy').val() === auth.uid)) "
    "))"
)
limitRequests = {
    ".read": ADMIN,
    ".write": False,
    "$reqId": {
        ".read": lr_read,
        ".write": lr_write,
        ".validate": lr_validate,
        **lit(LR_REQUIRED + LR_OPTIONAL + ["deletedAt", "deletedBy"]),
        "$other": {".validate": False},
    },
}

# ── realtimeUsage (실시간 편집 세션 열기 횟수 — 일/주/월 쿼터) ─────────────────
RU_FIELDS = ["count", "updatedAt"]
PERIOD_KEY_RE = r"^(d_[0-9]{8}|w_[0-9]{4}W[0-9]{2}|m_[0-9]{6})$"
ru_validate = (
    "$uid.matches(/" + ID_RE + "/) && $periodKey.matches(/" + PERIOD_KEY_RE + "/) && newData.exists() "
    f"&& newData.hasChildren({js_arr(RU_FIELDS)}) "
    "&& newData.child('count').isNumber() && newData.child('count').val() >= 0 && newData.child('count').val() <= 100000 && newData.child('count').val() % 1 === 0 "
    "&& newData.child('updatedAt').isNumber() && newData.child('updatedAt').val() === now "
    "&& (data.exists() === false ? (newData.child('count').val() === 1 || " + ADMIN + ") "
    "   : (newData.child('count').val() === data.child('count').val() + 1 || " + ADMIN + "))"
)
ru_write = (
    "newData.exists() && auth != null && ("
    + ADMIN + f" || (auth.uid === $uid && {ACTIVE} && " + MAINT_OK + ")"
    ")"
)
realtimeUsage = {
    ".read": ADMIN,
    ".write": False,
    "$uid": {
        ".read": "auth != null && (auth.uid === $uid || " + ADMIN + ")",
        ".write": False,
        "$periodKey": {
            ".read": "auth != null && (auth.uid === $uid || " + ADMIN + ")",
            ".write": ru_write,
            ".validate": ru_validate,
            **lit(RU_FIELDS),
            "$other": {".validate": False},
        },
    },
}

# ── publicLinks (ADMIN 전용 외부 공개 링크 · 게스트 읽기/편집) ────────────────
PL_FIELDS = ["noteId", "slug", "perms", "active", "deleted", "expiresAt", "createdBy", "createdByEmail", "createdAt", "updatedAt"]
PL_SLUG_RE = r"^[A-Za-z0-9_-]{3,40}$"
pl_validate = (
    "$slug.matches(/" + PL_SLUG_RE + "/) && newData.exists() "
    f"&& newData.hasChildren({js_arr(PL_FIELDS)}) "
    "&& newData.child('slug').isString() && newData.child('slug').val() === $slug "
    "&& newData.child('noteId').isString() && newData.child('noteId').val().length <= 64 "
    "&& newData.child('perms').hasChildren(['view','edit','realtime']) "
    "&& newData.child('perms').child('view').val() === true "
    "&& newData.child('perms').child('edit').isBoolean() && newData.child('perms').child('realtime').isBoolean() "
    "&& (newData.child('perms').child('realtime').val() !== true || newData.child('perms').child('edit').val() === true) "
    "&& newData.child('active').isBoolean() && newData.child('deleted').isBoolean() "
    "&& newData.child('expiresAt').isNumber() && newData.child('expiresAt').val() >= 0 "
    "&& newData.child('createdBy').isString() && newData.child('createdBy').val().length <= 64 "
    "&& newData.child('createdByEmail').isString() && newData.child('createdByEmail').val().length <= 160 "
    "&& newData.child('createdAt').isNumber() && newData.child('createdAt').val() > 0 "
    "&& newData.child('updatedAt').isNumber() && newData.child('updatedAt').val() === now "
    "&& (newData.child('deleted').val() !== true || newData.child('active').val() === false) "
    "&& (data.exists() === false ? (newData.child('createdAt').val() === now) "
    "   : (newData.child('createdAt').val() === data.child('createdAt').val() && newData.child('createdBy').val() === data.child('createdBy').val() && newData.child('noteId').val() === data.child('noteId').val() && newData.child('slug').val() === data.child('slug').val()))"
)
publicLinks = {
    ".read": ADMIN,
    ".write": False,
    "$slug": {
        ".read": True,
        ".write": "newData.exists() && " + ADMIN,
        ".validate": pl_validate,
        **lit(PL_FIELDS + ["perms"]),
        "perms": {
            ".validate": "newData.exists() && newData.hasChildren(['view','edit','realtime']) && newData.child('view').val() === true && newData.child('edit').isBoolean() && newData.child('realtime').isBoolean() && (newData.child('realtime').val() !== true || newData.child('edit').val() === true)",
            "view": {".validate": "newData.val() === true"},
            "edit": {".validate": "newData.isBoolean()"},
            "realtime": {".validate": "newData.isBoolean()"},
            "$other": {".validate": False},
        },
        "$other": {".validate": False},
    },
}

# ── userLimitReqIndex (본인 한도 상향 요청 목록 인덱스 — write-once) ──────────
# ⚠ limitRequests 와 같은 멀티패스 업데이트로 쓰이므로 root(쓰기 이전) 가 아니라
#   newData.parent() × 3 (업데이트 후 루트) 에서 limitRequests 를 확인한다.
userLimitReqIndex = {
    ".read": ADMIN,
    ".write": False,
    "$uid": {
        ".read": "auth != null && (auth.uid === $uid || " + ADMIN + ")",
        ".write": False,
        "$reqId": {
            ".read": "auth != null && (auth.uid === $uid || " + ADMIN + ")",
            # ADMIN 은 누구의 한도 요청 인덱스든 쓸 수 있다. 일반 사용자는 본인 + 승인 상태만.
            # write-once(data.exists() === false)는 ADMIN 포함 모두 유지.
            ".write": (
                "newData.exists() && data.exists() === false && auth != null "
                "&& (" + ADMIN + " || (auth.uid === $uid && " + APPROVED + ")) "
                "&& newData.parent().parent().parent().child('limitRequests').child($reqId).child('uid').val() === $uid"
            ),
            ".validate": "newData.isBoolean() && newData.val() === true",
        },
    },
}

# ── root ─────────────────────────────────────────────────────────────────────
# ADMIN 은 루트 포함 어느 경로든 읽을 수 있다(권한 매트릭스·users 프로필·점검 모드·제재와 무관).
# 쓰기는 여전히 경로별 규칙으로만 허용한다(하드 삭제/덮어쓰기 방지 · 루트 .write 는 false 유지).
rules = {
    "rules": {
        ".read": ADMIN,
        ".write": False,
        "roles": roles,
        "permissions": permissions,
        "users": users,
        "userDirectory": userDirectory,
        "emailIndex": emailIndex,
        "signupPending": signupPending,
        "signupQueue": signupQueue,
        "settings": settings,
        "notes": notes,
        "noteHistory": noteHistory,
        "noteShares": noteShares,
        "userShareInbox": userShareInbox,
        "userNotes": userNotes,
        "realtimeDrafts": realtimeDrafts,
        "realtimePresence": realtimePresence,
        "realtimeUsage": realtimeUsage,
        "adminLogs": adminLogs,
        "accessLogs": accessLogs,
        "userModeration": userModeration,
        "limitRequests": limitRequests,
        "userLimitReqIndex": userLimitReqIndex,
        "publicLinks": publicLinks,
        "ipBans": ipBans,
        "$other": {".validate": False},
    }
}

if __name__ == "__main__":
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(rules, f, ensure_ascii=False, indent=2)
        f.write("\n")
    print("wrote", OUT)
