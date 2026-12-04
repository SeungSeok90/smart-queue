# 03. 데이터베이스 설계

- DBMS: MySQL 8.0, InnoDB, `utf8mb4`, 격리 수준 REPEATABLE READ (기본값)
- 시간: 모든 시각을 **UTC `DATETIME(3)`**로 저장하고, 화면에서 Asia/Seoul로 변환합니다.
- PK: `INT AUTO_INCREMENT`. (구현 시 변경: 행사당 1,000건 규모에서는 INT로 충분하고, JavaScript에서 BigInt 변환 문제를 피할 수 있습니다. 아래 표의 BIGINT 표기는 INT로 읽으십시오.) 외부에 노출하는 식별자는 별도 컬럼으로 둡니다(`public_id`, 토큰).
- 실제 스키마: `backend/prisma/schema.prisma`
- 변경 이력: Prisma Migrate로 관리합니다.

## 1. ERD

```mermaid
erDiagram
    events ||--o{ queue_entries : has
    events ||--o{ message_outbox : has
    events ||--o{ message_templates : has
    events ||--o{ consent_logs : has
    queue_entries ||--o{ queue_histories : logs
    queue_entries ||--o{ message_outbox : triggers
    queue_entries ||--o| consent_logs : agreed
    message_outbox ||--o{ message_logs : records
    admin_users ||--o{ admin_sessions : owns
    admin_users ||--o{ audit_logs : performs
    admin_users ||--o{ queue_histories : acts
```

## 2. 테이블 정의

### 2.1 events — 행사와 대기열 제어 레코드

**호출과 번호 발급의 잠금 대상**입니다. 이 행을 `FOR UPDATE`로 잠가 작업을 한 번에 하나씩 처리합니다.

| 컬럼                            | 타입                            | 설명                                                                     |
| ------------------------------- | ------------------------------- | ------------------------------------------------------------------------ |
| id                              | BIGINT PK                       |                                                                          |
| public_id                       | CHAR(22) UNIQUE                 | QR·공개 API에 쓰는 무작위 식별자 (base62, 약 128비트)                    |
| name                            | VARCHAR(100)                    | 행사명                                                                   |
| booth_name                      | VARCHAR(100)                    | 체험부스명                                                               |
| starts_at / ends_at             | DATETIME(3)                     | 운영 기간                                                                |
| status                          | ENUM('DRAFT','ACTIVE','CLOSED') |                                                                          |
| active_marker                   | TINYINT NULL UNIQUE             | ACTIVE일 때 1, 아닐 때 NULL. **활성 행사가 1개뿐임을 DB에서 보장**       |
| registration_enabled            | BOOLEAN                         | 신규 등록 허용 여부 (일시중지/재개)                                      |
| next_ticket_number              | INT                             | 다음에 발급할 대기번호                                                   |
| ticket_start_number             | INT                             | 대기번호 시작값 (첫 등록 전까지만 변경 가능)                             |
| next_queue_position             | BIGINT                          | 다음에 부여할 실제 대기 순서 (맨 뒤로 이동할 때도 사용)                  |
| average_service_minutes         | SMALLINT                        | 평균 이용시간                                                            |
| max_waiting_count               | INT                             | 최대 대기 인원 (WAITING 기준)                                            |
| allow_reregister_after_complete | BOOLEAN                         |                                                                          |
| allow_reregister_after_cancel   | BOOLEAN                         |                                                                          |
| kiosk_reset_seconds             | SMALLINT                        | 태블릿 완료 화면 유지 시간                                               |
| send_cancel_message             | BOOLEAN                         | 취소 안내 발송 여부                                                      |
| max_messages_per_event          | INT                             | 행사당 발송 상한                                                         |
| max_recalls_per_entry           | SMALLINT                        | 재호출 상한                                                              |
| logo_path / background_path     | VARCHAR(255) NULL               | 업로드 파일 경로                                                         |
| primary_color                   | CHAR(7)                         | `#RRGGBB`                                                                |
| notice_text                     | VARCHAR(500)                    | 방문 안내 문구                                                           |
| consent_version                 | VARCHAR(20)                     | 현재 동의서 버전                                                         |
| consent_text                    | TEXT NULL                       | 동의서 본문 (운영자 작성). MySQL은 TEXT 기본값을 허용하지 않아 NULL 허용 |
| retention_days                  | SMALLINT                        | 행사 종료 후 개인정보 보유일수                                           |
| closed_at                       | DATETIME(3) NULL                | 종료 처리 시각 (파기 기준일)                                             |
| purged_at                       | DATETIME(3) NULL                | 개인정보 파기 완료 시각                                                  |
| created_at / updated_at         | DATETIME(3)                     |                                                                          |

