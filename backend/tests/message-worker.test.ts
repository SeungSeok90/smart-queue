import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createLogger } from '../src/lib/logger.js';
import { hashPhone, keysFromEnv } from '../src/lib/pii-crypto.js';
import { OutboxStore } from '../src/messaging/outbox-store.js';
import { mockWebhookSecret } from '../src/messaging/providers/index.js';
import {
  MockMessageProvider,
  type MockScenario,
} from '../src/messaging/providers/mock-provider.js';
import { MessageSettings } from '../src/messaging/settings.js';
import { MessageWorker } from '../src/workers/message-worker.js';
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
const env = testEnv();
const keys = keysFromEnv(env);

afterAll(async () => {
  await db.$disconnect();
});
beforeEach(async () => {
  await resetDb(db);
});

type App = ReturnType<typeof buildApp>['app'];

function harness(opts: { scenario?: MockScenario; liveAllowed?: boolean; delayMs?: number } = {}) {
  let offset = 0;
  const nowMs = () => Date.now() + offset;
  let scenario: MockScenario = opts.scenario ?? 'SUCCESS';
  const notified: number[] = [];
  const mock = new MockMessageProvider({
    scenario: () => scenario,
    webhookSecret: mockWebhookSecret(env.INTERNAL_NOTIFY_SECRET),
    now: nowMs,
    delayMs: opts.delayMs,
  });
  const providers: Record<string, MockMessageProvider> = { MOCK: mock };
  const settings = new MessageSettings(db, 0);
  const make = (id: string) =>
    new MessageWorker({
      db,
      keys,
      publicBaseUrl: 'https://q.example.kr',
      providers,
      settings,
      liveAllowed: opts.liveAllowed ?? false,
      notifier: { messageChanged: (i) => notified.push(i) },
      logger: createLogger('silent'),
      workerId: id,
      now: () => new Date(nowMs()),
      sendTimeoutMs: 2_000,
    });
  return {
    mock,
    providers,
    notified,
    worker: make('w1'),
    make,
    advance: (ms: number) => (offset += ms),
    setScenario: (s: MockScenario) => (scenario = s),
  };
}

function phoneOf(i: number) {
  return `010${String(50_000_000 + i).slice(-8)}`;
}

async function register(
  app: App,
  publicId: string,
  i: number,
  source: 'KIOSK' | 'MOBILE' = 'KIOSK',
) {
  const r = await request(app)
    .post(`/api/public/events/${publicId}/register`)
    .send({
      phone: phoneOf(i),
      consentAgreed: true,
      consentVersion: 'v1',
      source,
      clientRequestId: randomUUID(),
    });
  return r.body.data as { ticketNumber: number; queueToken?: string };
}

async function admin(app: App, role: 'OPERATOR' | 'SUPER_ADMIN' = 'OPERATOR', name = 'op1') {
  await createAdmin(db, name, role);
  const agent = request.agent(app);
  const csrf = (
    await agent.post('/api/auth/login').send({ username: name, password: TEST_PASSWORD })
  ).body.data.csrfToken as string;
  return {
    get: (u: string) => agent.get(u),
    post: (u: string, b: object = {}) => agent.post(u).set('X-CSRF-Token', csrf).send(b),
    patch: (u: string, b: object = {}) => agent.patch(u).set('X-CSRF-Token', csrf).send(b),
  };
}

const outboxOf = (type: string) =>
  db.messageOutbox.findFirstOrThrow({ where: { messageType: type as never } });

