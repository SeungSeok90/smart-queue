import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io as connect, type Socket } from 'socket.io-client';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildApp,
  createActiveEvent,
  createAdmin,
  createTestDb,
  resetDb,
  TEST_PASSWORD,
} from './helpers.js';

const db = createTestDb();
let server: Server;
let base: string;
let app: ReturnType<typeof buildApp>;
const sockets: Socket[] = [];

afterAll(async () => {
  await db.$disconnect();
});

beforeEach(async () => {
  await resetDb(db);
  app = buildApp(db);
  server = createServer(app.app);
  app.realtime.attach(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  sockets.splice(0).forEach((s) => s.disconnect());
  await app.realtime.close();
});

function client(
  auth: object,
  headers: Record<string, string> = {},
): Promise<{ socket: Socket; events: { name: string; data: unknown }[] }> {
  const socket = connect(base, {
    auth,
    transports: ['websocket'],
    extraHeaders: headers,
    reconnection: false,
    forceNew: true,
  });
  sockets.push(socket);
  const events: { name: string; data: unknown }[] = [];
  socket.onAny((name: string, data: unknown) => events.push({ name, data }));
  return new Promise((resolve, reject) => {
    socket.on('connect', () => resolve({ socket, events }));
    socket.on('connect_error', (err) => reject(err));
  });
}

const settle = (ms = 400) => new Promise((r) => setTimeout(r, ms));

async function registerMobile(publicId: string, i: number) {
  const r = await request(app.app)
    .post(`/api/public/events/${publicId}/register`)
    .send({
      phone: `010${String(40_000_000 + i).slice(-8)}`,
      consentAgreed: true,
      consentVersion: 'v1',
      source: 'MOBILE',
      clientRequestId: randomUUID(),
    });
  return r.body.data.queueToken as string;
}

async function adminLogin() {
  await createAdmin(db, 'op1');
  const res = await request(app.app)
    .post('/api/auth/login')
    .send({ username: 'op1', password: TEST_PASSWORD });
  const cookie = (res.headers['set-cookie'] as unknown as string[])
    .map((c) => c.split(';')[0])
    .join('; ');
  const csrf = res.body.data.csrfToken as string;
  const post = (url: string, body: object = {}) =>
    request(app.app).post(url).set('Cookie', cookie).set('X-CSRF-Token', csrf).send(body);
  return { cookie, post };
}

describe('실시간 연결 권한', () => {
  it('로그인하지 않은 관리자 연결은 거부한다', async () => {
    await createActiveEvent(db);
    await expect(client({ role: 'admin' })).rejects.toThrow('UNAUTHENTICATED');
  });

  it('잘못된 조회 토큰·행사 ID로는 연결할 수 없다', async () => {
    await createActiveEvent(db);
    await expect(client({ role: 'entry', token: 'A'.repeat(22) })).rejects.toThrow('NOT_FOUND');
    await expect(client({ role: 'public', publicId: 'NoSuchEventXXXXXXXXXXX' })).rejects.toThrow(
      'NOT_FOUND',
    );
    await expect(client({ role: 'unknown' })).rejects.toThrow();
  });

  it('다른 사이트(Origin)에서의 연결은 거부한다', async () => {
    const ev = await createActiveEvent(db);
    await expect(
      client({ role: 'public', publicId: ev.publicId }, { origin: 'https://evil.example' }),
    ).rejects.toThrow();
    await expect(
      client({ role: 'public', publicId: ev.publicId }, { origin: 'http://localhost:5173' }),
    ).resolves.toBeTruthy();
  });
});

describe('실시간 알림 전달 범위', () => {
  it('등록·호출 시 관리자·공개·해당 방문자에게만 알리고 개인정보를 담지 않는다', async () => {
    const ev = await createActiveEvent(db);
    const { cookie, post } = await adminLogin();
    const t1 = await registerMobile(ev.publicId, 1);
    const t2 = await registerMobile(ev.publicId, 2);

    const adm = await client({ role: 'admin' }, { cookie });
    const pub = await client({ role: 'public', publicId: ev.publicId });
    const me1 = await client({ role: 'entry', token: t1 });
    const me2 = await client({ role: 'entry', token: t2 });

    await registerMobile(ev.publicId, 3);
    await settle();
    expect(adm.events.map((e) => e.name)).toContain('queue:registered');
    const pubReg = pub.events.find((e) => e.name === 'queue:registered')!.data as {
      status: { waitingCount: number };
    };
    expect(pubReg.status.waitingCount).toBe(3);

    await post('/api/admin/queue/call-next');
    await settle();
    const pubCalled = pub.events.find((e) => e.name === 'queue:called')!.data as {
      ticketNumber: number;
    };
    expect(pubCalled.ticketNumber).toBe(1);
    // 1번 방문자에게만 개인 알림(queue:updated)이 간다
    expect(me1.events.some((e) => e.name === 'queue:updated')).toBe(true);
    expect(me2.events.some((e) => e.name === 'queue:updated')).toBe(false);
    // 2번 방문자도 공개 알림(queue:called)은 받아 앞 인원을 다시 조회할 수 있다
    expect(me2.events.some((e) => e.name === 'queue:called')).toBe(true);

    const all = JSON.stringify([adm.events, pub.events, me1.events, me2.events]);
    expect(all).not.toMatch(/010\d{8}|010-|phone|token/i);
  });

  it('방문자 직접 취소를 관리자·공개 화면에 실시간으로 알린다', async () => {
    const ev = await createActiveEvent(db);
    const { cookie } = await adminLogin();
    const t1 = await registerMobile(ev.publicId, 1);
    const adm = await client({ role: 'admin' }, { cookie });
    const pub = await client({ role: 'public', publicId: ev.publicId });

    await request(app.app).post(`/api/public/queue/${t1}/cancel`);
    await settle();
    expect(adm.events.map((e) => e.name)).toContain('queue:cancelled');
    expect(
      (
        pub.events.find((e) => e.name === 'queue:cancelled')!.data as {
          status: { waitingCount: number };
        }
      ).status.waitingCount,
    ).toBe(0);
  });

  it('등록 일시 중지 시 공개 화면에 등록 불가 상태를 알린다', async () => {
    const ev = await createActiveEvent(db);
    await createAdmin(db, 'op2');
    const agent = request.agent(app.app);
    const csrf = (
      await agent.post('/api/auth/login').send({ username: 'op2', password: TEST_PASSWORD })
    ).body.data.csrfToken;
    const pub = await client({ role: 'public', publicId: ev.publicId });
    await agent
      .patch('/api/admin/events/current/registration')
      .set('X-CSRF-Token', csrf)
      .send({ enabled: false });
    await settle();
    const e = pub.events.find((x) => x.name === 'event:status_changed')!.data as {
      status: { registrationOpen: boolean; closedReason: string };
    };
    expect(e.status).toMatchObject({ registrationOpen: false, closedReason: 'PAUSED' });
  });
});

describe('발송 결과 실시간 알림', () => {
  it('워커의 내부 알림을 받으면 관리자에게만 message:updated를 보낸다', async () => {
    const ev = await createActiveEvent(db);
    const { cookie } = await adminLogin();
    const t1 = await registerMobile(ev.publicId, 1);
    const adm = await client({ role: 'admin' }, { cookie });
    const pub = await client({ role: 'public', publicId: ev.publicId });
    const me = await client({ role: 'entry', token: t1 });
    const o = await db.messageOutbox.findFirstOrThrow();
    const { INTERNAL_NOTIFY_SECRET } = process.env;
    await request(app.app)
      .post('/internal/notify')
      .set('x-internal-secret', INTERNAL_NOTIFY_SECRET!)
      .send({ outboxId: o.id });
    await settle();
    const m = adm.events.find((e) => e.name === 'message:updated')!.data as {
      outboxId: number;
      status: string;
    };
    expect(m).toMatchObject({ outboxId: o.id, status: 'PENDING' });
    expect(pub.events.some((e) => e.name === 'message:updated')).toBe(false);
    expect(me.events.some((e) => e.name === 'message:updated')).toBe(false);
  });
});

describe('방문자 개인 실시간 알림 (queue:me)', () => {
  it('호출하면 각 방문자에게 본인의 앞 대기 인원·예상 시간만 보낸다', async () => {
    const ev = await createActiveEvent(db, { averageServiceMinutes: 4 });
    const { post } = await adminLogin();
    const tokens = [];
    for (let i = 0; i < 4; i++) tokens.push(await registerMobile(ev.publicId, 10 + i));
    const me = await Promise.all(tokens.map((t) => client({ role: 'entry', token: t })));

    await post('/api/admin/queue/call-next'); // 1번 호출
    await settle();
    const last = (i: number) =>
      [...me[i]!.events].reverse().find((e) => e.name === 'queue:me')?.data as Record<
        string,
        unknown
      >;
    expect(last(0)).toMatchObject({
      status: 'CALLED',
      aheadCount: null,
      cancellable: false,
      now: { callingTicket: 1 },
    });
    expect(last(1)).toMatchObject({
      status: 'WAITING',
      aheadCount: 0,
      estimatedWaitMinutes: 4,
      cancellable: true,
    });
    expect(last(3)).toMatchObject({ status: 'WAITING', aheadCount: 2, estimatedWaitMinutes: 12 });
    // 다른 방문자의 대기번호·번호 등은 담지 않는다
    const keys = Object.keys(last(3)).sort();
    expect(keys).toEqual(['aheadCount', 'cancellable', 'estimatedWaitMinutes', 'now', 'status']);
    expect(JSON.stringify(me.map((m) => m.events))).not.toMatch(/010\d{8}|phone|token/i);
  });

  it('새 등록은 기존 대기자 순서를 바꾸지 않으므로 개인 알림을 보내지 않는다', async () => {
    const ev = await createActiveEvent(db);
    const t1 = await registerMobile(ev.publicId, 1);
    const me = await client({ role: 'entry', token: t1 });
    await registerMobile(ev.publicId, 2);
    await settle();
    expect(me.events.some((e) => e.name === 'queue:me')).toBe(false);
  });

  it('맨 뒤로 이동하면 모든 대기자의 앞 인원이 바로 갱신된다', async () => {
    const ev = await createActiveEvent(db);
    const { post } = await adminLogin();
    const t = [
      await registerMobile(ev.publicId, 1),
      await registerMobile(ev.publicId, 2),
      await registerMobile(ev.publicId, 3),
    ];
    const me = await Promise.all(t.map((x) => client({ role: 'entry', token: x })));
    const c = (await post('/api/admin/queue/call-next')).body.data;
    await post(`/api/admin/queue/${c.id}/move-to-end`);
    await settle();
    const last = (i: number) =>
      [...me[i]!.events].reverse().find((e) => e.name === 'queue:me')?.data as Record<
        string,
        unknown
      >;
    expect(last(0)).toMatchObject({ status: 'WAITING', aheadCount: 2 });
    expect(last(1)).toMatchObject({ aheadCount: 0 });
    expect(last(2)).toMatchObject({ aheadCount: 1 });
  });
});
