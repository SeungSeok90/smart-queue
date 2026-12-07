import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { decrypt, hashToken, keysFromEnv } from '../src/lib/pii-crypto.js';
import { createLogger } from '../src/lib/logger.js';
import { buildApp, createActiveEvent, createTestDb, resetDb, testEnv } from './helpers.js';

const db = createTestDb();
const keys = keysFromEnv(testEnv());

afterAll(async () => {
  await db.$disconnect();
});

beforeEach(async () => {
  await resetDb(db);
});

type App = ReturnType<typeof buildApp>['app'];

function body(overrides: Record<string, unknown> = {}) {
  return {
    phone: '010-1234-5678',
    consentAgreed: true,
    consentVersion: 'v1',
    source: 'KIOSK',
    clientRequestId: randomUUID(),
    ...overrides,
  };
}

function register(app: App, publicId: string, overrides: Record<string, unknown> = {}) {
  return request(app).post(`/api/public/events/${publicId}/register`).send(body(overrides));
}

function phoneOf(i: number) {
  return `010${String(10_000_000 + i).slice(-8)}`;
}

describe('정상 등록', () => {
  it('태블릿 등록: 대기번호만 반환하고 조회 토큰은 노출하지 않는다', async () => {
    const ev = await createActiveEvent(db, { ticketStartNumber: 101, nextTicketNumber: 101 });
    const { app } = buildApp(db);
    const res = await register(app, ev.publicId);
    expect(res.status).toBe(201);
    expect(res.body.data).toEqual({ ticketNumber: 101 });
    expect(JSON.stringify(res.body)).not.toContain('5678');

    const entry = await db.queueEntry.findFirstOrThrow();
    expect(entry).toMatchObject({
      status: 'WAITING',
      registrationSource: 'KIOSK',
      ticketNumber: 101,
      queuePosition: 1,
      phoneLast4: '5678',
      callCount: 0,
    });
    // 전화번호 원문이 DB에 저장되지 않고, 복호화하면 정규화된 번호가 나온다
    expect(Buffer.from(entry.phoneEncrypted!).toString('latin1')).not.toContain('01012345678');
    expect(decrypt(entry.phoneEncrypted!, keys.phoneEncKey)).toBe('01012345678');
    expect(Buffer.from(entry.activeDedupKey!).equals(Buffer.from(entry.phoneHash!))).toBe(true);

    // 동의 기록, 이력, 등록 완료 메시지 작업이 같은 트랜잭션으로 생성된다
    const consent = await db.consentLog.findFirstOrThrow();
    expect(consent).toMatchObject({ consentVersion: 'v1', registrationSource: 'KIOSK' });
    expect(consent.consentTextSha256).toMatch(/^[0-9a-f]{64}$/);
    const history = await db.queueHistory.findFirstOrThrow();
    expect(history).toMatchObject({
      action: 'REGISTER',
      toStatus: 'WAITING',
      actorType: 'VISITOR',
    });
    const outbox = await db.messageOutbox.findFirstOrThrow();
    expect(outbox).toMatchObject({
      messageType: 'REGISTERED',
      status: 'PENDING',
      idempotencyKey: `REGISTERED:${entry.id}`,
      trigger: 'AUTO',
    });
  });

  it('모바일 등록: 22자 조회 토큰을 반환하고 DB에는 해시만 저장한다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    const res = await register(app, ev.publicId, { source: 'MOBILE' });
    expect(res.status).toBe(201);
    const token = res.body.data.queueToken as string;
    expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/);

    const entry = await db.queueEntry.findFirstOrThrow();
    expect(entry.registrationSource).toBe('MOBILE');
    expect(Buffer.from(entry.publicTokenHash).equals(Buffer.from(hashToken(token)))).toBe(true);
    expect(Buffer.from(entry.publicTokenHash).toString('latin1')).not.toContain(token);
    expect(decrypt(entry.publicTokenEncrypted!, keys.tokenEncKey)).toBe(token);
  });

  it('하이픈·공백이 있어도 정규화해 저장한다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    expect((await register(app, ev.publicId, { phone: ' 010 9876-5432 ' })).status).toBe(201);
    const entry = await db.queueEntry.findFirstOrThrow();
    expect(decrypt(entry.phoneEncrypted!, keys.phoneEncKey)).toBe('01098765432');
  });

  it('등록할 때마다 대기번호와 순서가 1씩 증가한다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    for (let i = 0; i < 3; i++) await register(app, ev.publicId, { phone: phoneOf(i) });
    const entries = await db.queueEntry.findMany({ orderBy: { id: 'asc' } });
    expect(entries.map((e) => e.ticketNumber)).toEqual([1, 2, 3]);
    expect(entries.map((e) => e.queuePosition)).toEqual([1, 2, 3]);
  });
});