describe('기본 발송', () => {
  it('등록 완료 문자: 링크(/q/22자) 포함 단문으로 보내고, 조회로 최종 성공을 확인한다', async () => {
    const ev = await createActiveEvent(db, { boothName: '타로부스' });
    const { app } = buildApp(db);
    const reg = await register(app, ev.publicId, 1, 'MOBILE');
    const h = harness();

    await h.worker.tick();
    expect(h.mock.sent).toHaveLength(1);
    const sent = h.mock.sent[0]!;
    expect(sent.to).toBe(phoneOf(1));
    expect(sent.text).toBe(
      `[타로부스] 1번 등록완료. 현황: https://q.example.kr/q/${reg.queueToken}`,
    );
    expect(sent.channel).toBe('SMS');
    let o = await outboxOf('REGISTERED');
    expect(o).toMatchObject({
      status: 'ACCEPTED',
      provider: 'MOCK',
      channel: 'SMS',
      attemptCount: 1,
    });
    expect(o.requestSentAt).not.toBeNull();

    h.advance(3_100);
    await h.worker.tick();
    o = await outboxOf('REGISTERED');
    expect(o).toMatchObject({ status: 'SMS_SUCCESS', statusRank: 9 });
    expect(o.finalizedAt).not.toBeNull();
    expect(h.notified).toContain(o.id);

    // 발송 기록에 전화번호·문구·링크가 남지 않는다
    const logs = JSON.stringify(await db.messageLog.findMany());
    expect(logs).not.toMatch(/010\d{8}|\/q\/|등록완료/);
    expect(logs).toContain('"bytes"');
  });

  it('태블릿 등록에도(토큰을 화면에 보여주지 않아도) 문자에는 링크가 들어간다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    await register(app, ev.publicId, 1, 'KIOSK');
    const h = harness();
    await h.worker.tick();
    expect(h.mock.sent[0]!.text).toMatch(/https:\/\/q\.example\.kr\/q\/[A-Za-z0-9_-]{22}$/);
  });

  it('호출·재호출 문자: "차례. 부스로 와주세요" + 링크, 재호출은 별도 작업으로 다시 발송', async () => {
    const ev = await createActiveEvent(db, { boothName: '타로부스' });
    const { app } = buildApp(db);
    await register(app, ev.publicId, 1);
    const a = await admin(app);
    const h = harness();
    await h.worker.tick(); // 등록 문자
    const c = (await a.post('/api/admin/queue/call-next')).body.data;
    await h.worker.tick();
    await a.post(`/api/admin/queue/${c.id}/recall`);
    await h.worker.tick();
    expect(h.mock.sent.map((s) => s.idempotencyKey)).toEqual([
      `REGISTERED:${c.id}`,
      `CALLED:${c.id}:1`,
      `RECALLED:${c.id}:2`,
    ]);
    expect(h.mock.sent[1]!.text).toMatch(
      /^\[타로부스\] 1번 차례\. 부스로 와주세요 https:\/\/q\.example\.kr\/q\/[A-Za-z0-9_-]{22}$/,
    );
    expect(h.mock.sent[2]!.text).toBe(h.mock.sent[1]!.text);
  });

  it('취소 안내 문자(설정 켜짐)는 링크 없이 보낸다', async () => {
    const ev = await createActiveEvent(db, { sendCancelMessage: true, boothName: '타로부스' });
    const { app } = buildApp(db);
    const reg = await register(app, ev.publicId, 1, 'MOBILE');
    await request(app).post(`/api/public/queue/${reg.queueToken}/cancel`);
    const h = harness();
    await h.worker.tick();
    expect(h.mock.sent.map((s) => s.text)).toEqual(['[타로부스] 1번 대기가 취소되었습니다']);
    expect((await outboxOf('REGISTERED')).status).toBe('SKIPPED');
  });

  it('90바이트를 넘으면 장문(LMS)으로 보낸다', async () => {
    const ev = await createActiveEvent(db, { boothName: '연말 행사 특별 타로 체험 부스 2관' });
    const { app } = buildApp(db);
    await register(app, ev.publicId, 1);
    const h = harness();
    await h.worker.tick();
    expect(h.mock.sent[0]!.channel).toBe('LMS');
    expect((await outboxOf('REGISTERED')).channel).toBe('LMS');
  });

  it('행사별 문구가 등록되어 있으면 그 문구를 쓴다', async () => {
    const ev = await createActiveEvent(db, { boothName: '타로부스' });
    await db.messageTemplate.create({
      data: {
        eventId: ev.id,
        messageType: 'REGISTERED',
        provider: 'SMS',
        smsText: '{booth} {ticket}번 접수 {link}',
      },
    });
    const { app } = buildApp(db);
    await register(app, ev.publicId, 1);
    const h = harness();
    await h.worker.tick();
    expect(h.mock.sent[0]!.text).toMatch(/^타로부스 1번 접수 https:/);
  });
});

