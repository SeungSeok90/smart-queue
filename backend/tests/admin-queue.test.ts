import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { decrypt, keysFromEnv } from '../src/lib/pii-crypto.js';
import {
  buildApp,
  createActiveEvent,
  createAdmin,
  createTestDb,
  resetDb,
  TEST_PASSWORD,
  testEnv,
} from './helpers.js';

const db = createTestDb();
const keys = keysFromEnv(testEnv());

afterAll(async () => {
  await db.$disconnect();
});
beforeEach(async () => {
  await resetDb(db);
});

type App = ReturnType<typeof buildApp>['app'];

async function adminSession(
  app: App,
  username = 'op1',
  role: 'OPERATOR' | 'SUPER_ADMIN' = 'OPERATOR',
) {
  await createAdmin(db, username, role);
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').send({ username, password: TEST_PASSWORD });
  const csrf = res.body.data.csrfToken as string;
  return {
    get: (url: string) => agent.get(url),
    post: (url: string, body: object = {}) => agent.post(url).set('X-CSRF-Token', csrf).send(body),
    patch: (url: string, body: object = {}) =>
      agent.patch(url).set('X-CSRF-Token', csrf).send(body),
  };
}

function phoneOf(i: number) {
  return `010${String(10_000_000 + i).slice(-8)}`;
}

async function setup(n = 3, overrides = {}) {
  const ev = await createActiveEvent(db, overrides);
  const { app } = buildApp(db);
  for (let i = 0; i < n; i++) {
    await request(app)
      .post(`/api/public/events/${ev.publicId}/register`)
      .send({
        phone: phoneOf(i),
        consentAgreed: true,
        consentVersion: 'v1',
        source: 'KIOSK',
        clientRequestId: randomUUID(),
      });
  }
  const admin = await adminSession(app);
  return { ev, app, admin };
}

async function entryByTicket(ticketNumber: number) {
  return db.queueEntry.findFirstOrThrow({ where: { ticketNumber } });
}

describe('순차 호출', () => {
  it('등록 순서대로 1명씩 호출하고, 호출 시간·횟수·메시지 작업을 기록한다', async () => {
    const { admin } = await setup(3);
    const res = await admin.post('/api/admin/queue/call-next');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      ticketNumber: 1,
      status: 'CALLED',
      callCount: 1,
      phoneMasked: '010-****-0000',
    });
    expect(res.body.data.calledAt).toBeTruthy();
    expect(JSON.stringify(res.body)).not.toMatch(/0100000000/);

    const outbox = await db.messageOutbox.findMany({ where: { messageType: 'CALLED' } });
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ status: 'PENDING', expectCallCount: 1, trigger: 'AUTO' });
    expect(outbox[0]!.idempotencyKey).toBe(`CALLED:${res.body.data.id}:1`);

    const history = await db.queueHistory.findFirstOrThrow({ where: { action: 'CALL' } });
    expect(history).toMatchObject({
      fromStatus: 'WAITING',
      toStatus: 'CALLED',
      actorType: 'ADMIN',
    });
    expect(history.adminUserId).not.toBeNull();
    expect(await db.auditLog.count({ where: { action: 'CALL_NEXT' } })).toBe(1);
  });

  it('정상 흐름: 호출 → 방문 확인 → 이용 완료 → 다음 호출', async () => {
    const { admin } = await setup(2);
    const called = (await admin.post('/api/admin/queue/call-next')).body.data;
    const started = await admin.post(`/api/admin/queue/${called.id}/start`);
    expect(started.body.data).toMatchObject({ status: 'IN_PROGRESS' });
    expect(started.body.data.startedAt).toBeTruthy();
    const done = await admin.post(`/api/admin/queue/${called.id}/complete`);
    expect(done.body.data).toMatchObject({ status: 'COMPLETED' });

    const e = await entryByTicket(1);
    expect(e.activeDedupKey).toBeNull();
    expect(e.publicTokenEncrypted).toBeNull();

    const next = await admin.post('/api/admin/queue/call-next');
    expect(next.body.data.ticketNumber).toBe(2);
  });

  it('호출 중인 방문자가 있으면 다음 호출을 막는다', async () => {
    const { admin } = await setup(3);
    await admin.post('/api/admin/queue/call-next');
    const res = await admin.post('/api/admin/queue/call-next');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ACTIVE_CALL_EXISTS');
  });

  it('이용 중인 방문자가 있으면 다음 호출을 막는다', async () => {
    const { admin } = await setup(3);
    const c = (await admin.post('/api/admin/queue/call-next')).body.data;
    await admin.post(`/api/admin/queue/${c.id}/start`);
    expect((await admin.post('/api/admin/queue/call-next')).body.error.code).toBe(
      'ACTIVE_CALL_EXISTS',
    );
  });

  it('대기자가 없으면 409 QUEUE_EMPTY', async () => {
    const { admin } = await setup(0);
    expect((await admin.post('/api/admin/queue/call-next')).body.error.code).toBe('QUEUE_EMPTY');
  });

  it('여러 관리자가 동시에 호출해도 1명만 호출된다', async () => {
    const { app } = await setup(5);
    const admins = await Promise.all([1, 2, 3].map((i) => adminSession(app, `multi${i}`)));
    const results = await Promise.all(
      admins.flatMap((a) => Array.from({ length: 4 }, () => a.post('/api/admin/queue/call-next'))),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(11);
    expect(await db.queueEntry.count({ where: { status: 'CALLED' } })).toBe(1);
    expect(await db.messageOutbox.count({ where: { messageType: 'CALLED' } })).toBe(1);
  });

  it('호출 버튼을 연속으로 눌러도 1명만 호출된다', async () => {
    const { admin } = await setup(5);
    const results = await Promise.all(
      Array.from({ length: 10 }, () => admin.post('/api/admin/queue/call-next')),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await db.queueEntry.count({ where: { status: 'CALLED' } })).toBe(1);
  });
});

