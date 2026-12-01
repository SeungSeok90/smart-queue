# 06. 메시지 발송 설계

## 1. Provider 인터페이스

```ts
type Channel = 'ALIMTALK' | 'SMS' | 'LMS';

interface SendRequest {
  idempotencyKey: string; // outbox.idempotency_key
  to: string; // 정규화된 번호 (메모리에서만 사용, 로그 금지)
  templateCode?: string; // 알림톡
  variables?: Record<string, string>;
  buttons?: unknown;
  fallbackText?: string; // 업체 자동 대체발송용
  smsText?: string; // 자체 대체발송용
}

interface SendResult {
  outcome: 'ACCEPTED' | 'REJECTED' | 'UNKNOWN'; // 접수 결과일 뿐 최종 결과가 아님
  providerMessageId?: string;
  errorCode?: string;
}

interface StatusResult {
  status: InternalStatus; // 업체 코드를 변환한 내부 상태
  providerCode: string;
  channel: Channel;
}

interface MessageProvider {
  readonly name: string;
  readonly capabilities: { autoFallback: boolean; lookupByIdempotencyKey: boolean };
  sendAlimtalk(req: SendRequest): Promise<SendResult>;
  sendSms(req: SendRequest): Promise<SendResult>;
  getMessageStatus(ref: {
    providerMessageId?: string;
    idempotencyKey: string;
  }): Promise<StatusResult | null>;
  handleWebhook(headers: Record<string, string>, rawBody: Buffer): Promise<WebhookEvent[]>; // 서명 검증 포함
}
```

- **실제 업체 Adapter는 업체 확정(D-2) 후** 공식 문서를 기준으로 작성합니다. 그 전에는 API 주소, 상태 코드, 서명 방식을 추측해서 만들지 않습니다.
- 업체 상태 코드와 내부 상태의 변환표는 Adapter마다 파일로 따로 둡니다.

## 2. MockMessageProvider

실제 발송 없이 시나리오를 설정할 수 있습니다(`system_settings.message.mockScenario`). 번호 끝자리로 시나리오를 고정하는 기능은 테스트 코드 전용입니다.

| 시나리오             | 동작                                           |
| -------------------- | ---------------------------------------------- |
| SUCCESS              | 접수 → 1초 뒤 ALIMTALK_SUCCESS                 |
| ALIMTALK_FAIL_SMS_OK | 알림톡 실패 → 대체 SMS 성공                    |
| ALL_FAIL             | 알림톡 실패 → SMS 실패                         |
| TIMEOUT              | 요청이 타임아웃 (결과 불명확)                  |
| DELAYED              | 접수 후 최종 결과를 N초 뒤에 반환              |
| WEBHOOK_DUP          | 같은 웹훅을 2번 보냄                           |
| WEBHOOK_REORDER      | 성공 웹훅을 먼저, 이전 단계 웹훅을 나중에 보냄 |

Mock은 자기 엔드포인트로 웹훅을 보내 실제 경로까지 함께 시험합니다.

## 3. 발송 상태

| 상태             | 순위 | 최종 여부 | 의미                                                 |
| ---------------- | ---- | --------- | ---------------------------------------------------- |
| PENDING          | 0    |           | 생성됨, 처리 대기                                    |
| PROCESSING       | 1    |           | 워커가 처리 중                                       |
| ACCEPTED         | 2    |           | 업체 접수 완료 (최종 결과 대기)                      |
| UNKNOWN          | 2    |           | 요청 결과를 알 수 없음 → 조회 또는 관리자 확인       |
| ALIMTALK_FAILED  | 3    |           | 알림톡 최종 실패 확인                                |
| SMS_PENDING      | 4    |           | 대체 문자 접수·대기                                  |
| ALIMTALK_SUCCESS | 9    | ✔         |                                                      |
| SMS_SUCCESS      | 9    | ✔         |                                                      |
| SMS_FAILED       | 9    | ✔         | 알림톡과 문자 모두 실패 → 관리자 화면에 경고         |
| FAILED           | 9    | ✔         | 발송 불가 (설정 오류, 상한 초과 등)                  |
| SKIPPED          | 9    | ✔         | 재검증 결과 불필요해서 발송하지 않음 **[추가 제안]** |

**역행 방지 규칙**: `UPDATE … SET status=?, status_rank=? WHERE id=? AND status_rank < ?`

- 최종 상태(순위 9)는 바뀌지 않습니다.
- 웹훅이 늦게 오거나 순서가 바뀌어도 이전 단계로 돌아가지 않습니다.
- 예외: 관리자가 UNKNOWN 건을 처리할 때는 이력을 남기고 직접 반영합니다.

## 4. 처리 흐름

```
[API 트랜잭션]  상태 변경 + outbox INSERT(PENDING)  ── COMMIT
                                         │
[워커 루프 1초] SELECT … WHERE status='PENDING' AND next_attempt_at<=now
               ORDER BY id LIMIT 10 FOR UPDATE SKIP LOCKED
               → PROCESSING, locked_by, lease_until=now+60s
                                         │
               ① 재검증 (아래 5절) ── 불필요하면 SKIPPED
               ② 발송 모드·상한 검사 ── TEST 모드에서 허용 번호가 아니거나 상한 초과면 FAILED(사유 기록)
               ③ request_sent_at 기록 (커밋) → 업체 호출 (timeout 10초)
                     ├ ACCEPTED → ACCEPTED, providerMessageId 저장
                     ├ REJECTED → ALIMTALK_FAILED → 대체 판단
                     └ 타임아웃 → UNKNOWN (재전송 금지)
                                         │
[결과 수신]    웹훅 또는 조회(ACCEPTED/UNKNOWN 건을 30초 간격으로 getMessageStatus)
               ├ 알림톡 성공 → ALIMTALK_SUCCESS
               ├ 알림톡 실패 + 업체 자동대체(autoFallback) → SMS_PENDING → 업체 결과 대기
               ├ 알림톡 실패 + 자체 대체 → SMS_PENDING → sendSms (같은 규칙 적용)
               └ 문자 결과 → SMS_SUCCESS / SMS_FAILED
```

