# 06. 메시지 발송 설계 (문자 전용)

> **2026-12-04 변경 (사용자 결정)**: 알림톡을 쓰지 않고 **문자(SMS/LMS) 전용**으로 발송합니다.
> 문자에 개인 대기현황 링크를 넣어, 방문자는 링크로 실시간 상태를 확인합니다.
> 나중에 알림톡을 붙일 수 있도록 Provider 구조와 DB 컬럼은 남겨 둡니다 (8절).
> 시각 자료: 문자 흐름·길이 계산 예시 페이지 (claude.ai 비공개 링크, 사용자 보관)

## 1. 문자 종류

| 종류                 | 언제                           | 필수 여부        | 링크 | 예시 문구 (기본값)                               |
| -------------------- | ------------------------------ | ---------------- | ---- | ------------------------------------------------ |
| REGISTERED 등록 완료 | 등록 직후 (태블릿·모바일·수동) | 필수             | 포함 | `[{부스}] {번호}번 등록완료. 현황: {링크}`       |
| CALLED 호출          | 담당자가 다음 호출             | 필수             | 포함 | `[{부스}] {번호}번 차례. 부스로 와주세요 {링크}` |
| RECALLED 재호출      | 담당자가 재호출                | 담당자 실행      | 포함 | 호출 문구와 같은 문구 사용                       |
| CANCELLED 취소 안내  | 취소 시                        | 설정 (기본 꺼짐) | 없음 | `[{부스}] {번호}번 대기가 취소되었습니다`        |

- 이용 완료 문자는 보내지 않습니다. (요구사항 원문)
- 재호출은 기존 발송의 재시도가 아니라 **담당자가 승인한 별도 발송 작업**으로 기록합니다.

## 2. 링크와 길이

| 항목           | 값                                                           |
| -------------- | ------------------------------------------------------------ |
| 링크 형식      | `{PUBLIC_BASE_URL}/q/{토큰}`                                 |
| 토큰           | 128비트 무작위값, base64url **22자** (DB에는 SHA-256만 저장) |
| 기존 주소      | `/queue/{토큰}`도 같은 화면으로 계속 열림                    |
| 단문(SMS) 한도 | 90바이트 (한글 2바이트, 영문·숫자·기호 1바이트, EUC-KR 기준) |
| 장문(LMS)      | 90바이트 초과 시 자동 전환 (요금 보통 2~3배, 업체별 상이)    |

- 예: 도메인 `q.example.kr`(12자), 부스 `타로부스` → 등록 완료 약 74바이트, 호출 약 82바이트로 **모두 단문**
- 링크는 약 45바이트를 차지하므로, 문구와 부스 이름은 짧게, **도메인도 짧을수록 유리**합니다.
- 단축 URL 서비스(bit.ly 등)는 통신사 스팸 차단 대상이 되기 쉬우므로 **자체 도메인**만 사용합니다.
- 설정 화면(Phase 7)에서 문구를 바꿀 때 **바이트 수와 단문/장문 여부를 미리 표시**합니다.
- 실제 SMS/LMS 판정 기준은 업체 정책에 맞춰 Provider에서 최종 조정합니다.

## 3. Provider 인터페이스

```ts
type Channel = 'SMS' | 'LMS' | 'ALIMTALK'; // ALIMTALK은 확장용 (현재 미사용)

interface SendRequest {
  idempotencyKey: string; // outbox.idempotency_key
  to: string; // 정규화된 번호 (메모리에서만 사용, 로그 금지)
  text: string; // 최종 문구 (링크 포함)
}

interface SendResult {
  outcome: 'ACCEPTED' | 'REJECTED' | 'UNKNOWN'; // 접수 결과일 뿐 최종 결과가 아님
  providerMessageId?: string;
  errorCode?: string;
}

interface MessageProvider {
  readonly name: string;
  readonly capabilities: { lookupByIdempotencyKey: boolean; alimtalk: boolean };
  sendSms(req: SendRequest): Promise<SendResult>; // 길이에 따라 SMS/LMS
  getMessageStatus(ref: {
    providerMessageId?: string;
    idempotencyKey: string;
  }): Promise<StatusResult | null>;
  handleWebhook(headers: Record<string, string>, rawBody: Buffer): Promise<WebhookEvent[]>; // 서명 검증 포함
  /** 확장용: 알림톡을 붙이는 경우에만 구현 */
  sendAlimtalk?(
    req: SendRequest & { templateCode: string; variables: Record<string, string> },
  ): Promise<SendResult>;
}
```

- **실제 업체 Adapter는 업체 확정(D-2) 후** 공식 문서를 기준으로 작성합니다. 그 전에는 API 주소·상태 코드·서명 방식을 추측해 만들지 않습니다.
- 업체 상태 코드 → 내부 상태 변환표는 Adapter마다 파일로 분리합니다.

## 4. MockMessageProvider

실제 발송 없이 시나리오를 설정할 수 있습니다.

