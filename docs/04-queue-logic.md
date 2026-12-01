# 04. 대기열 상태 및 비즈니스 로직

## 1. 상태

| 상태        | 의미      | 활성 여부 |
| ----------- | --------- | --------- |
| WAITING     | 대기 중   | 활성      |
| CALLED      | 호출 중   | 활성      |
| IN_PROGRESS | 이용 중   | 활성      |
| COMPLETED   | 이용 완료 | 종료      |
| CANCELLED   | 취소      | 종료      |

## 2. 상태 전이표

```mermaid
stateDiagram-v2
    [*] --> WAITING: 등록
    WAITING --> CALLED: 다음 호출
    WAITING --> CANCELLED: 취소(방문자/담당자)
    CALLED --> CALLED: 재호출
    CALLED --> IN_PROGRESS: 방문 확인
    CALLED --> WAITING: 맨 뒤로 이동
    CALLED --> CANCELLED: 취소
    IN_PROGRESS --> COMPLETED: 이용 완료
    IN_PROGRESS --> CANCELLED: 취소
    COMPLETED --> [*]
    CANCELLED --> [*]
```

| 동작          | 허용되는 현재 상태           | 결과 상태   | 수행자        | 메시지                                            |
| ------------- | ---------------------------- | ----------- | ------------- | ------------------------------------------------- |
| 등록          | —                            | WAITING     | 방문자/담당자 | REGISTERED                                        |
| 다음 호출     | WAITING (가장 앞 1명)        | CALLED      | 담당자        | CALLED                                            |
| 재호출        | CALLED                       | CALLED      | 담당자        | RECALLED (별도 작업)                              |
| 방문 확인     | CALLED                       | IN_PROGRESS | 담당자        | 없음                                              |
| 이용 완료     | IN_PROGRESS                  | COMPLETED   | 담당자        | 없음                                              |
| 맨 뒤로 이동  | **CALLED만**                 | WAITING     | 담당자        | 없음                                              |
| 취소 (방문자) | WAITING                      | CANCELLED   | 방문자        | 설정에 따라 CANCELLED                             |
| 취소 (담당자) | WAITING, CALLED, IN_PROGRESS | CANCELLED   | 담당자        | 설정에 따라 CANCELLED                             |
| 전화번호 수정 | WAITING, CALLED, IN_PROGRESS | 변화 없음   | 담당자        | 없음 (대기 중인 오래된 작업은 발송 직전에 재검증) |
| 계속 대기     | CALLED                       | 변화 없음   | 담당자        | 없음 (아무 작업도 하지 않음)                      |

- 위 표에 없는 요청은 서버가 `INVALID_TRANSITION`(409)으로 거부합니다.
- **COMPLETED와 CANCELLED는 다시 활성화하지 않습니다.** 재방문하면 재등록 정책에 따라 새 등록 건을 만듭니다.
- 맨 뒤로 이동은 요구사항의 허용 전이(CALLED → WAITING)에 따라 CALLED 상태에서만 가능합니다. WAITING 상태에서 순서를 바꾸는 기능은 요구사항에 없으므로 만들지 않습니다.

## 3. 트랜잭션 처리

모든 상태 변경은 아래 형태를 따릅니다.

```
BEGIN
  SELECT * FROM events WHERE id = ? FOR UPDATE      -- 행사 제어 레코드 잠금 (직렬화)
  SELECT * FROM queue_entries WHERE id = ? FOR UPDATE
  상태·행사·권한 검증
  UPDATE queue_entries …
  INSERT queue_histories …
  INSERT message_outbox …   (필요한 경우)
  INSERT audit_logs …       (관리자 작업)
COMMIT
→ 커밋 후 Socket.IO 이벤트 발행
```

- Prisma 대화형 트랜잭션(`$transaction(async tx => …)`) 안에서 `tx.$queryRaw`로 `FOR UPDATE`를 실행합니다.
- 데드락이나 잠금 대기 시간 초과(MySQL 오류 1213, 1205)가 나면 최대 3회까지 짧게 쉬었다가 재시도합니다.
- 트랜잭션 제한 시간은 5초입니다. 트랜잭션 안에서는 외부 API를 호출하지 않습니다.

### 3.1 다음 호출 (call-next)

```
BEGIN
  event = SELECT … FROM events WHERE id=? AND status='ACTIVE' FOR UPDATE
  busy  = SELECT COUNT(*) FROM queue_entries
          WHERE event_id=? AND status IN ('CALLED','IN_PROGRESS')
  if busy > 0 → ROLLBACK, 409 ACTIVE_CALL_EXISTS
  next  = SELECT … FROM queue_entries
          WHERE event_id=? AND status='WAITING'
          ORDER BY queue_position LIMIT 1 FOR UPDATE
  if none → ROLLBACK, 409 QUEUE_EMPTY
  UPDATE queue_entries SET status='CALLED', call_count=call_count+1,
         called_at=COALESCE(called_at, now), last_called_at=now, version=version+1
  INSERT queue_histories(CALL)
  INSERT message_outbox(CALLED, key='CALLED:{id}:{call_count}', expect_call_count)
  INSERT audit_logs(CALL_NEXT)
COMMIT
emit queue:called (관리자 room 전체, 해당 방문자 room), public 통계 갱신
```

