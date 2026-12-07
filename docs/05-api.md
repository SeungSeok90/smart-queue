# 05. API 설계

기본 경로는 `/api`이며 JSON을 사용합니다. 상세 스키마는 [openapi.yaml](openapi.yaml)에 있습니다.

## 1. 공통 응답 형식

```json
// 성공
{ "success": true, "data": { ... } }

// 실패
{ "success": false, "error": { "code": "DUPLICATE_ACTIVE", "message": "이미 대기 중인 번호입니다." } }
```

- `code`는 프로그램이 판단할 때 쓰는 고정 문자열이고, `message`는 화면에 보여줄 한국어 안내입니다.
- 실패 응답에는 개인정보, API Key, Stack Trace, SQL 오류 원문을 **넣지 않습니다**. 서버 로그에는 요청 ID와 함께 남깁니다.
- 모든 응답에 `X-Request-Id` 헤더를 붙입니다.

## 2. 오류 코드

| HTTP | code                   | 상황                                                |
| ---- | ---------------------- | --------------------------------------------------- |
| 400  | VALIDATION_ERROR       | 입력 형식 오류                                      |
| 400  | INVALID_PHONE          | 010으로 시작하는 11자리가 아님                      |
| 400  | CONSENT_REQUIRED       | 개인정보 동의 안 함                                 |
| 401  | UNAUTHENTICATED        | 로그인 필요, 세션 만료                              |
| 403  | FORBIDDEN              | 권한 없음                                           |
| 403  | CSRF_INVALID           | CSRF 토큰 오류                                      |
| 404  | NOT_FOUND              | 대상 없음 (토큰 오류도 같은 응답)                   |
| 409  | DUPLICATE_ACTIVE       | 활성 중복 등록                                      |
| 409  | REREGISTER_NOT_ALLOWED | 재등록 불가 정책                                    |
| 409  | QUEUE_FULL             | 최대 대기 인원 초과                                 |
| 409  | REGISTRATION_CLOSED    | 등록 일시중지, 운영 기간 외, 종료되었거나 이전 행사 |
| 409  | ACTIVE_CALL_EXISTS     | 호출·이용 중인 사람이 있음                          |
| 409  | QUEUE_EMPTY            | 대기자 없음                                         |
| 409  | INVALID_TRANSITION     | 허용되지 않은 상태 변경                             |
| 409  | STALE_STATE            | 화면에서 본 상태가 이미 바뀜 (version 불일치)       |
| 409  | RECALL_LIMIT           | 재호출 상한 초과                                    |
| 423  | ACCOUNT_LOCKED         | 로그인 실패로 잠김                                  |
| 429  | RATE_LIMITED           | 요청 제한                                           |
| 500  | INTERNAL_ERROR         | 서버 오류                                           |

## 3. Public API (로그인 불필요)

`:eventId`에는 내부 id가 아닌 **events.public_id**를 사용합니다.

| 메서드 | 경로                                 | 설명                                                                                      | 요청 제한 [임시값]               |
| ------ | ------------------------------------ | ----------------------------------------------------------------------------------------- | -------------------------------- |
| GET    | /api/public/events/:eventId          | 행사명, 부스명, 로고, 컬러, 안내문, 동의서 본문·버전, 등록 가능 여부                      | IP당 60회/분                     |
| GET    | /api/public/events/:eventId/status   | 대기 인원, 예상 대기시간, 현재 호출·이용 번호, 등록 가능 여부와 불가 사유(`closedReason`) | IP당 120회/분                    |
| POST   | /api/public/events/:eventId/register | 등록                                                                                      | 번호당 5회/10분, IP당 60회/분    |
| GET    | /api/public/queue/:token             | 내 대기현황                                                                               | IP당 120회/분, 404가 많으면 차단 |
| POST   | /api/public/queue/:token/cancel      | 대기 중 취소                                                                              | IP당 10회/분                     |

### 등록 요청과 응답

```json
POST /api/public/events/Ab3.../register
{
  "phone": "010-1234-5678",
  "consentAgreed": true,
  "consentVersion": "2026-12-v1",
  "source": "KIOSK",
  "clientRequestId": "3f0c…(UUID v4)"
}

// MOBILE 응답
{ "success": true, "data": { "ticketNumber": 27, "queueToken": "q8Kx…22자" } }
// KIOSK 응답 (토큰 없음)
{ "success": true, "data": { "ticketNumber": 27 } }
```

