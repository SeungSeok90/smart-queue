import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createLogger } from '../src/lib/logger.js';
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
afterAll(async () => {
  await db.$disconnect();
});
beforeEach(async () => {
  await resetDb(db);
});

type App = ReturnType<typeof buildApp>['app'];

async function registerMobile(app: App, publicId: string, i: number) {
  const r = await request(app)
    .post(`/api/public/events/${publicId}/register`)
    .send({
      phone: `010${String(30_000_000 + i).slice(-8)}`,
      consentAgreed: true,
      consentVersion: 'v1',
      source: 'MOBILE',
      clientRequestId: randomUUID(),
    });
  return r.body.data.queueToken as string;
}

async function admin(app: App) {
  await createAdmin(db, 'op1');
  const agent = request.agent(app);
  const csrf = (
    await agent.post('/api/auth/login').send({ username: 'op1', password: TEST_PASSWORD })
  ).body.data.csrfToken as string;
  return (url: string, body: object = {}) => agent.post(url).set('X-CSRF-Token', csrf).send(body);
}

describe('개인 대기현황 조회', () => {
  it('내 대기번호·앞 대기 인원·예상 시간·현재 호출 번호를 보여주고 개인정보는 포함하지 않는다', async () => {
    const ev = await createActiveEvent(db, { averageServiceMinutes: 3, noticeText: '5분 내 방문' });
    const { app } = buildApp(db);
    const tokens = [];
    for (let i = 0; i < 4; i++) tokens.push(await registerMobile(app, ev.publicId, i));
    const post = await admin(app);
    await post('/api/admin/queue/call-next'); // 1번 호출

    const r = await request(app).get(`/api/public/queue/${tokens[3]}`);
    expect(r.status).toBe(200);
    expect(r.body.data.entry).toMatchObject({
      ticketNumber: 4,
      status: 'WAITING',
      aheadCount: 2, // 2번, 3번
      estimatedWaitMinutes: 9, // (2 + 호출 중 1) × 3분
      cancellable: true,
    });
    expect(r.body.data.now).toEqual({ callingTicket: 1, inProgressTicket: null });
    expect(r.body.data.event).toMatchObject({ name: '테스트 행사', noticeText: '5분 내 방문' });
    expect(JSON.stringify(r.body)).not.toMatch(/010|phone|publicId|"id"/);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['x-robots-tag']).toContain('noindex');
    expect(r.headers['referrer-policy']).toBe('no-referrer');
  });

  it('호출된 방문자는 앞 인원·예상 시간 없이 CALLED 상태, 취소 불가', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    const t = await registerMobile(app, ev.publicId, 1);
    await (
      await admin(app)
    )('/api/admin/queue/call-next');
    const r = await request(app).get(`/api/public/queue/${t}`);
    expect(r.body.data.entry).toMatchObject({
      status: 'CALLED',
      aheadCount: null,
      estimatedWaitMinutes: null,
      cancellable: false,
    });
  });

  it('맨 뒤로 이동하면 대기번호는 같고 앞 인원이 바뀐다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    const t1 = await registerMobile(app, ev.publicId, 1);
    await registerMobile(app, ev.publicId, 2);
    await registerMobile(app, ev.publicId, 3);
    const post = await admin(app);
    const c = (await post('/api/admin/queue/call-next')).body.data;
    await post(`/api/admin/queue/${c.id}/move-to-end`);
    const r = await request(app).get(`/api/public/queue/${t1}`);
    expect(r.body.data.entry).toMatchObject({ ticketNumber: 1, status: 'WAITING', aheadCount: 2 });
  });

  it('없는 토큰·형식이 틀린 토큰은 404', async () => {
    await createActiveEvent(db);
    const { app } = buildApp(db);
    expect((await request(app).get(`/api/public/queue/${'A'.repeat(22)}`)).status).toBe(404);
    expect((await request(app).get('/api/public/queue/short')).status).toBe(404);
  });

  it('토큰 무작위 대입: 한도를 넘으면 없는 토큰은 429, 올바른 토큰은 계속 조회된다 (행사장 공용 IP 보호)', async () => {
    const ev = await createActiveEvent(db);
    const { app } = createApp({
      env: testEnv(),
      db,
      logger: createLogger('silent'),
      tokenMissLimit: { limit: 5, windowMs: 60_000 },
    });
    const valid = await registerMobile(app, ev.publicId, 1);
    const guess = () =>
      request(app).get(`/api/public/queue/${randomUUID().replace(/-/g, '').slice(0, 22)}`);
    for (let i = 0; i < 5; i++) expect((await guess()).status).toBe(404);
    const blocked = await guess();
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
    expect((await guess()).status).toBe(429);
    // 같은 IP의 다른 방문자는 정상 조회
    expect((await request(app).get(`/api/public/queue/${valid}`)).status).toBe(200);
  });
});

describe('방문자 직접 취소', () => {
  it('대기 중이면 취소되고, 같은 번호로 다시 등록할 수 있다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    const t = await registerMobile(app, ev.publicId, 1);
    const r = await request(app).post(`/api/public/queue/${t}/cancel`);
    expect(r.status).toBe(200);
    expect(r.body.data.entry).toMatchObject({
      status: 'CANCELLED',
      cancellable: false,
      cancelReason: 'VISITOR',
    });

    const e = await db.queueEntry.findFirstOrThrow();
    expect(e.activeDedupKey).toBeNull();
    expect(e.publicTokenEncrypted).toBeNull();
    const h = await db.queueHistory.findFirstOrThrow({ where: { action: 'CANCEL' } });
    expect(h).toMatchObject({ actorType: 'VISITOR', adminUserId: null, fromStatus: 'WAITING' });

    // 취소 후에도 최종 상태는 조회 가능
    expect((await request(app).get(`/api/public/queue/${t}`)).body.data.entry.status).toBe(
      'CANCELLED',
    );
    expect(await registerMobile(app, ev.publicId, 1)).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it('호출 이후에는 직접 취소할 수 없고 담당자에게 요청하도록 안내한다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    const t = await registerMobile(app, ev.publicId, 1);
    await (
      await admin(app)
    )('/api/admin/queue/call-next');
    const r = await request(app).post(`/api/public/queue/${t}/cancel`);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('INVALID_TRANSITION');
    expect(r.body.error.message).toContain('담당자');
  });

  it('이미 취소된 건을 다시 취소하면 409', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    const t = await registerMobile(app, ev.publicId, 1);
    await request(app).post(`/api/public/queue/${t}/cancel`);
    expect((await request(app).post(`/api/public/queue/${t}/cancel`)).status).toBe(409);
  });

  it('동시에 여러 번 취소해도 이력은 1건', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    const t = await registerMobile(app, ev.publicId, 1);
    const rs = await Promise.all(
      Array.from({ length: 5 }, () => request(app).post(`/api/public/queue/${t}/cancel`)),
    );
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await db.queueHistory.count({ where: { action: 'CANCEL' } })).toBe(1);
  });

  it('취소 안내 발송 설정이 켜져 있으면 취소 메시지 작업을 만든다', async () => {
    const ev = await createActiveEvent(db, { sendCancelMessage: true });
    const { app } = buildApp(db);
    const t = await registerMobile(app, ev.publicId, 1);
    await request(app).post(`/api/public/queue/${t}/cancel`);
    expect(await db.messageOutbox.count({ where: { messageType: 'CANCELLED' } })).toBe(1);
  });
});