- events 행을 잠그므로 **관리자 여러 명이 동시에 눌러도** 두 번째 요청은 첫 번째가 끝날 때까지 기다립니다. 그리고 `busy > 0`이 되어 거부됩니다.
- **버튼을 연속으로 눌러도** 같은 이유로 한 명만 호출됩니다. 프론트의 버튼 비활성화는 보조 수단일 뿐입니다.

### 3.2 등록 (register)

```
입력 검증 (Zod): phone, consent=true, consentVersion, clientRequestId(UUID)
BEGIN
  event = SELECT … WHERE public_id=? FOR UPDATE
  검증: status='ACTIVE', now BETWEEN starts_at AND ends_at, registration_enabled
  같은 client_request_id가 이미 있으면 → 기존 결과 반환 (멱등)
  재등록 정책: 같은 phone_hash의 COMPLETED/CANCELLED 건이 있고 허용 안 함 → 409 REREGISTER_NOT_ALLOWED
  정원: WAITING 수 >= max_waiting_count → 409 QUEUE_FULL
  ticket = event.next_ticket_number; pos = event.next_queue_position
  UPDATE events SET next_ticket_number+1, next_queue_position+1
  INSERT queue_entries (active_dedup_key = phone_hash)   ← 중복이면 UNIQUE 위반
  INSERT consent_logs, queue_histories(REGISTER), message_outbox(REGISTERED)
COMMIT
UNIQUE 위반(uq_active_phone) → 409 DUPLICATE_ACTIVE
```

- 등록 응답
  - KIOSK: 대기번호만 반환합니다.
  - MOBILE: 대기번호와 조회 토큰을 반환합니다.
  - ADMIN: 대기번호를 반환합니다.
- **중복일 때는 기존 등록의 토큰이나 대기번호를 반환하지 않습니다.**

### 3.3 맨 뒤로 이동 (move-to-end)

```
BEGIN
  event FOR UPDATE, entry FOR UPDATE
  entry.status == 'CALLED' 확인
  UPDATE queue_entries SET status='WAITING', queue_position = event.next_queue_position
  UPDATE events SET next_queue_position+1
  INSERT queue_histories(MOVE_TO_END, detail: {fromPosition, toPosition})
COMMIT
```

ticket_number와 registered_at은 바꾸지 않습니다. 아직 발송 전인 CALLED/RECALLED 작업은 워커가 발송 직전 재검증할 때 SKIPPED 처리됩니다.

### 3.4 재호출 (recall)

- 조건: CALLED 상태이고, call_count - 1 < max_recalls_per_entry
- call_count를 1 늘리고 last_called_at을 갱신합니다.
- Outbox에 `RECALLED:{id}:{call_count}` 작업(MANUAL, requested_by)을 생성합니다. 기존 작업을 재시도하는 것이 아니라 새 작업입니다.

### 3.5 전화번호 수정

- 새 번호를 정규화합니다. 같은 행사의 다른 활성 건과 phone_hash가 겹치면 `DUPLICATE_ACTIVE`로 거부합니다(UNIQUE 제약으로도 보장).
- phone_encrypted, phone_hash, phone_last4, active_dedup_key를 갱신하고, 이력에는 끝 4자리만 남깁니다.

## 4. 대기 순서와 예상 대기시간

- **앞 대기 인원** = 같은 행사에서 WAITING이면서 queue_position이 나보다 작은 건수
- **진행 중 보정** = CALLED 또는 IN_PROGRESS인 사람이 있으면 1, 없으면 0
- **예상 대기시간(분)** = ceil((앞 대기 인원 + 진행 중 보정) × average_service_minutes)
  - [임시값] IN_PROGRESS인 사람은 이미 이용한 시간을 빼서 보정할 수도 있지만, 단순함과 일관성을 위해 1명분으로 계산합니다.
- 화면 문구는 "약 N분 (예상치이며 실제와 다를 수 있습니다)"입니다.
- 내가 CALLED 상태이면 "지금 부스로 와 주세요"를 표시하고 대기시간은 숨깁니다.
- 공개 화면의 "현재 대기 인원"은 WAITING 건수, "예상 대기시간"은 맨 뒤에 새로 등록하는 사람 기준입니다.

## 5. 관리자 통계 정의

| 항목                     | 계산                                                 |
| ------------------------ | ---------------------------------------------------- |
| 전체 등록                | 행사의 전체 건수                                     |
| 대기/호출/이용/완료/취소 | 상태별 건수                                          |
| 평균 대기시간            | 이용을 시작한 건의 (started_at - registered_at) 평균 |
| 평균 이용시간            | 완료된 건의 (completed_at - started_at) 평균         |