- `source`는 KIOSK 또는 MOBILE만 받습니다. ADMIN 등록은 관리자 API에서만 가능합니다.
- 장비 토큰(D-7)이 승인되기 전까지는 `source`가 클라이언트가 보낸 값 그대로 기록되므로, 출처 통계는 참고용입니다.
- 같은 `clientRequestId`로 다시 요청하면 처음 결과를 그대로 돌려줍니다. 네트워크가 끊겨 재시도할 때 중복 등록을 막기 위해서입니다.
- **IP 기준 제한은 넉넉하게 설정합니다.** 행사장 Wi-Fi에서는 모든 기기가 같은 IP를 쓰기 때문입니다.

### 대기현황 응답

```json
{
  "success": true,
  "data": {
    "event": {
      "name": "…",
      "boothName": "…",
      "logoUrl": "…",
      "primaryColor": "#1D4ED8",
      "noticeText": "…"
    },
    "entry": {
      "ticketNumber": 27,
      "status": "WAITING",
      "registeredAt": "2026-12-10T05:12:00.000Z",
      "aheadCount": 4,
      "estimatedWaitMinutes": 20,
      "cancellable": true
    },
    "now": { "callingTicket": 22, "inProgressTicket": null },
    "serverTime": "…"
  }
}
```

전화번호는 응답에 포함하지 않습니다. 모든 응답에 `Cache-Control: no-store`, `X-Robots-Tag: noindex`를 붙입니다.

### Phase 3 구현 메모

- 요청 제한 실제값: 조회 IP당 300회/분, 등록 IP당 120회/분, 같은 번호 10분 5회 (행사장 공용 IP를 고려해 문서 초안보다 IP 한도를 높임). 같은 `clientRequestId` 재전송은 번호 한도에서 1회로 계산
- 준비 중(DRAFT)이거나 없는 행사: 404. 종료(CLOSED)된 행사: 정보 조회는 200(`status: "CLOSED"`), 등록은 409 `REGISTRATION_CLOSED`
- 화면을 연 뒤 동의서 버전이 바뀌면 등록 시 400(새로고침 안내)
- 등록 시 같은 트랜잭션에서 `consent_logs`, `queue_histories(REGISTER)`, `message_outbox(REGISTERED, PENDING)`을 기록 (실제 발송은 Phase 6)

## 4. Authentication API

| 메서드 | 경로             | 설명                                                                          |
| ------ | ---------------- | ----------------------------------------------------------------------------- |
| POST   | /api/auth/login  | `{username, password}`. 성공하면 세션 쿠키를 발급하고 응답에 csrfToken을 담음 |
| POST   | /api/auth/logout | 세션 삭제                                                                     |
| GET    | /api/auth/me     | 현재 관리자 정보, 역할, csrfToken                                             |

## 5. Admin API (세션 + CSRF 필요)

| 메서드         | 경로                                   | 권한              | 설명                                                      |
| -------------- | -------------------------------------- | ----------------- | --------------------------------------------------------- |
| GET            | /api/admin/dashboard                   | OP                | 통계, 현재 호출·이용자                                    |
| GET            | /api/admin/queue                       | OP                | 목록. `?status=&q=` (q: 대기번호 또는 번호 끝 4자리 이상) |
| POST           | /api/admin/queue                       | OP                | 수동 등록 (source=ADMIN)                                  |
| POST           | /api/admin/queue/call-next             | OP                | 다음 호출                                                 |
| POST           | /api/admin/queue/:id/recall            | OP                | 재호출                                                    |
| POST           | /api/admin/queue/:id/start             | OP                | 방문 확인                                                 |
| POST           | /api/admin/queue/:id/complete          | OP                | 이용 완료                                                 |
| POST           | /api/admin/queue/:id/move-to-end       | OP                | 맨 뒤로 이동                                              |
| POST           | /api/admin/queue/:id/cancel            | OP                | 취소 `{reason, note}`                                     |
| PATCH          | /api/admin/queue/:id/phone             | OP                | 전화번호 수정                                             |
| POST           | /api/admin/queue/:id/resend-link       | OP                | 대기 링크 재발송 **[D-5 승인 필요]**                      |
| PATCH          | /api/admin/events/current/registration | OP                | 등록 일시중지·재개 `{enabled}`                            |
| GET            | /api/admin/messages                    | OP                | 발송 내역 (마스킹)                                        |
| POST           | /api/admin/messages/:id/resolve        | SA                | UNKNOWN 건 처리 (발송된 것으로 처리 / 실패로 처리)        |
| GET            | /api/admin/settings                    | OP 조회 / SA 전체 |                                                           |
| PATCH          | /api/admin/settings                    | SA                | 행사·대기열·메시지 설정                                   |
| POST           | /api/admin/settings/assets             | SA                | 로고·배경 업로드                                          |
| GET            | /api/admin/qrcode.png                  | SA                | 현재 행사 등록 URL QR                                     |
| GET            | /api/admin/export                      | SA                | `?type=queue                                              | messages&unmasked=false`. unmasked=true이면 사유 필수 |
| POST           | /api/admin/events                      | SA                | 행사 생성                                                 |
| POST           | /api/admin/events/:id/activate         | SA                | 행사 활성화                                               |
| POST           | /api/admin/events/:id/close            | SA                | 행사 종료 (= 운영 종료 버튼)                              |
| POST           | /api/admin/events/:id/purge-pii        | SA                | 개인정보 즉시 삭제 (행사명 재입력 확인)                   |
| POST           | /api/admin/events/:id/reset            | SA                | 운영 데이터 초기화 (행사명 재입력 확인)                   |
| GET/POST/PATCH | /api/admin/users                       | SA                | 관리자 계정 관리                                          |