### 2.2 queue_entries — 대기 등록 건

| 컬럼                                     | 타입                                                           | 설명                                                      |
| ---------------------------------------- | -------------------------------------------------------------- | --------------------------------------------------------- |
| id                                       | BIGINT PK                                                      |                                                           |
| event_id                                 | FK → events                                                    |                                                           |
| ticket_number                            | INT                                                            | 대기번호 (변하지 않음)                                    |
| queue_position                           | BIGINT                                                         | 실제 대기 순서 (맨 뒤로 이동하면 새 값)                   |
| phone_encrypted                          | VARBINARY(128) NULL                                            | AES-256-GCM 암호문 (IV + 암호문 + 인증태그). 파기 시 NULL |
| phone_key_version                        | TINYINT                                                        | 암호화 키 버전 (키 교체 대비)                             |
| phone_hash                               | BINARY(32) NULL                                                | HMAC-SHA256(별도 키, 정규화된 번호). 파기 시 NULL         |
| phone_last4                              | CHAR(4) NULL                                                   | 마스킹 표시용                                             |
| active_dedup_key                         | BINARY(32) NULL                                                | 활성 상태일 때 phone_hash, 종료되면 NULL                  |
| public_token_hash                        | BINARY(32) UNIQUE                                              | SHA-256(조회 토큰)                                        |
| public_token_encrypted                   | VARBINARY(128) NULL                                            | 메시지 URL용 원본 토큰 암호문. 완료·취소 시 NULL (D-6)    |
| client_request_id                        | CHAR(36) NULL                                                  | 등록 요청 멱등키 (네트워크 재시도 대비)                   |
| registration_source                      | ENUM('KIOSK','MOBILE','ADMIN')                                 |                                                           |
| status                                   | ENUM('WAITING','CALLED','IN_PROGRESS','COMPLETED','CANCELLED') |                                                           |
| call_count                               | SMALLINT                                                       | 호출 횟수 (첫 호출 + 재호출)                              |
| registered_at                            | DATETIME(3)                                                    | 최초 등록 시각 (변하지 않음)                              |
| called_at                                | DATETIME(3) NULL                                               | 첫 호출 시각                                              |
| last_called_at                           | DATETIME(3) NULL                                               | 마지막 호출 시각                                          |
| started_at / completed_at / cancelled_at | DATETIME(3) NULL                                               |                                                           |
| cancel_reason                            | ENUM('VISITOR','NO_SHOW','ADMIN','EVENT_CLOSED') NULL          |                                                           |
| cancel_note                              | VARCHAR(200) NULL                                              |                                                           |
| version                                  | INT                                                            | 낙관적 잠금용 (화면에서 본 상태와 현재 상태 비교)         |
| created_at / updated_at                  | DATETIME(3)                                                    |                                                           |

**제약조건과 인덱스**

| 이름            | 정의                                | 목적                                                                                 |
| --------------- | ----------------------------------- | ------------------------------------------------------------------------------------ |
| uq_ticket       | UNIQUE(event_id, ticket_number)     | 대기번호 중복 방지                                                                   |
| uq_active_phone | UNIQUE(event_id, active_dedup_key)  | **활성 등록 중복 방지**. MySQL은 NULL 여러 개를 허용하므로 종료된 건은 충돌하지 않음 |
| uq_position     | UNIQUE(event_id, queue_position)    | 순서 중복 방지                                                                       |
| uq_token        | UNIQUE(public_token_hash)           | 토큰 조회                                                                            |
| uq_request      | UNIQUE(event_id, client_request_id) | 같은 요청이 다시 와도 한 건만 생성                                                   |
| ix_queue        | (event_id, status, queue_position)  | 다음 호출 대상 조회, 앞 대기 인원 계산                                               |
| ix_phone        | (event_id, phone_hash)              | 재등록 정책 확인, 관리자 번호 검색                                                   |

> **동시 중복 등록**이 들어와도 `uq_active_phone` 제약 때문에 하나만 성공합니다. 실패한 요청은 `DUPLICATE_ACTIVE` 오류로 변환해 응답합니다.

### 2.3 queue_histories — 상태 변경 이력