describe('실패·결과 불명확', () => {
  it('업체가 최종 실패를 알리면 SMS_FAILED, 대시보드 경고 수가 늘어난다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    await register(app, ev.publicId, 1);
    const h = harness({ scenario: 'FAIL' });
    await h.worker.tick();
    h.advance(3_100);
    await h.worker.tick();
    expect(await outboxOf('REGISTERED')).toMatchObject({
      status: 'SMS_FAILED',
      lastErrorCode: 'MOCK_FAILED',
    });
    const a = await admin(app);
    expect((await a.get('/api/admin/dashboard')).body.data.messageAlerts).toBe(1);
  });

  it('접수 거부(번호 오류 등)는 바로 FAILED', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    await register(app, ev.publicId, 1);
    const h = harness({ scenario: 'REJECTED' });
    await h.worker.tick();
    expect(await outboxOf('REGISTERED')).toMatchObject({
      status: 'FAILED',
      lastErrorCode: 'MOCK_INVALID_NUMBER',
    });
  });

  it('응답 없음(타임아웃): 자동 재전송하지 않고, 조회로 접수 여부를 확인해 성공 처리', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    await register(app, ev.publicId, 1);
    const h = harness({ scenario: 'TIMEOUT' });
    await h.worker.tick();
    expect(await outboxOf('REGISTERED')).toMatchObject({
      status: 'UNKNOWN',
      lastErrorCode: 'TIMEOUT',
    });
    await h.worker.tick(); // 조회 시각 전에는 아무것도 하지 않음
    h.advance(3_100);
    h.setScenario('SUCCESS');
    await h.worker.tick();
    expect((await outboxOf('REGISTERED')).status).toBe('SMS_SUCCESS');
    expect(h.mock.sent).toHaveLength(1); // 재전송 없음
  });

  it('응답 없음 + 업체에도 기록 없음: 재전송 없이 10분 뒤 "확인 필요"로 표시', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    await register(app, ev.publicId, 1);
    const h = harness({ scenario: 'TIMEOUT_LOST' });
    await h.worker.tick();
    for (let i = 0; i < 3; i++) {
      h.advance(31_000);
      await h.worker.tick();
    }
    expect(await outboxOf('REGISTERED')).toMatchObject({ status: 'UNKNOWN', needsReview: false });
    h.advance(10 * 60_000);
    await h.worker.tick();
    expect(await outboxOf('REGISTERED')).toMatchObject({ status: 'UNKNOWN', needsReview: true });
    expect(h.mock.sent).toHaveLength(0);
  });

  it('결과 지연: 접수 상태를 유지하다가 나중 조회에서 성공 반영', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    await register(app, ev.publicId, 1);
    const h = harness({ scenario: 'DELAYED', delayMs: 20_000 });
    await h.worker.tick();
    h.advance(3_100);
    await h.worker.tick();
    expect((await outboxOf('REGISTERED')).status).toBe('ACCEPTED');
    h.advance(30_100);
    await h.worker.tick();
    expect((await outboxOf('REGISTERED')).status).toBe('SMS_SUCCESS');
  });
});

describe('중복 발송 방지·재시작 복구', () => {
  it('워커 2개가 동시에 처리해도 같은 문자는 한 번만 보낸다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    for (let i = 0; i < 20; i++) await register(app, ev.publicId, i);
    const h = harness();
    const w2 = h.make('w2');
    for (let i = 0; i < 3; i++) await Promise.all([h.worker.tick(), w2.tick()]);
    const keysSent = h.mock.sent.map((s) => s.idempotencyKey);
    expect(keysSent).toHaveLength(20);
    expect(new Set(keysSent).size).toBe(20);
  });

  it('처리 중 워커가 멈춘 작업: 업체 요청 전이면 다시 발송 대기로 복구해 한 번 보낸다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    await register(app, ev.publicId, 1);
    const h = harness();
    const o = await outboxOf('REGISTERED');
    await db.messageOutbox.update({
      where: { id: o.id },
      data: {
        status: 'PROCESSING',
        statusRank: 1,
        lockedBy: 'dead-worker',
        leaseUntil: new Date(Date.now() - 1_000),
      },
    });
    await h.worker.tick();
    expect(h.mock.sent).toHaveLength(1);
    expect((await outboxOf('REGISTERED')).status).toBe('ACCEPTED');
  });

  it('처리 중 워커가 멈춘 작업: 업체 요청 후였다면 재전송하지 않고 확인 필요(UNKNOWN)로 조회', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    await register(app, ev.publicId, 1);
    const h = harness();
    const o = await outboxOf('REGISTERED');
    await db.messageOutbox.update({
      where: { id: o.id },
      data: {
        status: 'PROCESSING',
        statusRank: 1,
        lockedBy: 'dead-worker',
        leaseUntil: new Date(Date.now() - 1_000),
        requestSentAt: new Date(Date.now() - 5_000),
      },
    });
    await h.worker.tick();
    expect(await outboxOf('REGISTERED')).toMatchObject({
      status: 'UNKNOWN',
      lastErrorCode: 'WORKER_INTERRUPTED',
    });
    expect(h.mock.sent).toHaveLength(0);
  });

  it('호출 직후 재호출하면 이전 호출 문자는 보내지 않고 재호출 문자만 보낸다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    await register(app, ev.publicId, 1);
    const a = await admin(app);
    const c = (await a.post('/api/admin/queue/call-next')).body.data;
    await a.post(`/api/admin/queue/${c.id}/recall`);
    const h = harness();
    await h.worker.tick();
    expect(h.mock.sent.map((s) => s.idempotencyKey).sort()).toEqual([
      `RECALLED:${c.id}:2`,
      `REGISTERED:${c.id}`,
    ]);
    expect(await outboxOf('CALLED')).toMatchObject({
      status: 'SKIPPED',
      lastErrorCode: 'STALE_CALL',
    });
  });
});