describe('미방문자 처리', () => {
  it('재호출: 상태는 CALLED 유지, 호출 횟수 증가, 별도 메시지 작업(MANUAL) 생성', async () => {
    const { admin } = await setup(1);
    const c = (await admin.post('/api/admin/queue/call-next')).body.data;
    const r = await admin.post(`/api/admin/queue/${c.id}/recall`);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ status: 'CALLED', callCount: 2 });
    expect(new Date(r.body.data.lastCalledAt).getTime()).toBeGreaterThanOrEqual(
      new Date(c.lastCalledAt).getTime(),
    );
    expect(r.body.data.calledAt).toBe(c.calledAt);
    const recall = await db.messageOutbox.findFirstOrThrow({ where: { messageType: 'RECALLED' } });
    expect(recall).toMatchObject({
      trigger: 'MANUAL',
      idempotencyKey: `RECALLED:${c.id}:2`,
      expectCallCount: 2,
    });
    expect(recall.requestedBy).not.toBeNull();
  });

  it('재호출 제한을 넘으면 409 RECALL_LIMIT', async () => {
    const { admin } = await setup(1, { maxRecallsPerEntry: 2 });
    const c = (await admin.post('/api/admin/queue/call-next')).body.data;
    expect((await admin.post(`/api/admin/queue/${c.id}/recall`)).status).toBe(200);
    expect((await admin.post(`/api/admin/queue/${c.id}/recall`)).status).toBe(200);
    const third = await admin.post(`/api/admin/queue/${c.id}/recall`);
    expect(third.status).toBe(409);
    expect(third.body.error.code).toBe('RECALL_LIMIT');
  });

  it('맨 뒤로 이동: 대기번호·등록시간은 유지하고 실제 순서만 맨 뒤로', async () => {
    const { admin } = await setup(3);
    const c = (await admin.post('/api/admin/queue/call-next')).body.data;
    const before = await entryByTicket(1);
    const r = await admin.post(`/api/admin/queue/${c.id}/move-to-end`);
    expect(r.body.data).toMatchObject({ ticketNumber: 1, status: 'WAITING', order: 3 });
    expect(r.body.data.registeredAt).toBe(before.registeredAt.toISOString());

    const after = await entryByTicket(1);
    expect(after.queuePosition).toBe(4);
    expect(after.ticketNumber).toBe(1);

    const h = await db.queueHistory.findFirstOrThrow({ where: { action: 'MOVE_TO_END' } });
    expect(h.detail).toEqual({ fromPosition: 1, toPosition: 4 });

    // 다음 호출은 2번 → 3번 → (맨 뒤로 간) 1번 순서
    const order: number[] = [];
    for (let i = 0; i < 3; i++) {
      const n = (await admin.post('/api/admin/queue/call-next')).body.data;
      order.push(n.ticketNumber);
      await admin.post(`/api/admin/queue/${n.id}/start`);
      await admin.post(`/api/admin/queue/${n.id}/complete`);
    }
    expect(order).toEqual([2, 3, 1]);
  });

  it('미방문 취소: 사유·담당자를 기록하고 같은 번호로 다시 등록할 수 있다', async () => {
    const { admin, app, ev } = await setup(1);
    const c = (await admin.post('/api/admin/queue/call-next')).body.data;
    const r = await admin.post(`/api/admin/queue/${c.id}/cancel`, {
      reason: 'NO_SHOW',
      note: '5분 미방문',
    });
    expect(r.body.data).toMatchObject({ status: 'CANCELLED', cancelReason: 'NO_SHOW' });
    const e = await entryByTicket(1);
    expect(e.activeDedupKey).toBeNull();
    expect(e.cancelNote).toBe('5분 미방문');
    // 취소 안내 메시지는 기본 설정(발송 안 함)이므로 작업 없음
    expect(await db.messageOutbox.count({ where: { messageType: 'CANCELLED' } })).toBe(0);

    const again = await request(app)
      .post(`/api/public/events/${ev.publicId}/register`)
      .send({
        phone: phoneOf(0),
        consentAgreed: true,
        consentVersion: 'v1',
        source: 'KIOSK',
        clientRequestId: randomUUID(),
      });
    expect(again.status).toBe(201);
  });

  it('취소 안내 발송 설정이 켜져 있으면 취소 메시지 작업을 만든다', async () => {
    const { admin } = await setup(1, { sendCancelMessage: true });
    const e = await entryByTicket(1);
    await admin.post(`/api/admin/queue/${e.id}/cancel`, { reason: 'ADMIN' });
    expect(await db.messageOutbox.count({ where: { messageType: 'CANCELLED' } })).toBe(1);
  });

  it('취소 사유가 없으면 400', async () => {
    const { admin } = await setup(1);
    const e = await entryByTicket(1);
    expect((await admin.post(`/api/admin/queue/${e.id}/cancel`, {})).status).toBe(400);
  });
});