describe('입력 검증', () => {
  it.each(['011-1234-5678', '010-123-4567', '0101234567899', 'abc', ''])(
    '잘못된 전화번호(%s)는 400 INVALID_PHONE',
    async (phone) => {
      const ev = await createActiveEvent(db);
      const { app } = buildApp(db);
      const res = await register(app, ev.publicId, { phone });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_PHONE');
      expect(await db.queueEntry.count()).toBe(0);
    },
  );

  it('개인정보 미동의는 400 CONSENT_REQUIRED', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    const res = await register(app, ev.publicId, { consentAgreed: false });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('CONSENT_REQUIRED');
  });

  it('동의서 버전이 다르면(화면을 연 뒤 변경) 거부한다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    const res = await register(app, ev.publicId, { consentVersion: 'old' });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('새로고침');
  });

  it('공개 API로는 ADMIN 출처 등록을 할 수 없다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    expect((await register(app, ev.publicId, { source: 'ADMIN' })).status).toBe(400);
  });

  it('clientRequestId가 UUID가 아니면 거부한다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    expect((await register(app, ev.publicId, { clientRequestId: 'x' })).status).toBe(400);
  });
});

describe('중복 등록 방지', () => {
  it('같은 번호가 대기 중이면 409이고 기존 등록 정보를 노출하지 않는다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    const first = await register(app, ev.publicId, { source: 'MOBILE' });
    const dup = await register(app, ev.publicId, { source: 'MOBILE', phone: '01012345678' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('DUPLICATE_ACTIVE');
    expect(JSON.stringify(dup.body)).not.toContain(first.body.data.queueToken);
    expect(dup.body).not.toHaveProperty('data');
    expect(await db.queueEntry.count()).toBe(1);
  });

  it.each(['CALLED', 'IN_PROGRESS'] as const)(
    '%s 상태도 활성 등록으로 보고 차단한다',
    async (status) => {
      const ev = await createActiveEvent(db);
      const { app } = buildApp(db);
      await register(app, ev.publicId);
      await db.queueEntry.updateMany({ data: { status } });
      expect((await register(app, ev.publicId)).status).toBe(409);
    },
  );

  it('두 기기에서 같은 번호로 동시에 20번 등록해도 1건만 성공한다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db, {}, 1000);
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        register(app, ev.publicId, { source: i % 2 ? 'MOBILE' : 'KIOSK' }),
      ),
    );
    const codes = results.map((r) => r.status);
    expect(codes.filter((c) => c === 201)).toHaveLength(1);
    // 번호별 요청 제한(10분 5회)에 걸린 요청은 429, 나머지는 409
    expect(codes.every((c) => c === 201 || c === 409 || c === 429)).toBe(true);
    expect(await db.queueEntry.count()).toBe(1);
  });

  it('여러 사람이 동시에 등록해도 대기번호가 중복되지 않는다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    const results = await Promise.all(
      Array.from({ length: 40 }, (_, i) => register(app, ev.publicId, { phone: phoneOf(i) })),
    );
    expect(results.every((r) => r.status === 201)).toBe(true);
    const tickets = results.map((r) => r.body.data.ticketNumber as number).sort((a, b) => a - b);
    expect(tickets).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
  });
});