| 시나리오        | 동작                                  |
| --------------- | ------------------------------------- |
| SUCCESS         | 접수 → 1초 뒤 SMS_SUCCESS             |
| FAIL            | 접수 → SMS_FAILED (관리자 화면 경고)  |
| REJECTED        | 접수 거부 (번호 오류 등) → FAILED     |
| TIMEOUT         | 요청 타임아웃 (결과 불명확) → UNKNOWN |
| DELAYED         | 접수 후 최종 결과를 N초 뒤에 반환     |
| WEBHOOK_DUP     | 같은 웹훅을 2번 보냄                  |
| WEBHOOK_REORDER | 성공 웹훅 후 이전 단계 웹훅을 보냄    |

## 5. 발송 상태

| 상태        | 순위 | 최종 | 의미                                           |
| ----------- | ---- | ---- | ---------------------------------------------- |
| PENDING     | 0    |      | 생성됨, 처리 대기                              |
| PROCESSING  | 1    |      | 워커가 처리 중                                 |
| ACCEPTED    | 2    |      | 업체 접수 (최종 결과 대기)                     |
| UNKNOWN     | 2    |      | 요청 결과를 알 수 없음 → 조회 또는 관리자 확인 |
| SMS_SUCCESS | 9    | ✔    | 발송 성공                                      |
| SMS_FAILED  | 9    | ✔    | 업체가 최종 실패 통보 → 관리자 화면 경고       |
| FAILED      | 9    | ✔    | 발송 불가 (접수 거부, 설정 오류, 상한 초과 등) |
| SKIPPED     | 9    | ✔    | 재검증 결과 불필요해서 보내지 않음             |

- DB enum의 `ALIMTALK_SUCCESS`, `ALIMTALK_FAILED`, `SMS_PENDING`은 알림톡 확장용으로 남겨 두고 현재는 사용하지 않습니다.
- **역행 방지**: `UPDATE … WHERE id=? AND status_rank < ?` — 최종 상태는 바뀌지 않으며, 늦거나 순서가 바뀐 웹훅이 이전 단계로 되돌리지 못합니다. (예외: 관리자의 UNKNOWN 처리, 이력 기록)

## 6. 처리 흐름

```
[API 트랜잭션]  상태 변경 + outbox INSERT(PENDING)  ── COMMIT
                                         │
[워커, 1초 주기] SELECT … WHERE status='PENDING' AND next_attempt_at<=now
                ORDER BY id LIMIT 10 FOR UPDATE SKIP LOCKED
                → PROCESSING, locked_by, lease_until = now + 60초
                                         │
                ① 재검증 (7절) ── 불필요하면 SKIPPED
                ② 발송 모드·상한 검사 ── 위반 시 FAILED(사유 기록)
                ③ 문구 생성 (토큰 복호화 → 링크)
                ④ request_sent_at 기록(커밋) → sendSms (timeout 10초)
                      ├ ACCEPTED → ACCEPTED, providerMessageId 저장
                      ├ REJECTED → FAILED
                      └ 타임아웃 → UNKNOWN (자동 재전송 금지)
                                         │
[결과 수신]     웹훅 또는 조회 (ACCEPTED/UNKNOWN 건을 30초마다 getMessageStatus)
                → SMS_SUCCESS / SMS_FAILED
                                         │
[화면 알림]     상태가 바뀌면 관리자 화면에 message:updated 실시간 알림
```

- 대체 발송 단계가 없어 흐름이 한 갈래입니다.
- 문자 실패(SMS_FAILED)·확인 필요(UNKNOWN)는 대시보드와 발송 내역 화면에 경고로 표시하고, 담당자가 구두 안내 등 현장 대응을 합니다.

## 7. 발송 직전 재검증

| 메시지            | 발송 조건 (하나라도 어긋나면 SKIPPED)                                                                                   |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------- |
| REGISTERED        | 대기 건이 활성 상태                                                                                                     |
| CALLED / RECALLED | 상태가 CALLED이고 `call_count == expect_call_count` (그 사이 맨 뒤로 이동·취소·재호출이 없었음)                         |
| CANCELLED         | 상태가 CANCELLED                                                                                                        |
| 공통              | `phone_hash == expect_phone_hash` (번호 변경 없음), 행사 ACTIVE, 개인정보 미파기, 링크가 필요한 문자는 토큰 암호문 존재 |

## 8. 알림톡 확장 여지 (현재 미구현)

- Provider 인터페이스의 `sendAlimtalk`(선택 구현), `capabilities.alimtalk`
- DB: `message_outbox.channel`(ALIMTALK 값), `fallback_mode`, `message_templates`의 알림톡 컬럼(`alimtalk_template_code`, `alimtalk_body_approved`, `variable_mapping`, `buttons`)은 그대로 유지
- 붙일 때 추가할 것: 템플릿 승인 절차, 알림톡 실패 → 문자 대체 단계, 업체 자동 대체와 자체 대체 중복 방지

## 9. 중복 발송 방지