describe('발송 직전 재검증 (불필요한 발송 방지)', () => {
  it('호출 후 바로 취소하면 호출·등록 문자를 보내지 않는다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    await register(app, ev.publicId, 1);
    const a = await admin(app);
    const c = (await a.post('/api/admin/queue/call-next')).body.data;
    await a.post(`/api/admin/queue/${c.id}/cancel`, { reason: 'ADMIN' });
    const h = harness();
    await h.worker.tick();
    expect(h.mock.sent).toHaveLength(0);
    expect(await outboxOf('CALLED')).toMatchObject({
      status: 'SKIPPED',
      lastErrorCode: 'STALE_CALL',
    });
  });

  it('호출 후 맨 뒤로 이동하면 호출 문자를 보내지 않는다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    await register(app, ev.publicId, 1);
    await register(app, ev.publicId, 2);
    const a = await admin(app);
    const c = (await a.post('/api/admin/queue/call-next')).body.data;
    await a.post(`/api/admin/queue/${c.id}/move-to-end`);
    const h = harness();
    await h.worker.tick();
    expect((await outboxOf('CALLED')).status).toBe('SKIPPED');
  });

  it('전화번호를 수정하면 이전 번호로 만든 문자는 보내지 않는다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    await register(app, ev.publicId, 1);
    const a = await admin(app);
    const e = await db.queueEntry.findFirstOrThrow();
    await a.patch(`/api/admin/queue/${e.id}/phone`, { phone: '01099990000' });
    const h = harness();
    await h.worker.tick();
    expect(h.mock.sent).toHaveLength(0);
    expect(await outboxOf('REGISTERED')).toMatchObject({
      status: 'SKIPPED',
      lastErrorCode: 'PHONE_CHANGED',
    });
  });
});

describe('발송 모드·제한', () => {
  it('TEST 모드: 업체가 설정되지 않으면 보내지 않는다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    await register(app, ev.publicId, 1);
    await db.systemSetting.create({ data: { key: 'message.mode', value: 'TEST' } });
    const h = harness();
    await h.worker.tick();
    expect(await outboxOf('REGISTERED')).toMatchObject({
      status: 'FAILED',
      lastErrorCode: 'PROVIDER_NOT_CONFIGURED',
    });
  });

  it('TEST 모드: 허용된 테스트 번호에만 보낸다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    await register(app, ev.publicId, 1);
    await register(app, ev.publicId, 2);
    const h = harness();
    h.providers['TESTPROV'] = h.mock;
    await db.systemSetting.createMany({
      data: [
        { key: 'message.mode', value: 'TEST' },
        { key: 'message.provider', value: 'TESTPROV' },
        {
          key: 'message.testRecipientHashes',
          value: [Buffer.from(hashPhone(phoneOf(1), keys)).toString('hex')],
        },
      ],
    });
    await h.worker.tick();
    expect(h.mock.sent.map((s) => s.to)).toEqual([phoneOf(1)]);
    const blocked = await db.messageOutbox.findFirstOrThrow({ where: { status: 'FAILED' } });
    expect(blocked.lastErrorCode).toBe('TEST_MODE_BLOCKED');
  });

  it('LIVE 모드는 환경변수로 허용하지 않으면 보내지 않는다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    await register(app, ev.publicId, 1);
    const h = harness({ liveAllowed: false });
    h.providers['REAL'] = h.mock;
    await db.systemSetting.createMany({
      data: [
        { key: 'message.mode', value: 'LIVE' },
        { key: 'message.provider', value: 'REAL' },
      ],
    });
    await h.worker.tick();
    expect(await outboxOf('REGISTERED')).toMatchObject({
      status: 'FAILED',
      lastErrorCode: 'LIVE_NOT_ALLOWED',
    });
    expect(h.mock.sent).toHaveLength(0);
  });

  it('행사별 최대 발송량을 넘으면 보내지 않는다', async () => {
    const ev = await createActiveEvent(db, { maxMessagesPerEvent: 1 });
    const { app } = buildApp(db);
    await register(app, ev.publicId, 1);
    await register(app, ev.publicId, 2);
    const h = harness();
    await h.worker.tick();
    expect(h.mock.sent).toHaveLength(1);
    expect(await db.messageOutbox.count({ where: { lastErrorCode: 'EVENT_LIMIT' } })).toBe(1);
  });
});