- OP = OPERATOR 이상, SA = SUPER_ADMIN
- 상태 변경 요청에는 `expectedVersion`을 보낼 수 있습니다. 화면에서 본 상태와 다르면 `STALE_STATE`를 반환합니다.
- `activate`, `resend-link`, `messages/:id/resolve`, `settings/assets`, `qrcode.png`는 원래 목록에 없지만 요구 기능(행사 운영 상태 변경, QR 다운로드, UNKNOWN 처리, 로고 업로드)을 구현하는 데 필요한 경로입니다.

## 5-1. 운영 점검 API

| 메서드 | 경로        | 설명                                                                          |
| ------ | ----------- | ----------------------------------------------------------------------------- |
| GET    | /api/health | DB 연결 확인. `{ status: "ok" }`만 반환 (Docker 헬스체크용, Phase 2에서 추가) |

### Phase 4 구현 메모 (관리자 대기열)

- 관리자 API는 운영 중(ACTIVE) 행사 1개를 대상으로 하며, 없으면 404 "운영 중인 행사가 없습니다."
- 목록 `GET /api/admin/queue?status=ACTIVE|ALL|WAITING|CALLED|IN_PROGRESS|COMPLETED|CANCELLED&q=`
  - 정렬: 이용 중 → 호출 중 → 대기(실제 순서) → 완료·취소(최근 변경 순)
  - 검색 `q`: 1~5자리 숫자 = 대기번호, 4자리 = 번호 끝자리(0으로 시작하면 끝자리만), 11자리 = 전체 번호(HMAC 일치)
- 수동 등록 `POST /api/admin/queue` 본문: `{ phone, consentConfirmed: true, clientRequestId }`. **등록 일시 중지·정원 초과 중에도 허용** (2026-12-01 사용자 결정), 행사 기간 외·종료 행사는 불가
- 상태 변경 요청에 `expectedVersion`을 보내면 화면에서 본 상태와 다를 때 409 `STALE_STATE`
- 미방문 처리 "계속 대기"는 별도 버튼·API 없이 그대로 두는 것으로 처리 (2026-12-01 사용자 결정)
- 취소 시 `send_cancel_message` 설정이 켜진 경우에만 CANCELLED 메시지 작업 생성. 완료·취소 시 원본 조회 토큰 암호문 삭제

### 2026-12-04 변경 (문자 전용)

- 조회 토큰은 22자(`^[A-Za-z0-9_-]{22}$`). 문자에는 짧은 화면 주소 `/q/{토큰}`을 넣고, `/queue/{토큰}`도 같은 화면으로 열림
- 메시지 발송 상태: PENDING, PROCESSING, ACCEPTED, UNKNOWN, SMS_SUCCESS, SMS_FAILED, FAILED, SKIPPED (알림톡 상태는 확장용)

### Phase 5 구현 메모 (방문자 대기현황·실시간)