- **업체 자동대체와 자체 대체는 동시에 쓰지 않습니다.** `capabilities.autoFallback`이 true이면 자체 sendSms 경로를 막습니다.
- SMS/LMS 구분: 대체 문자가 90바이트(EUC-KR 기준)를 넘으면 LMS로 보냅니다. 정확한 기준은 업체 정책에 맞춰 Adapter에서 조정합니다.

## 5. 발송 직전 재검증

| 메시지            | 발송 조건 (하나라도 어긋나면 SKIPPED)                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------- |
| REGISTERED        | 대기 건이 활성 상태                                                                               |
| CALLED / RECALLED | 상태가 CALLED이고 `call_count == expect_call_count` (그 사이 맨 뒤로 이동, 취소, 재호출이 없었음) |
| CANCELLED         | 상태가 CANCELLED                                                                                  |
| 공통              | `phone_hash == expect_phone_hash` (번호가 바뀌지 않음), 행사 ACTIVE, 개인정보 미파기              |

## 6. 중복 발송 방지 장치

1. **Outbox UNIQUE(idempotency_key)**: 같은 사건으로 작업이 두 번 생기지 않습니다.
2. **SKIP LOCKED + lease**: 같은 작업을 워커 둘이 동시에 처리하지 않습니다.
3. **request_sent_at**: 업체로 요청을 한 번이라도 보낸 작업은 자동으로 다시 보내지 않습니다. 조회 API로 확인하거나 관리자가 판단합니다.
4. **업체 측 멱등키**: 업체가 지원하면 idempotency_key를 업체 요청에 같이 보냅니다.
5. **재호출은 새 작업**: 키 자체가 다르므로(`RECALLED:{id}:{n}`) 기존 작업 재시도와 구분됩니다.

## 7. 워커 재시작 시 복구

| 재시작 시점의 상태                           | 처리                                               |
| -------------------------------------------- | -------------------------------------------------- |
| PROCESSING, lease 만료, request_sent_at 없음 | PENDING으로 되돌림 (아직 보내지 않았으므로 안전)   |
| PROCESSING, lease 만료, request_sent_at 있음 | UNKNOWN → 조회 API로 확인                          |
| ACCEPTED, SMS_PENDING                        | 조회 대상에 계속 포함                              |
| UNKNOWN 상태로 10분 경과, 조회 불가          | needs_review=true → 관리자 화면에 "발송 확인 필요" |

## 8. 웹훅

- 인증: 업체가 제공하는 서명 검증 방식을 우선 사용하고, 없으면 URL 비밀 경로와 허용 IP를 조합합니다(업체 확정 후 결정).
- 원문(raw body)을 보존해 서명을 검증합니다. 검증에 실패하면 401을 반환하고 기록만 남깁니다.
- `UNIQUE(provider, webhook_event_id)`로 중복을 무시합니다. 업체가 이벤트 ID를 주지 않으면 (메시지ID + 상태 + 시각)의 해시를 사용합니다.
- 상태 반영은 3절의 순위 규칙을 따릅니다.

## 9. 템플릿과 변수

| 변수          | 소스                                                                  |
| ------------- | --------------------------------------------------------------------- |
| 행사명        | events.name                                                           |
| 체험부스명    | events.booth_name                                                     |
| 대기번호      | ticket_number                                                         |
| 앞 대기 인원  | 발송 시점 계산                                                        |
| 예상 대기시간 | 발송 시점 계산                                                        |
| 대기 현황 URL | `{PUBLIC_BASE_URL}/queue/{원본 토큰}` (public_token_encrypted 복호화) |

- 알림톡은 **승인된 템플릿 코드와 변수 구조 그대로** 보냅니다. 본문을 임의로 바꾸지 않으며, 설정 화면에서는 승인 본문을 읽기 전용으로 보여줍니다.
- 대체 문자 문구는 별도로 관리하며 `{queueUrl}`이 없으면 저장할 수 없습니다.
- 광고성 문구는 넣지 않습니다(정보성 메시지만).

## 10. 발송 모드

| 모드        | 동작                                                                                                         |
| ----------- | ------------------------------------------------------------------------------------------------------------ |
| MOCK (기본) | MockProvider만 사용                                                                                          |
| TEST        | 실제 업체로 보내되, 허용된 테스트 번호에게만 발송하고 나머지는 FAILED(TEST_MODE_BLOCKED)                     |
| LIVE        | 실제 발송. 환경변수 `MESSAGE_LIVE_ALLOWED=true` + SUPER_ADMIN 비밀번호 재확인 + 감사 로그가 모두 있어야 켜짐 |

API Key, Secret, 발신번호, 발신 프로필 키는 **환경변수에만** 둡니다. 설정 화면에서는 "설정됨/미설정" 여부만 보여줍니다.

## 11. 사전 준비 (운영자)

- 카카오톡 비즈니스 채널 개설과 발신 프로필 등록
- 템플릿 4종 심사 (REGISTERED, CALLED, RECALLED, CANCELLED). 웹링크 버튼 도메인 포함. 심사 기간은 업체와 카카오 정책에 따라 다름
- 문자 발신번호 사전 등록
- 메시지 업체에 처리위탁 관련 사항을 동의서에 반영 (D-9)
