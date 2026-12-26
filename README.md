# 📝 Personal Note

개인 노트 웹 앱 — 여러 개의 노트에 **섹션 · 링크**를 정리하고, 이메일로 공유(관리자 승인제)하고, **실시간 협업 편집**을 하며, 모든 편집 기록을 **관리자만** 열람할 수 있는 Firebase 기반 웹 앱입니다.

- 로그인/회원가입: Firebase Auth (Email/Password) · 가입 승인제(관리자 승인 / 자동 승인 토글 / admin 첫 로그인 본인 승인)
- 스타일: `link.jjy0205.site` 팔레트 + **Liquid Glass 버튼** (`.btn-glass`, `.btn-glass-primary`, `.btn-glass-danger`, `.btn-glass-success`, `.btn-glass-quiet`)
- 데이터: Firebase Realtime Database + `database.rules.json` (규칙 단일 진실 소스, `scripts/build_rules.py` 로 생성)

## 화면

| 경로 | 설명 |
| --- | --- |
| `/` | 로그인 · 회원가입 · 워크스페이스 (내 노트 / 공유받은 노트 / 받은 공유 요청 / 휴지통) |
| `/admin/` | 관리자 패널 (**admin 역할 전용**, 2단 중첩 탭: Level 1 그룹 6개 → Level 2 하위 15탭) |
| `/share/?p={slug}` | 외부 공개 링크 게스트 페이지 (로그인 없이 보기/편집/실시간, 링크 권한·만료·해제 적용) |

## 주요 기능