describe('버튼 연속 클릭 · 네트워크 재시도 (같은 요청 ID)', () => {
  it('같은 요청을 연속으로 보내면 1건만 등록되고 같은 결과를 돌려준다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    const b = body({ source: 'MOBILE' });
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        request(app).post(`/api/public/events/${ev.publicId}/register`).send(b),
      ),
    );
    expect(results.every((r) => r.status === 201)).toBe(true);
    expect(new Set(results.map((r) => r.body.data.ticketNumber)).size).toBe(1);
    expect(new Set(results.map((r) => r.body.data.queueToken)).size).toBe(1);
    expect(await db.queueEntry.count()).toBe(1);
    expect(await db.messageOutbox.count()).toBe(1);
  });

  it('응답을 못 받은 뒤 같은 요청을 다시 보내면 처음 결과를 확인할 수 있다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    const b = body();
    const first = await request(app).post(`/api/public/events/${ev.publicId}/register`).send(b);
    const retry = await request(app).post(`/api/public/events/${ev.publicId}/register`).send(b);
    expect(retry.status).toBe(201);
    expect(retry.body.data).toEqual(first.body.data);
  });

  it('같은 요청 ID를 다른 번호로 재사용하면 거부한다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    const id = randomUUID();
    await register(app, ev.publicId, { clientRequestId: id });
    const res = await register(app, ev.publicId, { clientRequestId: id, phone: '01099998888' });
    expect(res.status).toBe(400);
    expect(await db.queueEntry.count()).toBe(1);
  });
});

describe('행사 상태에 따른 차단', () => {
  it('최대 대기 인원을 넘으면 409 QUEUE_FULL', async () => {
    const ev = await createActiveEvent(db, { maxWaitingCount: 2 });
    const { app } = buildApp(db);
    await register(app, ev.publicId, { phone: phoneOf(1) });
    await register(app, ev.publicId, { phone: phoneOf(2) });
    const res = await register(app, ev.publicId, { phone: phoneOf(3) });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('QUEUE_FULL');
  });

  it('최대 대기 인원은 WAITING만 센다 (호출·이용 중은 제외)', async () => {
    const ev = await createActiveEvent(db, { maxWaitingCount: 1 });
    const { app } = buildApp(db);
    await register(app, ev.publicId, { phone: phoneOf(1) });
    await db.queueEntry.updateMany({ data: { status: 'CALLED' } });
    expect((await register(app, ev.publicId, { phone: phoneOf(2) })).status).toBe(201);
  });

  it('신규 등록 일시 중지 상태면 409 REGISTRATION_CLOSED', async () => {
    const ev = await createActiveEvent(db, { registrationEnabled: false });
    const { app } = buildApp(db);
    const res = await register(app, ev.publicId);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('REGISTRATION_CLOSED');
    expect(res.body.error.message).toContain('일시 중지');
  });

  it('운영 시작 전·종료 후에는 등록할 수 없다', async () => {
    const before = await createActiveEvent(db, {
      startsAt: new Date(Date.now() + 3_600_000),
      endsAt: new Date(Date.now() + 7_200_000),
    });
    const { app } = buildApp(db);
    expect((await register(app, before.publicId)).body.error.code).toBe('REGISTRATION_CLOSED');
    await db.event.update({
      where: { id: before.id },
      data: {
        startsAt: new Date(Date.now() - 7_200_000),
        endsAt: new Date(Date.now() - 3_600_000),
      },
    });
    const after = await register(app, before.publicId);
    expect(after.body.error.code).toBe('REGISTRATION_CLOSED');
    expect(after.body.error.message).toContain('마감');
  });

  it('이전 행사(종료된 행사) QR로는 등록할 수 없고 새 행사에 등록되지 않는다', async () => {
    const old = await createActiveEvent(db, { status: 'CLOSED' });
    await createActiveEvent(db);
    const { app } = buildApp(db);
    const res = await register(app, old.publicId);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('REGISTRATION_CLOSED');
    expect(await db.queueEntry.count()).toBe(0);
  });

  it('존재하지 않거나 준비 중(DRAFT)인 행사는 404', async () => {
    const draft = await createActiveEvent(db, { status: 'DRAFT' });
    const { app } = buildApp(db);
    expect((await register(app, draft.publicId)).status).toBe(404);
    expect((await register(app, 'NoSuchEventXXXXXXXXXXX')).status).toBe(404);
    expect((await register(app, 'bad-id')).status).toBe(404);
  });
});