describe('잘못된 상태 전환 차단', () => {
  it.each([
    ['start', 'WAITING'],
    ['complete', 'WAITING'],
    ['recall', 'WAITING'],
    ['move-to-end', 'WAITING'],
    ['complete', 'CALLED'],
  ])('%s 은(는) %s 상태에서 409 INVALID_TRANSITION', async (action, status) => {
    const { admin } = await setup(1);
    const e = await entryByTicket(1);
    if (status === 'CALLED') await admin.post('/api/admin/queue/call-next');
    const r = await admin.post(`/api/admin/queue/${e.id}/${action}`);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('INVALID_TRANSITION');
  });

  it('완료·취소된 건은 다시 활성화할 수 없다', async () => {
    const { admin } = await setup(1);
    const c = (await admin.post('/api/admin/queue/call-next')).body.data;
    await admin.post(`/api/admin/queue/${c.id}/start`);
    await admin.post(`/api/admin/queue/${c.id}/complete`);
    for (const a of ['start', 'recall', 'move-to-end', 'complete']) {
      expect((await admin.post(`/api/admin/queue/${c.id}/${a}`)).body.error.code).toBe(
        'INVALID_TRANSITION',
      );
    }
    expect(
      (await admin.post(`/api/admin/queue/${c.id}/cancel`, { reason: 'ADMIN' })).body.error.code,
    ).toBe('INVALID_TRANSITION');
  });

  it('화면에서 본 상태(version)가 바뀌었으면 409 STALE_STATE', async () => {
    const { admin } = await setup(1);
    const c = (await admin.post('/api/admin/queue/call-next')).body.data;
    await admin.post(`/api/admin/queue/${c.id}/recall`, { expectedVersion: c.version });
    const stale = await admin.post(`/api/admin/queue/${c.id}/start`, {
      expectedVersion: c.version,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('STALE_STATE');
  });

  it('다른 행사의 대기 건이나 없는 ID는 404', async () => {
    const { admin } = await setup(0);
    expect((await admin.post('/api/admin/queue/999999/start')).status).toBe(404);
    expect((await admin.post('/api/admin/queue/abc/start')).status).toBe(404);
  });
});

describe('전화번호 수정', () => {
  it('번호를 바꾸면 암호문·해시·끝자리가 갱신되고 이력에는 끝 4자리만 남는다', async () => {
    const { admin } = await setup(1);
    const e = await entryByTicket(1);
    const r = await admin.patch(`/api/admin/queue/${e.id}/phone`, { phone: '010-7777-8888' });
    expect(r.status).toBe(200);
    expect(r.body.data.phoneMasked).toBe('010-****-8888');
    const after = await entryByTicket(1);
    expect(decrypt(after.phoneEncrypted!, keys.phoneEncKey)).toBe('01077778888');
    expect(Buffer.from(after.activeDedupKey!).equals(Buffer.from(after.phoneHash!))).toBe(true);
    const h = await db.queueHistory.findFirstOrThrow({ where: { action: 'PHONE_UPDATE' } });
    expect(h.detail).toEqual({ fromLast4: '0000', toLast4: '8888' });
  });

  it('다른 활성 등록과 같은 번호로는 바꿀 수 없다', async () => {
    const { admin } = await setup(2);
    const e = await entryByTicket(1);
    const r = await admin.patch(`/api/admin/queue/${e.id}/phone`, { phone: phoneOf(1) });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('DUPLICATE_ACTIVE');
  });

  it('잘못된 번호는 400', async () => {
    const { admin } = await setup(1);
    const e = await entryByTicket(1);
    expect(
      (await admin.patch(`/api/admin/queue/${e.id}/phone`, { phone: '0111234' })).body.error.code,
    ).toBe('INVALID_PHONE');
  });
});

describe('수동 등록 · 등록 일시 중지', () => {
  it('수동 등록은 출처 ADMIN으로 기록하고 조회 토큰을 반환하지 않는다', async () => {
    const { admin } = await setup(0);
    const r = await admin.post('/api/admin/queue', {
      phone: '010-3333-4444',
      consentConfirmed: true,
      clientRequestId: randomUUID(),
    });
    expect(r.status).toBe(201);
    expect(r.body.data).toEqual({ ticketNumber: 1 });
    const e = await entryByTicket(1);
    expect(e.registrationSource).toBe('ADMIN');
    const h = await db.queueHistory.findFirstOrThrow({ where: { action: 'REGISTER' } });
    expect(h.actorType).toBe('ADMIN');
    expect(h.adminUserId).not.toBeNull();
  });

  it('동의 확인 없이는 수동 등록할 수 없다', async () => {
    const { admin } = await setup(0);
    const r = await admin.post('/api/admin/queue', {
      phone: '01033334444',
      clientRequestId: randomUUID(),
    });
    expect(r.status).toBe(400);
  });

  it('등록 일시 중지 중·정원 초과에도 수동 등록은 가능하다', async () => {
    const { admin } = await setup(1, { maxWaitingCount: 1, registrationEnabled: false });
    const r = await admin.post('/api/admin/queue', {
      phone: '01033334444',
      consentConfirmed: true,
      clientRequestId: randomUUID(),
    });
    expect(r.status).toBe(201);
  });

  it('신규 등록 일시 중지·재개가 방문자 등록에 즉시 반영된다', async () => {
    const { admin, app, ev } = await setup(0);
    const pause = await admin.patch('/api/admin/events/current/registration', { enabled: false });
    expect(pause.body.data).toEqual({ registrationEnabled: false });
    const reg = () =>
      request(app).post(`/api/public/events/${ev.publicId}/register`).send({
        phone: '01011112222',
        consentAgreed: true,
        consentVersion: 'v1',
        source: 'MOBILE',
        clientRequestId: randomUUID(),
      });
    expect((await reg()).body.error.code).toBe('REGISTRATION_CLOSED');
    await admin.patch('/api/admin/events/current/registration', { enabled: true });
    expect((await reg()).status).toBe(201);
    expect(
      await db.auditLog.count({
        where: { action: { in: ['REGISTRATION_PAUSED', 'REGISTRATION_RESUMED'] } },
      }),
    ).toBe(2);
  });
});

describe('대시보드 · 목록', () => {
  it('통계와 현재 호출자를 반환한다', async () => {
    const { admin } = await setup(4);
    const c = (await admin.post('/api/admin/queue/call-next')).body.data;
    await admin.post(`/api/admin/queue/${c.id}/start`);
    await admin.post(`/api/admin/queue/${c.id}/complete`);
    const c2 = (await admin.post('/api/admin/queue/call-next')).body.data;
    const e4 = await entryByTicket(4);
    await admin.post(`/api/admin/queue/${e4.id}/cancel`, { reason: 'ADMIN' });

    const d = (await admin.get('/api/admin/dashboard')).body.data;
    expect(d.stats).toMatchObject({
      total: 4,
      waiting: 1,
      called: 1,
      inProgress: 0,
      completed: 1,
      cancelled: 1,
    });
    expect(typeof d.stats.avgWaitMinutes).toBe('number');
    expect(typeof d.stats.avgServiceMinutes).toBe('number');
    expect(d.current).toMatchObject({
      id: c2.id,
      status: 'CALLED',
      lastMessage: { type: 'CALLED', status: 'PENDING' },
    });
    expect(d.event).toMatchObject({ registrationEnabled: true, name: '테스트 행사' });
    expect(JSON.stringify(d)).not.toMatch(/phoneHash|phoneEncrypted|publicToken/);
  });

  it('목록은 이용·호출 중 → 실제 대기 순서로 정렬하고 순번을 표시한다', async () => {
    const { admin } = await setup(4);
    const c = (await admin.post('/api/admin/queue/call-next')).body.data;
    await admin.post(`/api/admin/queue/${c.id}/move-to-end`);
    await admin.post('/api/admin/queue/call-next'); // 2번 호출
    const list = (await admin.get('/api/admin/queue')).body.data as {
      ticketNumber: number;
      order: number | null;
      status: string;
    }[];
    expect(list.map((e) => [e.ticketNumber, e.status, e.order])).toEqual([
      [2, 'CALLED', null],
      [3, 'WAITING', 1],
      [4, 'WAITING', 2],
      [1, 'WAITING', 3],
    ]);
  });

  it('대기번호·끝 4자리·전체 번호로 검색한다', async () => {
    const { admin } = await setup(3);
    const byTicket = (await admin.get('/api/admin/queue?q=2')).body.data;
    expect(byTicket.map((e: { ticketNumber: number }) => e.ticketNumber)).toEqual([2]);
    const byLast4 = (await admin.get('/api/admin/queue?q=0001')).body.data;
    expect(byLast4.map((e: { ticketNumber: number }) => e.ticketNumber)).toEqual([2]);
    const byFull = (await admin.get(`/api/admin/queue?q=${encodeURIComponent('010-1000-0002')}`))
      .body.data;
    expect(byFull.map((e: { ticketNumber: number }) => e.ticketNumber)).toEqual([3]);
    expect((await admin.get('/api/admin/queue?q=abc')).body.data).toEqual([]);
  });

  it('상태 필터: 완료·취소 건은 기본 목록에서 빠진다', async () => {
    const { admin } = await setup(2);
    const e = await entryByTicket(1);
    await admin.post(`/api/admin/queue/${e.id}/cancel`, { reason: 'ADMIN' });
    expect((await admin.get('/api/admin/queue')).body.data).toHaveLength(1);
    expect((await admin.get('/api/admin/queue?status=ALL')).body.data).toHaveLength(2);
    expect((await admin.get('/api/admin/queue?status=CANCELLED')).body.data).toHaveLength(1);
  });

  it('운영 중인 행사가 없으면 404 안내', async () => {
    const { admin } = await setup(0);
    await db.event.updateMany({ data: { status: 'CLOSED', activeMarker: null } });
    const r = await admin.get('/api/admin/dashboard');
    expect(r.status).toBe(404);
    expect(r.body.error.message).toContain('운영 중인 행사');
  });
});

describe('권한', () => {
  it('로그인하지 않으면 모든 관리자 대기열 API가 401', async () => {
    const { app } = await setup(0);
    for (const [m, u] of [
      ['get', '/api/admin/dashboard'],
      ['get', '/api/admin/queue'],
      ['post', '/api/admin/queue/call-next'],
      ['post', '/api/admin/queue/1/cancel'],
      ['patch', '/api/admin/queue/1/phone'],
    ] as const) {
      expect((await request(app)[m](u)).status).toBe(401);
    }
  });

  it('OPERATOR도 대기열 운영 기능을 사용할 수 있다', async () => {
    const { admin } = await setup(1);
    expect((await admin.post('/api/admin/queue/call-next')).status).toBe(200);
  });
});