- **노트**: 여러 노트(개수 한도 `settings/maxNotesPerUser`, 기본 10 · 관리자 예외), 섹션 추가/편집/순서(↑↓)/소프트 삭제·복구, 링크 추가/편집/순서/소프트 삭제·복구 (`http://`·`https://` 만 허용 — `javascript:` / `data:` 차단)
- **통노트(단일 본문) 모드**: `notes/{noteId}.singleMode` (기본 `false`). 편집기 툴바의 `통으로 쓰기 (섹션 해제)` ↔ `섹션으로 구분하기` 토글로 전환하며, 여러 섹션 본문을 첫 활성 섹션으로 합치고 나머지는 소프트 삭제한다(텍스트 보존). 뷰어·관리자 편집 기록 diff·`/share/` 게스트 페이지 모두 단일 본문을 깔끔하게 렌더링
- **로딩 안전장치**: `ensureProfile` 은 필수 프로필(`users`·`userDirectory`·`signupPending`/`signupQueue`)만 먼저 쓰고 `emailIndex`·`accessLogs` 는 분리 쓰기(실패해도 로딩을 막지 않음). 오류를 삼키지 않고 `#loadingError`(다시 시도/로그아웃)로 즉시 표시 + 6초 안전 타임아웃(관리자 패널 동일)
- **소프트 삭제 전용**: 노트·섹션·링크·공유·초대·실시간 초안 모두 `deleted:true`(+`deletedAt`,`deletedBy`)만 사용, 하드 삭제 없음 (규칙에서 `newData.exists()` 로 강제)
- **편집 기록 `noteHistory`**: **관리자만 읽기 가능**, append-only(수정·삭제 불가). 일반 저장은 매번 `revNumber+1` 과 before/after 스냅샷 전체 기록. 실시간 편집은 진행 중 기록을 쌓지 않고 종료 시 **정확히 1개**의 `editType:"realtime"` 기록(baseSnapshot=시작 전, after=종료 시점, 시작자/종료자/참여자/stopReason)을 남김
- **실시간 협업**: **공유된 노트에서만** 시작 가능 — 일반 사용자(user/subadmin)는 활성 수락 협업자(`accepted`, `deleted !== true`)가 있거나 활성 공개 링크에 `realtime` 권한이 있을 때만, 협업자 증명 `realtimeDrafts/{noteId}.proofUid`(규칙이 실제 `noteShares` accepted 를 검증, 위조 불가)로 시작/재활성화. 혼자 쓰는 노트는 버튼이 비활성 + 한국어 안내 표시, **관리자(admin)는 예외**로 어떤 노트든 proofUid 없이 열 수 있다. `실시간 편집 시작 / 종료 및 기록 저장`, 320ms 디바운스로 `realtimeDrafts/{noteId}/live` 동기화, `realtimePresence` 로 참여자 표시, 세션 시간 제한(`sessionMinutes`) 카운트다운·만료 시 자동 저장 종료, 일/주/월 사용량 쿼터(`realtimeUsage`), 관리자 강제 중지(저장 후 중지 / 저장 없이 중지), 관리자 실시간 보기(관찰)·직접 참여(공동 편집)
- **이메일 공유(요청→승인→수락)**: 소유자가 요청 → `pending_admin` → **관리자 승인**(권한 조정 가능) → `pending_recipient` → 상대 수락(`accepted`) → 공유 편집. 반려/거절/해제/재요청, 권한 변경(기본은 재승인 대기 `pendingPerms`/`changeStatus`, `autoApproveShareChanges` 토글 시 즉시 적용), `autoApproveShare` 토글
- **관리자 강제 공유/해제**: 어떤 노트든 즉시 `accepted + forced:true` 강제 공유, 언제든 강제 해제(`revoked + forcedRevoke`), **강제 공유 노트 개설**(소유자·공동 편집자 지정), **공유 전체 강제 해제(Kill Switch)**, **소유권 이전**(이전 소유자 유지/제거)
- **관리자 패널 2단 중첩 탭(15)**: Level 1 그룹 6개(📊 현황 → 📝 노트 → 🔗 공유 → 👥 사용자 → 🛡️ 제재 → ⚙️ 기록 · 설정) 아래에 Level 2 하위 탭이 펼쳐짐 (그룹별 마지막 하위 탭 기억, 그룹 배지 롤업: 노트=활성 세션 · 공유=승인 대기 · 사용자=한도 요청+가입 대기, `#tab=<tabId>` 딥링크 · `switchTab(tabId)` 호환). 하위 탭: 📊 개요 · 📝 전체 노트(검색/상세/편집/잠금/소유권 이전/전체 편집 기록 타임라인 before↔after diff) · 📡 실시간 세션 · ✅ 공유 승인 대기 · 🔗 공유 목록·강제 공유 · 🌍 외부 공개 링크 · 👥 회원·가입 승인 · 📈 한도 상향 요청 · 📊 전체 계정 표(정렬·검색·다중 선택 일괄 한도 편집·CSV(Excel) 내보내기·인라인 메모/한도 편집) · 🛡️ 권한 관리(재인증) · 🚫 UID 차단·타임아웃 · 🌐 IP 차단·타임아웃 · 📈 접속 기록 · 📋 운영 로그 · ⚙️ 시스템 설정
- **안전장치**: `roles/{uid}` 는 규칙상 `.write:false` (Firebase Console 전용), admin 계정 차단/타임아웃 불가(anti-lockout), `subadmin` 은 권한 매트릭스(`permissions`)로만 제한(노트·기록 읽기 불가), 점검 모드(읽기 전용), 권한 변경 시 비밀번호 재인증, `adminLogs`/`accessLogs` append-only 감사 기록(읽기는 **실제 부관리자 역할(`roles/{uid} === 'subadmin'`)과 `permissions.subadmin.viewAuditLogs`/`viewAccessLogs` 가 모두 켜졌을 때만** 허용 — 일반 user 는 권한 값과 무관하게 읽기 불가, 기록되는 `actorRole`/`role` 은 호출자의 실제 역할과 일치해야 함)
- **저작권 푸터**: `/` · `/admin/` · `/share/` 하단에 Holiday-Celebrate 와 동일한 한 줄 `© 2026 Jeong Jae Yun. All rights reserved.` (`footer.site-copyright`, 10px · opacity .5 · nowrap)
- **이메일 일치 검사**: `users`·`userDirectory`·`emailIndex`·`signupPending` 쓰기는 `auth.token.email` 과 대소문자 무시(`toLowerCase()`)로 비교
- **노트 작업성 기능 17종 (2026-12-25)**: ① 노트 검색(제목·섹션·본문·링크·태그) & 정렬(고정 우선/최근 수정순/생성순/제목순) ② 개인 고정 `userNotes/{uid}/{id}.pinned`(노트 편집 기록을 오염시키지 않음) ③ 색상 라벨(`notes.label` enum none/indigo/emerald/amber/rose/sky) + 짧은 태그(`notes.tag` ≤20자, 꺽쇠 금지) ④ `Ctrl/Cmd+S` 저장 · `Esc` 닫기/집중 모드 종료 ⑤ 편집기·뷰어 실시간 글자/단어/줄 카운터 ⑥ 노트 복제(`(복사본)`, 모드·라벨·태그·활성 섹션/링크 복사, `note.create` 기록) ⑦ `.md`/`.txt` 내보내기 + 클립보드 복사 ⑧ 전역 공지 배너(`settings/noticeBanner` + `noticeBannerEnabled`, `/` 와 `/share/` — 비로그인 게스트는 이 두 공지만 공개 읽기) ⑨ 관리자 접속 기록/운영 로그 CSV(UTF-8 BOM + `'` 수식 주입 무력화) ⑩ 관리자 전체 JSON 백업(비밀값 제외 스냅샷, 재인증) + 일괄 잠금/해제 ⑪ 빠른 노트 템플릿 6종(빈 노트·통노트·회의록·스터디 정리·체크리스트·아이디어 메모) ⑫ 뷰어 체크박스 `- [ ]` ↔ `- [x]` 클릭 토글(권한·잠금·읽기 전용 존중) ⑬ XSS-안전 마크다운 라이트 미리보기(이스케이프 후 규칙 적용) ⑭ 집중 읽기 모드 ⑮ 링크 일괄 복사/전체 열기(5개 이상 `confirm`) ⑯ 인쇄/PDF 뷰(`@media print`) ⑰ 휴지통(일반 사용자는 소프트 삭제만 — 복구는 관리자 전용, 관리자 일괄 복구는 한도 검사)
- **관리자 3종 (2026-12-25)**: ⑱ 개요 최근 7일 활동 차트(Inline SVG, Asia/Seoul 날짜, 외부 JS 0) ⑲ 빠른 복사 알약(UID·노트 ID·공개 링크) ⑳ 전체 노트 고급 필터(통노트/섹션·잠금·외부 링크·공유·강제 개설) + 일괄 잠금/해제·휴지통/복구
- **휴지통 복구 = 관리자 전용 · 내보내기 워터마크 (2026-12-26)**: 소프트 삭제(`deleted:false→true`)는 소유자·삭제 권한 공유 편집자가 계속 가능하지만, 휴지통 복구(`deleted:true→false`)는 `admin`만 가능(부관리자·일반 사용자·공유 편집자 불가 — `notes/$noteId` `.write`/`.validate` + UI). 휴지통 노트는 관리자 외에는 수정 불가. `.md`/`.txt` 내보내기·텍스트 복사·인쇄/PDF 맨 아래에는 **모든 사용자(관리자 포함)** 산출물에 `---` + `JJY Memo · © 2026 Jeong Jae Yun. All rights reserved.` 워터마크가 붙는다(저장 데이터에는 미기록). 내보내기·복사·인쇄 버튼은 확인 모달 없이 바로 실행되고, 워터마크는 항상 강제로 붙는다(체크박스·빼기 선택지 없음 — admin·subadmin·user·guest 모두 동일). 인쇄 워터마크는 `#viewerPrintWatermark` · `/share/` 게스트 `#svPrintWatermark` 모두 같은 문구
- **공유 모달 통합 (2026-12-26)**: 뷰어에 흩어져 있던 `공유 관리`·`.md 내보내기`·`.txt 내보내기`·`텍스트 복사`·`인쇄 / PDF` 버튼을 단일 **`공유`** 버튼(`#btnShareMenu`)으로 통합. 클릭하면 Liquid Glass 모달(`공유 · 내보내기`)이 열려 왼쪽 `공유`(이메일 초대·권한 체크·승인 안내·공유 목록/권한 변경/해제)와 오른쪽 `내보내기` 4종 옵션을 함께 제공한다. 내보내기 옵션을 누르면 즉시 실행 후 모달이 닫히며 워터마크는 그대로 강제로 붙는다(별도 확인 모달 없음). 공유받은 사용자에게는 `공유` 열을 숨기고 내보내기만 제공하며, Esc·배경 클릭·`#btnShareClose`로 닫힌다(공유 섹션은 모달 밖 `#shareSectionHome` 으로 복귀)
- **공유 요청 PERMISSION_DENIED 수정 (2026-12-26)**: 실제 RTDB 규칙에서 `root` 는 쓰기 **이전** 상태다(공식 규칙 언어 문서: "root — ... as it exists before the attempted operation"). 공유 요청(`doInvite`)은 `noteShares/{noteId}/{targetUid}` 와 `userShareInbox/{targetUid}/{noteId}` 를 **한 번의 원자적 멀티패스 `update()`** 로 쓰는데, `userShareInbox` 의 미러 검증(`inbox_mirror`)이 `root.child('noteShares')…` 를 읽어 같은 업데이트의 형제 쓰기가 보이지 않아 항상 `PERMISSION_DENIED` 였다 → 미러 검증을 업데이트 후 스냅샷인 `newData.parent().parent().parent().child('noteShares')…` 로 바꿔 해결(모든 공유 쓰기: 초대·승인·거절·수락·거절·해제·재요청·강제 공유). 같은 이유로 `userLimitReqIndex` 의 `limitRequests` 확인도 `newData.parent()…` 로 수정. 재요청(해제/거절 뒤 다시 요청)이 이전 `respondedAt`·권한변경 요청·강제공유 표식 때문에 막히던 것과, 권한 변경 요청이 대기 중인 공유의 해제가 `changeRequestedAt === now` 강제로 막히던 것도 함께 수정(규칙은 여전히 엄격: 미러 불일치·단독 inbox 쓰기·위조 재요청은 거부). 로컬 규칙 엔진(`scripts/rule_engine.js`)과 목(`scripts/mock_firebase.js`)도 실제 RTDB 처럼 before-root 와 after-`newData`(멀티패스 업데이트 전체 반영 + `parent()` 지원)를 구분하도록 고쳤고, `scripts/check_rules.js` 에 `multipath` 그룹을 추가했다
- **ADMIN 전권 우회 (2026-12-26)**: Jaeyun 요청 — “Admin 의 permission 은 console 에서 false 여도 그냥 뚫을 수 있게 해줘. Admin 은 rules 에서 모든 곳에 접근할 수 있게 해줘.” `roles/{uid} === 'admin'` 인 계정은 `permissions` 매트릭스가 전부 false 거나 아예 없어도, `users/{uid}` 프로필이 없거나 approved 가 아니어도, `settings/maintenanceMode: true` 점검 모드 중이어도, 본인 `userModeration` 에 차단·타임아웃 기록이 있어도 규칙의 모든 읽기/쓰기를 통과한다. 루트 `.read` 를 ADMIN 으로 열어 어느 경로든 읽을 수 있고, 빠져 있던 `emailIndex`(타인 이메일 인덱스 생성·갱신) · `userLimitReqIndex`(타인 인덱스) · `limitRequests` create(타인 uid 대신 생성) · `realtimePresence`(타인 `$uid` 자리) 쓰기에도 ADMIN 우회를 추가했다. 불변식은 그대로 엄격하다: 하드 삭제 금지(`newData.exists()`), 모든 `.validate` 형식 검증(제목 200자 · `revNumber+1` · 소유권 이전 메타 · `permissions.admin` 전부 true 등), `roles` 는 Console 전용(`.write:false`), `adminLogs`/`accessLogs` append-only + actor=본인, admin 계정 차단·타임아웃 불가. 클라이언트도 `applyGate()` 에서 ADMIN 역할은 프로필 status(pending/rejected)와 무관하게 워크스페이스로 통과한다. `scripts/check_rules.js` 에 `adminbypass` 그룹(적대적 루트: permissions 없음/전부 false + `users/{admin}` 없음 + 점검 모드 + admin 차단·타임아웃에서 ADMIN 전 경로 읽기·쓰기 + 규칙 트리 전수 스윕 + 비관리자 거부 유지)을, `scripts/ui_smoke.py` 에 같은 환경의 UI 스모크(`adminbypass`)를 추가했다
- **관리자 비밀번호 재인증 게이트**: 권한 관리 저장 · 일괄 잠금/해제 · 일괄 휴지통/복구 · 전체 JSON 백업 · 소유권 이전 · Kill Switch · 강제 공유 해제 · 외부 공개 링크 해제 · 점검 모드 전환 · 전역 공지 배너 저장 모두 모달에서 어떤 작업인지 밝히고 `reauthenticateWithCredential` 로 확인한다. 실패 시 `admin.reauth_fail`(권한 관리는 `perm.reauth_fail`) 로그, 비밀번호는 확인 직후 버리고 어디에도 로그/저장하지 않는다