describe('재등록 정책', () => {
  async function completeAll(status: 'COMPLETED' | 'CANCELLED') {
    await db.queueEntry.updateMany({ data: { status, activeDedupKey: null } });
  }

  it('완료 후 재등록 허용(기본)이면 새 등록 건을 만든다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    await register(app, ev.publicId);
    await completeAll('COMPLETED');
    const res = await register(app, ev.publicId);
    expect(res.status).toBe(201);
    expect(res.body.data.ticketNumber).toBe(2);
    expect(await db.queueEntry.count()).toBe(2);
  });

  it('완료 후 재등록 불허면 409 REREGISTER_NOT_ALLOWED', async () => {
    const ev = await createActiveEvent(db, { allowReregisterAfterComplete: false });
    const { app } = buildApp(db);
    await register(app, ev.publicId);
    await completeAll('COMPLETED');
    const res = await register(app, ev.publicId);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('REREGISTER_NOT_ALLOWED');
  });

  it('취소 후 재등록 불허면 409, 완료 후 정책과는 독립적이다', async () => {
    const ev = await createActiveEvent(db, { allowReregisterAfterCancel: false });
    const { app } = buildApp(db);
    await register(app, ev.publicId);
    await completeAll('CANCELLED');
    expect((await register(app, ev.publicId)).body.error.code).toBe('REREGISTER_NOT_ALLOWED');
    await completeAll('COMPLETED');
    expect((await register(app, ev.publicId)).status).toBe(201);
  });
});

describe('요청 제한', () => {
  it('같은 번호로 10분에 5회 넘게 시도하면 429', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    for (let i = 0; i < 5; i++) await register(app, ev.publicId);
    const res = await register(app, ev.publicId);
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
  });

  it('IP 기준 요청 한도를 넘으면 429', async () => {
    const ev = await createActiveEvent(db);
    const { app } = createApp({
      env: testEnv(),
      db,
      logger: createLogger('silent'),
      publicRateLimit: { read: 1000, queueRead: 1000, register: 2 },
    });
    await register(app, ev.publicId, { phone: phoneOf(1) });
    await register(app, ev.publicId, { phone: phoneOf(2) });
    expect((await register(app, ev.publicId, { phone: phoneOf(3) })).status).toBe(429);
  });
});

describe('공개 행사 정보·통계', () => {
  it('행사 정보에는 내부 ID·설정값이 없고 동의서 본문을 포함한다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    const res = await request(app).get(`/api/public/events/${ev.publicId}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      publicId: ev.publicId,
      name: '테스트 행사',
      boothName: '테스트 부스',
      consentVersion: 'v1',
      consentText: '테스트 동의서',
      status: 'ACTIVE',
    });
    expect(res.body.data).not.toHaveProperty('id');
    expect(res.body.data).not.toHaveProperty('nextTicketNumber');
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('대기 인원·예상 시간·현재 호출 번호를 계산한다', async () => {
    const ev = await createActiveEvent(db, { averageServiceMinutes: 4 });
    const { app } = buildApp(db);
    for (let i = 0; i < 4; i++) await register(app, ev.publicId, { phone: phoneOf(i) });
    await db.queueEntry.updateMany({ where: { ticketNumber: 1 }, data: { status: 'CALLED' } });

    const res = await request(app).get(`/api/public/events/${ev.publicId}/status`);
    expect(res.body.data).toEqual({
      waitingCount: 3,
      estimatedWaitMinutes: 16, // (대기 3 + 진행 중 1) × 4분
      callingTicket: 1,
      inProgressTicket: null,
      registrationOpen: true,
      closedReason: null,
    });
    expect(JSON.stringify(res.body)).not.toMatch(/010|phone/i);
  });

  it('등록 불가 사유를 알려준다', async () => {
    const ev = await createActiveEvent(db, { registrationEnabled: false });
    const { app } = buildApp(db);
    const res = await request(app).get(`/api/public/events/${ev.publicId}/status`);
    expect(res.body.data).toMatchObject({ registrationOpen: false, closedReason: 'PAUSED' });
  });

  it('종료된 행사도 안내를 위해 기본 정보를 반환한다 (등록 불가)', async () => {
    const ev = await createActiveEvent(db, { status: 'CLOSED' });
    const { app } = buildApp(db);
    expect((await request(app).get(`/api/public/events/${ev.publicId}`)).body.data.status).toBe(
      'CLOSED',
    );
    const st = await request(app).get(`/api/public/events/${ev.publicId}/status`);
    expect(st.body.data).toMatchObject({ registrationOpen: false, closedReason: 'CLOSED' });
  });
});
