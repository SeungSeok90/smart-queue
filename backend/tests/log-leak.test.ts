import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { keysFromEnv } from '../src/lib/pii-crypto.js';
import { REDACT_PATHS } from '../src/lib/logger.js';
import { mockWebhookSecret } from '../src/messaging/providers/index.js';
import { MockMessageProvider } from '../src/messaging/providers/mock-provider.js';
import { MessageSettings } from '../src/messaging/settings.js';
import { MessageWorker } from '../src/workers/message-worker.js';
import {
  createActiveEvent,
  createAdmin,
  createTestDb,
  resetDb,
  TEST_PASSWORD,
  testEnv,
} from './helpers.js';

const db = createTestDb();
const env = testEnv();
afterAll(async () => {
  await db.$disconnect();
});
beforeEach(async () => {
  await resetDb(db);
});

/** 운영과 같은 마스킹 규칙으로, 가장 자세한(trace) 수준의 로그를 메모리에 모음 */
function captureLogger() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      lines.push(String(chunk));
      cb();
    },
  });
  const logger = pino(
    { level: 'trace', redact: { paths: REDACT_PATHS, censor: '[REDACTED]' } },
    stream,
  );
  return { logger, text: () => lines.join('') };
}

describe('로그 속 개인정보·비밀키 노출 검사', () => {
  it('등록·조회·로그인·운영·엑셀·발송·오류 전 과정의 로그에 민감정보가 남지 않는다', async () => {
    const cap = captureLogger();
    const { app } = createApp({ env, db, logger: cap.logger });
    const ev = await createActiveEvent(db);
    await createAdmin(db, 'sa1', 'SUPER_ADMIN');

    const phone = '01012345678';
    const reg = await request(app).post(`/api/public/events/${ev.publicId}/register`).send({
      phone: '010-1234-5678',
      consentAgreed: true,
      consentVersion: 'v1',
      source: 'MOBILE',
      clientRequestId: randomUUID(),
    });
    const token = reg.body.data.queueToken as string;
    await request(app).get(`/api/public/queue/${token}`);
    await request(app).get(`/q/${token}`);
    await request(app).get(`/api/public/queue/${'B'.repeat(22)}`); // 없는 토큰 (404)

    const agent = request.agent(app);
    const login = await agent
      .post('/api/auth/login')
      .send({ username: 'sa1', password: TEST_PASSWORD });
    await agent.post('/api/auth/login').send({ username: 'sa1', password: 'Wrong-pass-99' });
    const csrf = login.body.data.csrfToken as string;
    const cookie = String((login.headers['set-cookie'] as unknown as string[])[0])
      .split(';')[0]!
      .split('=')[1]!;
    await agent.get(`/api/admin/queue?q=${phone}`);
    await agent.post('/api/admin/queue/call-next').set('X-CSRF-Token', csrf);
    await agent.post('/api/admin/settings/export').set('X-CSRF-Token', csrf).send({
      eventId: ev.id,
      type: 'queue',
      unmasked: true,
      reason: '테스트',
      password: TEST_PASSWORD,
    });
    await agent
      .patch(`/api/admin/queue/999999/phone`)
      .set('X-CSRF-Token', csrf)
      .send({ phone: '01099998888' });
    await request(app)
      .post('/api/webhooks/messages/mock')
      .set('x-mock-signature', 'bad')
      .send('{"x":1}');
    await request(app)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send('{bad json');

    // 발송 워커 (실패·응답 없음 포함)
    const settings = new MessageSettings(db, 0);
    for (const scenario of ['FAIL', 'TIMEOUT'] as const) {
      const worker = new MessageWorker({
        db,
        keys: keysFromEnv(env),
        publicBaseUrl: env.PUBLIC_BASE_URL,
        providers: {
          MOCK: new MockMessageProvider({
            scenario: () => scenario,
            webhookSecret: mockWebhookSecret(env.INTERNAL_NOTIFY_SECRET),
          }),
        },
        settings,
        liveAllowed: false,
        notifier: { messageChanged: () => undefined },
        logger: cap.logger,
      });
      await worker.tick();
    }

    const logs = cap.text();
    expect(logs.length).toBeGreaterThan(1000); // 실제로 로그가 쌓였는지
    const forbidden: [string, string][] = [
      ['전화번호', phone],
      ['전화번호(하이픈)', '010-1234-5678'],
      ['수정 시도 번호', '01099998888'],
      ['조회 토큰', token],
      ['비밀번호', TEST_PASSWORD],
      ['틀린 비밀번호', 'Wrong-pass-99'],
      ['CSRF 토큰', csrf],
      ['세션 쿠키', decodeURIComponent(cookie)],
      ['SESSION_SECRET', env.SESSION_SECRET],
      ['PHONE_ENC_KEY', env.PHONE_ENC_KEY],
      ['PHONE_HMAC_KEY', env.PHONE_HMAC_KEY],
      ['TOKEN_ENC_KEY', env.TOKEN_ENC_KEY],
      ['INTERNAL_NOTIFY_SECRET', env.INTERNAL_NOTIFY_SECRET],
    ];
    for (const [label, value] of forbidden) {
      expect(logs.includes(value), `${label}가 로그에 남음`).toBe(false);
    }
    expect(logs).toContain('[REDACTED]');
  });
});

describe('서버 재시작 후 대기열 유지', () => {
  it('서버(앱)를 새로 띄워도 대기열·호출 상태·발송 작업이 그대로 이어진다', async () => {
    const ev = await createActiveEvent(db);
    await createAdmin(db, 'op1');
    const first = createApp({ env, db, logger: pino({ level: 'silent' }) }).app;
    for (let i = 0; i < 3; i++) {
      await request(first)
        .post(`/api/public/events/${ev.publicId}/register`)
        .send({
          phone: `0102222000${i}`,
          consentAgreed: true,
          consentVersion: 'v1',
          source: 'KIOSK',
          clientRequestId: randomUUID(),
        });
    }
    const a1 = request.agent(first);
    const csrf = (
      await a1.post('/api/auth/login').send({ username: 'op1', password: TEST_PASSWORD })
    ).body.data.csrfToken;
    await a1.post('/api/admin/queue/call-next').set('X-CSRF-Token', csrf);

    // "재시작": 새 앱 인스턴스 (메모리 상태 없음)
    const second = createApp({ env, db, logger: pino({ level: 'silent' }) }).app;
    const a2 = request.agent(second);
    const csrf2 = (
      await a2.post('/api/auth/login').send({ username: 'op1', password: TEST_PASSWORD })
    ).body.data.csrfToken;
    const d = (await a2.get('/api/admin/dashboard')).body.data;
    expect(d.current).toMatchObject({ ticketNumber: 1, status: 'CALLED' });
    expect(d.stats).toMatchObject({ waiting: 2, called: 1 });
    expect(await db.messageOutbox.count({ where: { status: 'PENDING' } })).toBe(4); // 등록 3 + 호출 1
    // 재시작 후에도 동시 호출 차단 규칙 유지, 다음 번호도 이어서 발급
    expect(
      (await a2.post('/api/admin/queue/call-next').set('X-CSRF-Token', csrf2)).body.error.code,
    ).toBe('ACTIVE_CALL_EXISTS');
    const next = await request(second).post(`/api/public/events/${ev.publicId}/register`).send({
      phone: '01022229999',
      consentAgreed: true,
      consentVersion: 'v1',
      source: 'KIOSK',
      clientRequestId: randomUUID(),
    });
    expect(next.body.data.ticketNumber).toBe(4);
  });
});