## 파일 구조

```
index.html               워크스페이스
admin/index.html         관리자 패널
share/index.html         외부 공개 링크 게스트 페이지
css/base.css             팔레트 + Liquid Glass 버튼 + 공통 컴포넌트
css/app.css              워크스페이스/뷰어/편집기/모달
css/admin.css            관리자 패널
js/firebase-config.js    ← Firebase 구성 붙여넣는 곳
js/common.js             공통 유틸 (설정 감지, 권한, 모더레이션, 로그, 포맷)
js/app.js                워크스페이스 로직
admin/admin.js           관리자 패널 로직
js/share.js              게스트 페이지 로직
database.rules.json      RTDB 보안 규칙 (build_rules.py 로 생성)
scripts/build_rules.py   규칙 생성기
scripts/rule_engine.js   RTDB 규칙 평가 엔진(테스트용, 실제 규칙 파일 그대로 평가)
scripts/mock_firebase.js 로컬 목 Firebase SDK (127.0.0.1 전용 · 실제 DB 접근 0)
scripts/check_rules.js   규칙 정적 린트 + 역할별 권한 매트릭스/권한상승/하드삭제 검증
scripts/ui_smoke.py      Playwright UI 스모크 (역할별 전체 흐름 + 스크린샷)
```

## Firebase Console 설정 체크리스트