- `GET /api/public/queue/:token` 응답: `event`(행사명·부스명·컬러·안내문), `entry`(대기번호·상태·등록시각·앞 대기 인원·예상 시간·취소 가능 여부·취소 사유), `now`(현재 호출·이용 번호). 전화번호·내부 ID 없음, `X-Robots-Tag: noindex`
- `POST /api/public/queue/:token/cancel`: WAITING만 가능. 호출 이후는 409 + "부스 담당자에게 요청" 안내
- 토큰 무작위 대입 방어: 같은 IP에서 없는 토큰 조회가 10분에 30회를 넘으면 그 IP의 토큰 조회(HTTP·실시간 연결)를 잠시 429로 차단
- Socket.IO 연결 시 `auth`로 역할 전달: `{role:'admin'}`(세션 쿠키 확인), `{role:'public', publicId}`, `{role:'entry', token}`(토큰은 URL이 아닌 handshake 본문으로 전달되어 접근 로그에 남지 않음)
- Origin이 `PUBLIC_BASE_URL` 또는 요청 Host와 다르면 연결 거부
- 공개 room 알림에는 공개 통계(`status`)를 함께 보내 등록 화면이 재조회 없이 갱신. 호출·이용 시작 알림에만 해당 대기번호 포함
- 개인 room에는 `queue:updated` 신호만 전송 → 화면이 0.3~1초 분산 지연 후 REST 재조회
- 클라이언트: 연결·재연결 시 즉시 재조회, 30초 이상 연결 실패 시 10초 간격 조회로 전환, 그 외 60초 안전 갱신
- `message:updated`는 Phase 6에서 발송 워커와 함께 연결

### Phase 6 구현 메모 (문자 발송)

- `GET /api/admin/messages?status=ALL|ALERT|PENDING|ACCEPTED|UNKNOWN|SMS_SUCCESS|SMS_FAILED|FAILED|SKIPPED&type=ALL|REGISTERED|CALLED|RECALLED|CANCELLED` — 운영 중 행사의 최근 500건, 번호 마스킹
- `GET /api/admin/messages/:id` — 처리 기록(요청·응답·조회·웹훅·시스템) 포함, 번호·문구·링크 없음
- `POST /api/admin/messages/:id/resolve` `{ result: 'SENT'|'FAILED' }` — 최고관리자, UNKNOWN(또는 확인 필요) 건만
- `GET /api/admin/dashboard` 응답에 `messageAlerts`(실패·확인 필요 건수) 추가
- `POST /internal/notify` — 워커 전용, `X-Internal-Secret` 헤더 필요, 외부 공개 금지
- 실시간 `message:updated`는 관리자 room에만 전송

### Phase 7 구현 메모 (설정 — 최고관리자 전용)

설계 초안의 `GET/PATCH /api/admin/settings`, `GET /api/admin/export` 등은 아래처럼 나누어 구현했습니다. 모두 `/api/admin/settings` 아래이며 OPERATOR는 403입니다.

| 메서드         | 경로                                                 | 설명                                                                                                      |
| -------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| GET·POST       | /events                                              | 행사 목록 / 생성(준비 중)                                                                                 |
| GET·PATCH      | /events/:id                                          | 상세·수정 (종료 행사 수정 불가, 첫 등록 후 대기번호 시작값 변경 불가)                                     |
| POST           | /events/:id/activate                                 | 운영 시작 (운영 중 행사는 1개)                                                                            |
| POST           | /events/:id/close                                    | 운영 종료 `{password}` — 남은 대기자 EVENT_CLOSED 일괄 취소, 문자 없음                                    |
| PUT·DELETE     | /events/:id/assets/logo\|background                  | 이미지 원문 업로드(PNG·JPG·WebP, 2MB, 파일 시그니처 검사) / 삭제                                          |
| GET            | /events/:id/qr.png?target=register\|kiosk&download=1 | QR PNG (1024px)                                                                                           |
| GET·PUT        | /events/:id/message-texts                            | 문자 문구 3종 (호출 문구는 재호출 공용, `{link}` 필수)                                                    |
| GET·PATCH      | /message-settings                                    | 발송 모드·가짜 발송 시나리오·테스트 번호(해시 저장). LIVE는 `MESSAGE_LIVE_ALLOWED` + 비밀번호             |
| POST           | /export                                              | 엑셀 `{eventId, type: queue\|messages, unmasked, reason, password}` — 비밀번호를 URL에 남기지 않도록 POST |
| POST           | /events/:id/purge-pii, /events/:id/reset             | 종료 행사만, `{confirmName, password}`                                                                    |
| GET·POST·PATCH | /users, /users/:id, /users/:id/password              | 계정 관리 (본인 비활성화·마지막 최고관리자 제거 금지, 비활성화·비밀번호 변경 시 세션 종료)                |