1. Outbox `UNIQUE(idempotency_key)` — 같은 사건으로 작업이 두 번 생기지 않음 (`CALLED:{id}:{호출횟수}` 등)
2. `SKIP LOCKED` + lease — 같은 작업을 워커 둘이 동시에 처리하지 않음
3. `request_sent_at` — 한 번이라도 업체에 보낸 작업은 자동 재전송하지 않고 조회·관리자 판단
4. 업체가 지원하면 idempotency_key를 업체 요청에 함께 전달
5. 재호출은 키가 다른 새 작업

## 10. 워커 재시작 시 복구

| 재시작 시점 상태                             | 처리                                        |
| -------------------------------------------- | ------------------------------------------- |
| PROCESSING, lease 만료, request_sent_at 없음 | PENDING으로 되돌림 (아직 안 보냄)           |
| PROCESSING, lease 만료, request_sent_at 있음 | UNKNOWN → 조회로 확인                       |
| ACCEPTED                                     | 조회 대상 유지                              |
| UNKNOWN 10분 경과·조회 불가                  | needs_review → 관리자 화면 "발송 확인 필요" |

## 11. 웹훅

- 업체 서명 검증 우선, 없으면 비밀 경로 + 허용 IP (업체 확정 후 결정)
- 원문(raw body) 보존 후 검증, 실패 시 401·기록만
- `UNIQUE(provider, webhook_event_id)`로 중복 무시 (이벤트 ID가 없으면 메시지ID+상태+시각 해시)

## 12. 발송 모드·제한

| 모드        | 동작                                                                                      |
| ----------- | ----------------------------------------------------------------------------------------- |
| MOCK (기본) | MockProvider만 사용                                                                       |
| TEST        | 실제 업체로 보내되 허용된 테스트 번호만, 나머지는 FAILED(TEST_MODE_BLOCKED)               |
| LIVE        | 실제 발송. 환경변수 `MESSAGE_LIVE_ALLOWED=true` + SUPER_ADMIN 비밀번호 재확인 + 감사 로그 |

- 행사별 최대 발송량, 대기 건별 재호출 제한(기본 3회)
- API Key·Secret·발신번호는 환경변수에만 두고, 설정 화면에는 설정 여부만 표시

## 13. 운영자 사전 준비

- 문자 발송 업체 선택(D-2), **발신번호 사전 등록**
- 문자용 **짧은 자체 도메인** 준비 (HTTPS)
- 개인정보 동의서에 문자 발송 업체 처리위탁 반영 (D-9)
- 정보성 안내 문구만 사용 (광고·홍보 문구 금지)

## 14. Phase 6 구현 메모

| 구성                 | 위치                                                                                                                               |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Provider 타입·Mock   | `backend/src/messaging/types.ts`, `providers/mock-provider.ts`                                                                     |
| 문구·길이 판정       | `backend/src/messaging/sms-text.ts` (기본 문구, `{booth}` `{ticket}` `{link}` `{event}` 변수)                                      |
| 상태 저장(순위 규칙) | `backend/src/messaging/outbox-store.ts`                                                                                            |
| 발송 모드 설정       | `system_settings`: `message.mode`, `message.provider`, `message.testRecipientHashes`, `message.mockScenario` (설정 화면은 Phase 7) |
| 워커                 | `backend/src/workers/message-worker.ts` (실행: `npm run dev:worker`)                                                               |
| 웹훅                 | `POST /api/webhooks/messages/:provider` (원문 그대로 받아 서명 검증)                                                               |
| 워커 → backend 알림  | `POST /internal/notify` (비밀값 헤더, 외부 공개 금지 — Phase 9 Nginx에서 차단)                                                     |
| 관리자 API           | `GET /api/admin/messages`, `GET /api/admin/messages/:id`, `POST /api/admin/messages/:id/resolve`(최고관리자)                       |

- 조회 주기: 접수 후 3초 뒤 첫 조회, 이후 30초 간격. UNKNOWN이 10분 넘게 확인되지 않으면 "확인 필요"(needs_review)
- 처리 기한(lease) 60초, 업체 요청 제한시간 10초, 한 번에 최대 10건
- 확인 필요 건 처리는 "발송됨/실패" 표시만 바꾸며, 다시 보내야 하면 대시보드의 재호출을 사용 (중복 발송 방지)
- 실패·확인 필요 건이 있으면 대시보드 상단에 경고 표시 → 메시지 내역 화면으로 이동
- 알려진 한계: 전화번호를 수정하면 이전 번호로 만든 미발송 문자는 보내지 않음(요구사항대로). 수정 후 안내가 필요하면 담당자가 구두 안내하거나 재호출

## 15. Phase 8 변경 메모

- 호출·재호출 문자를 등록 안내보다 먼저 처리
- 한 묶음 20건, 동시 발송 5건(`WORKER_CONCURRENCY`), 남은 작업이 있으면 쉬지 않고 다음 묶음 처리 → 가짜 발송 기준 초당 87건
- 행사 발송 한도 확인과 업체 요청 전 기록은 행사 단위로 잠가 동시 발송 중에도 한도를 넘지 않음