1. **Realtime Database** 생성 후 **규칙** 탭에 `database.rules.json` 전체를 붙여넣고 게시.
2. **Authentication → Sign-in method → Email/Password** 사용 설정.
3. **역할 지정은 Console 데이터 탭에서만** (규칙상 클라이언트 쓰기 불가):
   - 관리자: `roles/{uid}: "admin"`
   - 부관리자(선택): `roles/{uid}: "subadmin"`
   - 일반 사용자: 항목 없음 또는 `"user"`
   - 완전 초기화 시: `permissions` 노드를 만들고,
     ```json
     {
       "admin": { "createNote": true, "editOwnNote": true, "deleteOwnNote": true, "shareNote": true, "realtimeEdit": true, "approveSignup": true, "viewAccessLogs": true, "viewAuditLogs": true, "timeoutUser": true, "banUser": true },
       "subadmin": { "createNote": true, "editOwnNote": true, "deleteOwnNote": true, "shareNote": true, "realtimeEdit": true, "approveSignup": false, "viewAccessLogs": false, "viewAuditLogs": false, "timeoutUser": false, "banUser": false },
       "user": { "createNote": true, "editOwnNote": true, "deleteOwnNote": true, "shareNote": true, "realtimeEdit": true, "approveSignup": false, "viewAccessLogs": false, "viewAuditLogs": false, "timeoutUser": false, "banUser": false }
     }
     ```
     (또는 관리자 패널 → 🛡️ 권한 관리 → “기본 권한 불러오기” → 저장)