| 컬럼                              | 설명                                                                                    |
| --------------------------------- | --------------------------------------------------------------------------------------- |
| id, event_id, queue_entry_id (FK) |                                                                                         |
| action                            | REGISTER, CALL, RECALL, START, COMPLETE, MOVE_TO_END, CANCEL, PHONE_UPDATE, RESEND_LINK |
| from_status / to_status           |                                                                                         |
| actor_type                        | VISITOR, ADMIN, SYSTEM                                                                  |
| admin_user_id                     | FK NULL                                                                                 |
| detail                            | JSON (개인정보 제외. 예: 이전·새 queue_position)                                        |
| created_at                        |                                                                                         |

인덱스: (queue_entry_id, created_at), (event_id, created_at)

### 2.4 message_outbox — 발송 작업 (Transactional Outbox)

| 컬럼                                       | 설명                                                                |
| ------------------------------------------ | ------------------------------------------------------------------- |
| id, event_id, queue_entry_id (FK)          |                                                                     |
| message_type                               | REGISTERED, CALLED, RECALLED, CANCELLED                             |
| idempotency_key                            | CHAR(64) UNIQUE. 예: `CALLED:{entryId}:{callCount}`                 |
| trigger                                    | AUTO / MANUAL (재호출, 링크 재발송은 MANUAL)                        |
| requested_by                               | admin_user_id NULL                                                  |
| status                                     | 06 문서의 상태 목록 + `SKIPPED`                                     |
| status_rank                                | TINYINT (역행 방지용)                                               |
| expect_call_count                          | 발송 시점 검증값 (호출 메시지용)                                    |
| expect_phone_hash                          | BINARY(32). 번호가 바뀌었으면 발송하지 않음                         |
| channel                                    | SMS / LMS (ALIMTALK은 확장용, 현재 미사용)                          |
| fallback_mode                              | PROVIDER / SELF / NONE                                              |
| provider                                   | MOCK, SOLAPI …                                                      |
| provider_message_id / provider_fallback_id | 업체 쪽 식별자                                                      |
| attempt_count                              |                                                                     |
| next_attempt_at                            | 다음 처리 시각                                                      |
| locked_by / lease_until                    | 처리 중인 워커와 처리 기한                                          |
| request_sent_at                            | 업체로 요청을 보낸 시각. 이 값이 있으면 재전송하지 않고 조회부터 함 |
| last_error_code                            |                                                                     |
| needs_review                               | BOOLEAN. 관리자 확인 필요                                           |
| created_at / updated_at / finalized_at     |                                                                     |

인덱스: (status, next_attempt_at), (event_id, created_at), (queue_entry_id), (provider, provider_message_id)

> `SKIPPED`는 원래 요구사항의 상태 목록에 없습니다. "오래된 발송 작업을 재검증해 불필요한 발송을 막는다"는 요구를 기록하려면 이 상태가 필요해 **[추가 제안]**합니다.

### 2.5 message_logs — 업체와 주고받은 기록

| 컬럼                 | 설명                                       |
| -------------------- | ------------------------------------------ |
| id, outbox_id (FK)   |                                            |
| kind                 | REQUEST, RESPONSE, WEBHOOK, POLL, INTERNAL |
| channel              |                                            |
| provider_status_code | 업체 원본 코드                             |
| mapped_status        | 변환한 내부 상태                           |
| webhook_event_id     | 업체 웹훅 고유 ID                          |
| payload_masked       | JSON (전화번호·토큰·URL 제거본)            |
| created_at           |                                            |

UNIQUE(provider, webhook_event_id) → **웹훅 중복 수신 방지**

### 2.6 message_templates

> 문자 전용 운영(2026-12-04)에서는 `sms_text`만 사용합니다. 알림톡 컬럼은 확장용으로 비워 둡니다.

| 컬럼                   | 설명                                                                          |
| ---------------------- | ----------------------------------------------------------------------------- |
| id, event_id (FK)      |                                                                               |
| message_type           | REGISTERED, CALLED, RECALLED, CANCELLED                                       |
| provider               |                                                                               |
| alimtalk_template_code | 업체에 승인된 템플릿 ID                                                       |
| alimtalk_body_approved | 승인된 본문 원문 (변수 자리 포함, **수정하지 않음**)                          |
| variable_mapping       | JSON. 예: `{"#{대기번호}":"ticketNumber"}`                                    |
| buttons                | JSON (웹링크 버튼 등, 승인된 구조 그대로)                                     |
| sms_text               | 문자 문구 (REGISTERED·CALLED는 `{queueUrl}` 필수, 문자 전용 운영의 실제 문구) |
| is_enabled             |                                                                               |
| updated_by, updated_at |                                                                               |