describe('웹훅', () => {
  async function sentOutbox() {
    const ev = await createActiveEvent(db);
    const built = buildApp(db);
    await register(built.app, ev.publicId, 1);
    const h = harness();
    await h.worker.tick();
    const o = await outboxOf('REGISTERED');
    const post = (body: object, sig?: string) => {
      const raw = JSON.stringify(body);
      return request(built.app)
        .post('/api/webhooks/messages/mock')
        .set('content-type', 'application/json')
        .set('x-mock-signature', sig ?? h.mock.sign(raw))
        .send(raw);
    };
    return { o, post, app: built.app };
  }

  it('서명이 맞는 성공 웹훅을 반영한다', async () => {
    const { o, post } = await sentOutbox();
    const r = await post({ eventId: 'e1', messageId: o.providerMessageId, status: 'DELIVERED' });
    expect(r.status).toBe(200);
    expect((await outboxOf('REGISTERED')).status).toBe('SMS_SUCCESS');
  });

  it('같은 웹훅을 두 번 받아도 한 번만 기록·반영한다', async () => {
    const { o, post } = await sentOutbox();
    const body = { eventId: 'dup-1', messageId: o.providerMessageId, status: 'DELIVERED' };
    await post(body);
    const second = await post(body);
    expect(second.status).toBe(200);
    expect(await db.messageLog.count({ where: { kind: 'WEBHOOK' } })).toBe(1);
  });

  it('순서가 바뀌어 늦게 온 "접수" 웹훅이 성공 상태를 되돌리지 못한다', async () => {
    const { o, post } = await sentOutbox();
    await post({ eventId: 'a', messageId: o.providerMessageId, status: 'DELIVERED' });
    await post({ eventId: 'b', messageId: o.providerMessageId, status: 'ACCEPTED' });
    await post({ eventId: 'c', messageId: o.providerMessageId, status: 'FAILED' });
    expect((await outboxOf('REGISTERED')).status).toBe('SMS_SUCCESS');
  });

  it('서명이 틀리면 403, 모르는 업체는 404', async () => {
    const { o, post, app } = await sentOutbox();
    expect(
      (await post({ eventId: 'x', messageId: o.providerMessageId, status: 'DELIVERED' }, 'bad'))
        .status,
    ).toBe(403);
    expect((await request(app).post('/api/webhooks/messages/unknown').send('{}')).status).toBe(404);
    expect((await outboxOf('REGISTERED')).status).toBe('ACCEPTED');
  });
});

describe('상태 역행 방지', () => {
  it('최종 상태 이후에는 어떤 상태로도 바뀌지 않는다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    await register(app, ev.publicId, 1);
    const store = new OutboxStore(db);
    const o = await outboxOf('REGISTERED');
    expect(await store.setStatus(o.id, 'SMS_SUCCESS')).toBe(true);
    expect(await store.setStatus(o.id, 'ACCEPTED')).toBe(false);
    expect(await store.setStatus(o.id, 'SMS_FAILED')).toBe(false);
    expect((await outboxOf('REGISTERED')).status).toBe('SMS_SUCCESS');
  });
});