4. **`js/firebase-config.js`** 에 Console의 Firebase 구성 스니펫을 붙여넣기. 아래 둘 다 자동 인식:
   - `window.NOTE_FIREBASE_CONFIG = { ... };`
   - `const firebaseConfig = { ... };` (원본 스니펫 그대로)
5. (선택) `settings` 기본값 — 관리자 패널 ⚙️ 시스템 설정에서 저장하거나 Console 에서:
   ```json
   { "maxNotesPerUser": 10, "autoApproveSignup": false, "autoApproveShare": false, "autoApproveShareChanges": false,
     "maintenanceMode": false, "maintenanceMessage": "",
     "realtimeLimits": { "daily": 20, "weekly": 60, "monthly": 200, "sessionMinutes": 30 } }
   ```
6. **호스팅**: GitHub Pages 루트(+`/admin/`, `/share/`). 외부 공개 링크 URL 은 `https://<호스트>/share/?p=<slug>` 형태.

## 테스트 (실제 DB 접근 없음 · 127.0.0.1 로컬 목)

```bash
# 규칙 검증 (database.rules.json 정적 린트 + 역할별 매트릭스)
node scripts/check_rules.js

# UI 스모크 (Playwright · 목 Firebase 가 실제 database.rules.json 을 그대로 평가)
python3 scripts/ui_smoke.py
```