- 공개 이미지: `GET /api/public/assets/:name` (파일명 형식 검사, 확장자로 형식 고정, nosniff)
- 공개 행사 정보·대기현황 응답에 `logoUrl`, `backgroundUrl` 추가

### Phase 8 변경 메모

- 방문자 개인 실시간 알림 `queue:me` (개인 room): `{ status, aheadCount, estimatedWaitMinutes, cancellable, now }` — 호출·시작·완료·취소·맨 뒤로·행사 상태 변경 시 서버가 방문자별로 계산해 전송. 새 등록 때는 보내지 않음. 화면은 받은 값을 그대로 반영하고 REST 재조회는 연결·재연결·폴링 때만
- 같은 행사의 실시간 알림은 순서대로 계산·전송 (옛 정보가 최신을 덮지 않음)
- IP 요청 한도 환경변수: `PUBLIC_READ_LIMIT_PER_MIN`(300), `PUBLIC_QUEUE_READ_LIMIT_PER_MIN`(1200), `PUBLIC_REGISTER_LIMIT_PER_MIN`(120)
- 없는 토큰 조회 한도는 **없는 토큰에만** 적용 (같은 IP의 올바른 토큰은 차단 중에도 조회·연결 가능)
- 로그 URL은 쿼리 문자열을 기록하지 않음 (`?[REDACTED]`)

## 6. Webhook API

| 메서드 | 경로                             | 설명                                                                                                         |
| ------ | -------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| POST   | /api/webhooks/messages/:provider | 업체 서명·비밀값 검증 → message_logs에 중복 검사 후 기록 → 상태 순위 규칙에 따라 반영 → 항상 빠르게 2xx 응답 |

## 7. 실시간 이벤트 (Socket.IO)

### Room 구성

| Room                | 참여 방법                                              | 받는 데이터                                          |
| ------------------- | ------------------------------------------------------ | ---------------------------------------------------- |
| `admin:{eventId}`   | 관리자 세션 쿠키로 인증된 연결                         | 대기열 변경 신호, 메시지 상태 (마스킹)               |
| `public:{publicId}` | 누구나                                                 | 대기 인원, 예상 시간, 현재 호출 번호, 등록 가능 여부 |
| `entry:{entryId}`   | 연결할 때 `auth.token` 제출 → 서버가 해시 조회 후 배정 | 본인 상태 변경 신호                                  |

방문자는 entry ID를 알 수 없고, 서버만 이 ID로 room을 배정합니다.

### 이벤트

| 이벤트               | 대상 room                     | payload (개인정보 없음)                  |
| -------------------- | ----------------------------- | ---------------------------------------- |
| queue:registered     | admin, public                 | `{ waitingCount, estimatedWaitMinutes }` |
| queue:updated        | admin, entry                  | `{ entryId?, version }`                  |
| queue:called         | admin, public, entry          | `{ ticketNumber }`                       |
| queue:started        | admin, public, entry          | `{ ticketNumber }`                       |
| queue:completed      | admin, public, entry          | `{ ticketNumber }`                       |
| queue:cancelled      | admin, public, entry          | `{ ticketNumber }`                       |
| queue:reordered      | admin, public, 영향받는 entry | `{ }` (클라이언트가 다시 조회)           |
| message:updated      | admin                         | `{ outboxId, entryId, status }`          |
| event:status_changed | admin, public                 | `{ registrationEnabled, status }`        |

- 클라이언트는 이벤트를 받으면 해당 REST API로 최신 상태를 다시 받습니다. 재조회는 300ms 디바운스합니다.
- 다시 연결되면 즉시 전체 상태를 다시 조회합니다.
- 소켓 연결이 30초 넘게 실패하면 10초 간격 REST 폴링으로 전환합니다.
- 맨 뒤로 이동이 생기면 모든 대기자의 앞 대기 인원이 바뀔 수 있습니다. 그래서 `public` room에 `queue:reordered`를 보내고, 각 개인 화면이 본인 정보를 다시 조회합니다.