describe('발송 내역 API', () => {
  it('목록·상세는 번호를 마스킹하고, 확인 필요 건만 따로 볼 수 있다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    await register(app, ev.publicId, 1);
    await register(app, ev.publicId, 2);
    const h = harness({ scenario: 'TIMEOUT_LOST' });
    await h.worker.tick();
    const a = await admin(app);
    const all = (await a.get('/api/admin/messages')).body.data;
    expect(all).toHaveLength(2);
    expect(all[0]).toMatchObject({
      type: 'REGISTERED',
      status: 'UNKNOWN',
      phoneMasked: expect.stringMatching(/^010-\*\*\*\*-\d{4}$/),
    });
    expect((await a.get('/api/admin/messages?status=ALERT')).body.data).toHaveLength(2);
    expect((await a.get('/api/admin/messages?status=SMS_SUCCESS')).body.data).toHaveLength(0);
    const detail = (await a.get(`/api/admin/messages/${all[0].id}`)).body.data;
    expect(detail.logs.map((l: { kind: string }) => l.kind)).toEqual(['REQUEST', 'RESPONSE']);
    expect(JSON.stringify(detail)).not.toMatch(/010\d{8}|\/q\//);
  });

  it('확인 필요 건은 최고관리자만 "발송됨/실패"로 처리할 수 있다', async () => {
    const ev = await createActiveEvent(db);
    const { app } = buildApp(db);
    await register(app, ev.publicId, 1);
    const h = harness({ scenario: 'TIMEOUT_LOST' });
    await h.worker.tick();
    const o = await outboxOf('REGISTERED');
    const op = await admin(app, 'OPERATOR', 'op1');
    expect((await op.post(`/api/admin/messages/${o.id}/resolve`, { result: 'SENT' })).status).toBe(
      403,
    );
    const sa = await admin(app, 'SUPER_ADMIN', 'sa1');
    const r = await sa.post(`/api/admin/messages/${o.id}/resolve`, { result: 'SENT' });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ status: 'SMS_SUCCESS', lastErrorCode: 'MANUAL_CONFIRMED' });
    expect(
      (await sa.post(`/api/admin/messages/${o.id}/resolve`, { result: 'FAILED' })).status,
    ).toBe(409);
    expect(await db.auditLog.count({ where: { action: 'MESSAGE_RESOLVE' } })).toBe(1);
  });
});

describe('워커 → backend 내부 알림', () => {
  it('비밀값이 없거나 틀리면 거부한다', async () => {
    const { app } = buildApp(db);
    expect((await request(app).post('/internal/notify').send({ outboxId: 1 })).status).toBe(403);
    expect(
      (
        await request(app)
          .post('/internal/notify')
          .set('x-internal-secret', 'wrong')
          .send({ outboxId: 1 })
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .post('/internal/notify')
          .set('x-internal-secret', env.INTERNAL_NOTIFY_SECRET)
          .send({ outboxId: 1 })
      ).status,
    ).toBe(200);
  });
});

describe('발송 우선순위', () => {
  it('등록 안내가 밀려 있어도 호출 문자를 먼저 보낸다', async () => {
    const ev = await createActiveEvent(db, { maxWaitingCount: 1000 });
    const { app } = buildApp(db);
    for (let i = 0; i < 30; i++) await register(app, ev.publicId, i);
    const a = await admin(app);
    const c = (await a.post('/api/admin/queue/call-next')).body.data;
    const h = harness();
    await h.worker.tick(); // 한 묶음(20건)만 처리
    // 등록 안내 30건 뒤에 생긴 호출 문자가 첫 묶음 20건 안에 들어 있어야 함
    expect(h.mock.sent).toHaveLength(20);
    expect(h.mock.sent.map((s) => s.idempotencyKey)).toContain(`CALLED:${c.id}:1`);
  });
});

describe('동시 발송 중 한도', () => {
  it('동시에 5건씩 보내도 행사 최대 발송 건수를 넘지 않는다', async () => {
    const ev = await createActiveEvent(db, { maxMessagesPerEvent: 3 });
    const { app } = buildApp(db);
    for (let i = 0; i < 12; i++) await register(app, ev.publicId, i);
    const h = harness();
    await Promise.all([h.worker.tick(), h.make('w2').tick()]);
    expect(h.mock.sent).toHaveLength(3);
    expect(await db.messageOutbox.count({ where: { lastErrorCode: 'EVENT_LIMIT' } })).toBe(9);
  });
});