UNIQUE(event_id, message_type, provider)

### 2.7 admin_users

| 컬럼                               | 설명                  |
| ---------------------------------- | --------------------- |
| id                                 |                       |
| username                           | VARCHAR(50) UNIQUE    |
| display_name                       |                       |
| password_hash                      | Argon2id              |
| role                               | SUPER_ADMIN, OPERATOR |
| is_active                          |                       |
| failed_login_count, locked_until   | 무차별 대입 방어      |
| last_login_at, password_changed_at |                       |
| created_at, updated_at             |                       |

### 2.8 admin_sessions

| 컬럼                                 | 설명                                                  |
| ------------------------------------ | ----------------------------------------------------- |
| id                                   | CHAR(64) PK. 세션 ID의 SHA-256 (원본은 쿠키에만 있음) |
| admin_user_id                        | FK                                                    |
| csrf_secret                          | 세션별 CSRF 비밀값                                    |
| data                                 | JSON                                                  |
| created_at, last_seen_at             |                                                       |
| idle_expires_at, absolute_expires_at |                                                       |
| ip_hash, user_agent                  | 감사용 (IP는 해시)                                    |

인덱스: (admin_user_id), (idle_expires_at). 만료된 세션은 backend 서버가 10분마다 삭제합니다. (Phase 6에서 워커가 생기면 이전 검토)

### 2.9 consent_logs

| 컬럼                                      | 설명                |
| ----------------------------------------- | ------------------- |
| id, event_id, queue_entry_id (FK, UNIQUE) |                     |
| consent_version                           |                     |
| consent_text_sha256                       | 동의 당시 본문 해시 |
| registration_source                       |                     |
| agreed_at                                 |                     |

전화번호는 저장하지 않습니다(queue_entries로 연결).

### 2.10 audit_logs

| 컬럼                        | 설명                                                                                                                    |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| id, admin_user_id (FK NULL) |                                                                                                                         |
| action                      | LOGIN, LOGIN_FAILED, LOGOUT, CALL_NEXT, EXPORT, EXPORT_UNMASKED, SETTINGS_UPDATE, PURGE_PII, RESET_DATA, LIVE_MODE_ON … |
| target_type, target_id      |                                                                                                                         |
| detail                      | JSON (마스킹 처리)                                                                                                      |
| ip_hash                     |                                                                                                                         |
| created_at                  |                                                                                                                         |

인덱스: (created_at), (admin_user_id, created_at), (action, created_at)

### 2.11 system_settings

| 컬럼                   | 설명            |
| ---------------------- | --------------- |
| key                    | VARCHAR(100) PK |
| value                  | JSON            |
| updated_by, updated_at |                 |

예정 키: `message.provider`, `message.mode`(MOCK/TEST/LIVE), `message.testRecipientHashes`, `message.mockScenario`

## 3. 전화번호와 토큰 처리 규칙

| 대상        | 처리                                                                                   |
| ----------- | -------------------------------------------------------------------------------------- |
| 입력 정규화 | 숫자 외 문자 제거 → `^010\d{8}$` 검사                                                  |
| 저장        | AES-256-GCM, 12바이트 무작위 IV, 키는 `PHONE_ENC_KEY`(환경변수, 32바이트)              |
| 검색·중복   | HMAC-SHA256, 키는 `PHONE_HMAC_KEY`(암호화 키와 다른 별도 키)                           |
| 표시        | `010-****-1234`                                                                        |
| 조회 토큰   | `crypto.randomBytes(16)` → base64url 22자(128비트, 문자 단문용). DB에는 SHA-256만 저장 |
| 토큰 원본   | 메시지 URL용으로 `TOKEN_ENC_KEY`로 암호화해 보관하고, 종료 시 NULL 처리                |

## 4. 데이터 수명

| 시점                  | 처리                                                                                                                                          |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 완료·취소             | active_dedup_key, public_token_encrypted → NULL                                                                                               |
| 행사 종료             | 활성 건 일괄 CANCELLED(EVENT_CLOSED), closed_at 기록                                                                                          |
| 종료 + retention_days | 워커가 phone_encrypted, phone_hash, phone_last4 → NULL, message_logs의 수신번호 관련 데이터 삭제, purged_at 기록. 통계용 비식별 데이터만 남음 |
| 운영 데이터 초기화    | SUPER_ADMIN + 행사명 재입력 확인 → 해당 행사의 대기·메시지 데이터 삭제                                                                        |
