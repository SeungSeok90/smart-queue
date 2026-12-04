import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { PrivacyService } from '../src/services/privacy-service.js';
import {
  buildApp,
  createActiveEvent,
  createAdmin,
  createTestDb,
  resetDb,
  TEST_PASSWORD,
} from './helpers.js';

const db = createTestDb();
const uploadDir = mkdtempSync(path.join(tmpdir(), 'sq-upload-'));
afterAll(async () => {
  await db.$disconnect();
});
beforeEach(async () => {
  await resetDb(db);
});

type App = ReturnType<typeof buildApp>['app'];
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64, 1),
]);

function app(overrides: Record<string, string> = {}) {
  return buildApp(db, { UPLOAD_DIR: uploadDir, ...overrides }).app;
}

async function login(a: App, username: string, role: 'SUPER_ADMIN' | 'OPERATOR' = 'SUPER_ADMIN') {
  await createAdmin(db, username, role);
  const agent = request.agent(a);
  const csrf = (await agent.post('/api/auth/login').send({ username, password: TEST_PASSWORD }))
    .body.data.csrfToken as string;
  return {
    agent,
    get: (u: string) => agent.get(u),
    post: (u: string, b: object = {}) => agent.post(u).set('X-CSRF-Token', csrf).send(b),
    patch: (u: string, b: object = {}) => agent.patch(u).set('X-CSRF-Token', csrf).send(b),
    put: (u: string, b: object | Buffer, type = 'application/json') =>
      agent.put(u).set('X-CSRF-Token', csrf).set('Content-Type', type).send(b),
    del: (u: string) => agent.delete(u).set('X-CSRF-Token', csrf),
  };
}

async function registerOne(a: App, publicId: string, phone = '01012345678') {
  return request(a).post(`/api/public/events/${publicId}/register`).send({
    phone,
    consentAgreed: true,
    consentVersion: 'v1',
    source: 'MOBILE',
    clientRequestId: randomUUID(),
  });
}

const S = '/api/admin/settings';
const future = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

describe('권한', () => {
  it('운영 담당자(OPERATOR)는 설정 기능을 쓸 수 없고, 로그인하지 않으면 401', async () => {
    const a = app();
    const ev = await createActiveEvent(db);
    const op = await login(a, 'op1', 'OPERATOR');
    for (const res of [
      await op.get(`${S}/events`),
      await op.get(`${S}/events/${ev.id}`),
      await op.patch(`${S}/events/${ev.id}`, { name: 'x' }),
      await op.post(`${S}/export`, { eventId: ev.id, type: 'queue' }),
      await op.get(`${S}/users`),
      await op.patch(`${S}/message-settings`, { mode: 'TEST' }),
      await op.post(`${S}/events/${ev.id}/purge-pii`, {
        confirmName: '테스트 행사',
        password: TEST_PASSWORD,
      }),
    ]) {
      expect(res.status).toBe(403);
    }
    expect((await request(a).get(`${S}/events`)).status).toBe(401);
  });
});

describe('행사 생성·수정·운영', () => {
  it('행사를 만들면 준비 중(DRAFT) 상태이고 등록 주소·기본 동의서가 생긴다', async () => {
    const sa = await login(app(), 'sa1');
    const r = await sa.post(`${S}/events`, {
      name: '봄 행사',
      boothName: '포토부스',
      startsAt: future(-1),
      endsAt: future(5),
    });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({
      status: 'DRAFT',
      name: '봄 행사',
      ticketStartLocked: false,
    });
    expect(r.body.data.registerUrl).toMatch(/\/register\?e=[0-9A-Za-z]{22}$/);
    expect(r.body.data.consentText).toContain('개인정보');
  });

  it('종료 시각이 시작보다 빠르면 거부', async () => {
    const sa = await login(app(), 'sa1');
    const r = await sa.post(`${S}/events`, {
      name: 'x',
      boothName: 'y',
      startsAt: future(5),
      endsAt: future(1),
    });
    expect(r.status).toBe(400);
  });

  it('설정 수정이 반영되고, 첫 등록 이후에는 대기번호 시작값을 바꿀 수 없다', async () => {
    const a = app();
    const ev = await createActiveEvent(db);
    const sa = await login(a, 'sa1');
    const ok = await sa.patch(`${S}/events/${ev.id}`, {
      ticketStartNumber: 100,
      averageServiceMinutes: 7,
      primaryColor: '#0b5d63',
    });
    expect(ok.body.data).toMatchObject({
      ticketStartNumber: 100,
      averageServiceMinutes: 7,
      primaryColor: '#0B5D63',
    });
    const reg = await registerOne(a, ev.publicId);
    expect(reg.body.data.ticketNumber).toBe(100);
    const locked = await sa.patch(`${S}/events/${ev.id}`, { ticketStartNumber: 1 });
    expect(locked.status).toBe(409);
    expect((await sa.get(`${S}/events/${ev.id}`)).body.data.ticketStartLocked).toBe(true);
  });

  it('운영 중 행사가 있으면 다른 행사를 시작할 수 없다', async () => {
    const a = app();
    await createActiveEvent(db);
    const sa = await login(a, 'sa1');
    const draft = (
      await sa.post(`${S}/events`, {
        name: '새 행사',
        boothName: 'b',
        startsAt: future(-1),
        endsAt: future(5),
      })
    ).body.data;
    const r = await sa.post(`${S}/events/${draft.id}/activate`);
    expect(r.status).toBe(409);
    expect(r.body.error.message).toContain('이미 운영 중');
  });

  it('운영 종료: 비밀번호 확인 후 남은 대기자는 "행사 종료"로 취소, 문자는 만들지 않음', async () => {
    const a = app();
    const ev = await createActiveEvent(db, { sendCancelMessage: true });
    await registerOne(a, ev.publicId, '01011110001');
    await registerOne(a, ev.publicId, '01011110002');
    const sa = await login(a, 'sa1');
    expect((await sa.post(`${S}/events/${ev.id}/close`, { password: 'wrong-pass-1' })).status).toBe(
      403,
    );
    const outboxBefore = await db.messageOutbox.count();
    const r = await sa.post(`${S}/events/${ev.id}/close`, { password: TEST_PASSWORD });
    expect(r.body.data).toMatchObject({ status: 'CLOSED' });
    const entries = await db.queueEntry.findMany();
    expect(
      entries.every(
        (e) =>
          e.status === 'CANCELLED' &&
          e.cancelReason === 'EVENT_CLOSED' &&
          e.activeDedupKey === null,
      ),
    ).toBe(true);
    expect(await db.messageOutbox.count()).toBe(outboxBefore);
    expect((await registerOne(a, ev.publicId, '01011110003')).body.error.code).toBe(
      'REGISTRATION_CLOSED',
    );
    // 종료된 행사는 수정 불가, 새 행사는 시작 가능
    expect((await sa.patch(`${S}/events/${ev.id}`, { name: 'x' })).status).toBe(409);
  });
});

describe('로고·배경 이미지', () => {
  it('PNG를 올리면 공개 화면에 로고 주소가 나오고 이미지를 내려받을 수 있다', async () => {
    const a = app();
    const ev = await createActiveEvent(db);
    const sa = await login(a, 'sa1');
    const up = await sa.put(`${S}/events/${ev.id}/assets/logo`, PNG, 'image/png');
    expect(up.status).toBe(200);
    const url = up.body.data.logoUrl as string;
    expect(url).toMatch(/^\/api\/public\/assets\/[0-9A-Za-z]{22}-logo-[a-f0-9]{16}\.png$/);
    expect((await request(a).get(`/api/public/events/${ev.publicId}`)).body.data.logoUrl).toBe(url);
    const img = await request(a).get(url);
    expect(img.status).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect(img.headers['x-content-type-options']).toBe('nosniff');
  });

  it('SVG·이미지가 아닌 파일·2MB 초과는 거부 (확장자·Content-Type을 속여도)', async () => {
    const a = app();
    const ev = await createActiveEvent(db);
    const sa = await login(a, 'sa1');
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    );
    expect((await sa.put(`${S}/events/${ev.id}/assets/logo`, svg, 'image/png')).status).toBe(400);
    expect(
      (await sa.put(`${S}/events/${ev.id}/assets/logo`, Buffer.from('hello'), 'image/jpeg')).status,
    ).toBe(400);
    const big = Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]);
    expect(
      (await sa.put(`${S}/events/${ev.id}/assets/background`, big, 'image/png')).status,
    ).toBeGreaterThanOrEqual(400);
    expect((await sa.put(`${S}/events/${ev.id}/assets/script`, PNG, 'image/png')).status).toBe(404);
  });

  it('새 로고를 올리면 이전 파일은 지운다', async () => {
    const a = app();
    const ev = await createActiveEvent(db);
    const sa = await login(a, 'sa1');
    const first = (await sa.put(`${S}/events/${ev.id}/assets/logo`, PNG, 'image/png')).body.data
      .logoUrl as string;
    await sa.put(`${S}/events/${ev.id}/assets/logo`, PNG, 'image/png');
    expect(existsSync(path.join(uploadDir, path.basename(first)))).toBe(false);
    expect(
      readdirSync(uploadDir).filter((f) => f.startsWith(ev.publicId) && f.includes('-logo-')),
    ).toHaveLength(1);
  });

  it('잘못된 이미지 경로 요청은 404 (경로 조작 차단)', async () => {
    const a = app();
    expect((await request(a).get('/api/public/assets/..%2F..%2Fetc%2Fpasswd')).status).toBe(404);
    expect((await request(a).get('/api/public/assets/abc.png')).status).toBe(404);
  });
});

describe('QR코드', () => {
  it('모바일 등록 주소 QR을 PNG로 만들고 다운로드 이름을 붙인다', async () => {
    const a = app();
    const ev = await createActiveEvent(db);
    const sa = await login(a, 'sa1');
    const r = await sa
      .get(`${S}/events/${ev.id}/qr.png?download=1`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(r.headers['content-type']).toBe('image/png');
    expect(r.headers['content-disposition']).toContain('qr-register-');
    expect((r.body as Buffer).subarray(1, 4).toString()).toBe('PNG');
  });
});

describe('문자 문구·발송 모드', () => {
  it('기본 문구를 보여주고, 저장하면 재호출도 호출 문구를 함께 쓴다', async () => {
    const a = app();
    const ev = await createActiveEvent(db);
    const sa = await login(a, 'sa1');
    expect((await sa.get(`${S}/events/${ev.id}/message-texts`)).body.data.CALLED).toContain(
      '{link}',
    );
    const texts = {
      REGISTERED: '{booth} {ticket}번 접수 {link}',
      CALLED: '{ticket}번 오세요 {link}',
      CANCELLED: '{ticket}번 취소',
    };
    expect((await sa.put(`${S}/events/${ev.id}/message-texts`, texts)).status).toBe(200);
    const rows = await db.messageTemplate.findMany({ orderBy: { messageType: 'asc' } });
    expect(rows.find((r) => r.messageType === 'RECALLED')!.smsText).toBe(
      '{ticket}번 오세요 {link}',
    );
  });

  it('등록 완료·호출 문구에서 링크 {link}가 빠지면 저장을 막는다', async () => {
    const a = app();
    const ev = await createActiveEvent(db);
    const sa = await login(a, 'sa1');
    const r = await sa.put(`${S}/events/${ev.id}/message-texts`, {
      REGISTERED: '접수됨',
      CALLED: '오세요 {link}',
      CANCELLED: '취소',
    });
    expect(r.status).toBe(400);
    expect(r.body.error.message).toContain('{link}');
  });

  it('테스트 번호는 해시로 저장하고 화면에는 끝 4자리만 보여준다', async () => {
    const sa = await login(app(), 'sa1');
    const r = await sa.patch(`${S}/message-settings`, {
      mode: 'TEST',
      testRecipients: ['010-2222-3333'],
    });
    expect(r.body.data).toMatchObject({ mode: 'TEST', testRecipientsMasked: ['010-****-3333'] });
    const stored = JSON.stringify(await db.systemSetting.findMany());
    expect(stored).not.toContain('01022223333');
    expect((await sa.patch(`${S}/message-settings`, { testRecipients: ['011-1'] })).status).toBe(
      400,
    );
  });

  it('실제 발송(LIVE)은 서버 허용 + 비밀번호 재확인이 모두 있어야 켤 수 있다', async () => {
    const off = await login(app(), 'sa1');
    expect(
      (await off.patch(`${S}/message-settings`, { mode: 'LIVE', password: TEST_PASSWORD })).status,
    ).toBe(403);
    await resetDb(db);
    const on = await login(app({ MESSAGE_LIVE_ALLOWED: 'true' }), 'sa2');
    expect(
      (await on.patch(`${S}/message-settings`, { mode: 'LIVE', password: 'wrong-pass-1' })).status,
    ).toBe(403);
    const ok = await on.patch(`${S}/message-settings`, { mode: 'LIVE', password: TEST_PASSWORD });
    expect(ok.body.data.mode).toBe('LIVE');
    expect(await db.auditLog.count({ where: { action: 'LIVE_MODE_ON' } })).toBe(1);
  });
});

describe('엑셀 다운로드', () => {
  async function readXlsx(buf: Buffer) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const ws = wb.worksheets[0]!;
    const out: string[] = [];
    ws.eachRow((row) => out.push((row.values as unknown[]).slice(1).join('|')));
    return out;
  }
  const binary = (r: request.Test) =>
    r.buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });

  it('기본은 마스킹 번호로 내려받고 다운로드 이력을 남긴다', async () => {
    const a = app();
    const ev = await createActiveEvent(db);
    await registerOne(a, ev.publicId, '01012345678');
    const sa = await login(a, 'sa1');
    const r = await binary(
      sa.agent
        .post(`${S}/export`)
        .set('X-CSRF-Token', (await sa.get('/api/auth/me')).body.data.csrfToken)
        .send({ eventId: ev.id, type: 'queue' }),
    );
    expect(r.status).toBe(200);
    const rows = await readXlsx(r.body as Buffer);
    expect(rows[0]).toContain('대기번호');
    expect(rows[1]).toContain('010-****-5678');
    expect(rows.join('\n')).not.toContain('1234-5678');
    expect(await db.auditLog.count({ where: { action: 'EXPORT' } })).toBe(1);
  });

  it('전체 번호는 사유와 비밀번호가 있어야 하고 별도 이력을 남긴다', async () => {
    const a = app();
    const ev = await createActiveEvent(db);
    await registerOne(a, ev.publicId, '01012345678');
    const sa = await login(a, 'sa1');
    const csrf = (await sa.get('/api/auth/me')).body.data.csrfToken;
    const post = (b: object) =>
      binary(sa.agent.post(`${S}/export`).set('X-CSRF-Token', csrf).send(b));
    expect(
      (await post({ eventId: ev.id, type: 'queue', unmasked: true, password: TEST_PASSWORD }))
        .status,
    ).toBe(400);
    expect(
      (
        await post({
          eventId: ev.id,
          type: 'queue',
          unmasked: true,
          reason: '경품 발송',
          password: 'wrong-pass-1',
        })
      ).status,
    ).toBe(403);
    const r = await post({
      eventId: ev.id,
      type: 'messages',
      unmasked: true,
      reason: '경품 발송',
      password: TEST_PASSWORD,
    });
    expect(r.status).toBe(200);
    expect((await readXlsx(r.body as Buffer)).join('\n')).toContain('010-1234-5678');
    const log = await db.auditLog.findFirstOrThrow({ where: { action: 'EXPORT_UNMASKED' } });
    expect(log.detail).toMatchObject({ reason: '경품 발송', type: 'messages' });
  });
});

describe('개인정보 삭제·초기화', () => {
  async function closedEventWithData(a: App) {
    const ev = await createActiveEvent(db);
    await registerOne(a, ev.publicId, '01012345678');
    await db.event.update({
      where: { id: ev.id },
      data: { status: 'CLOSED', activeMarker: null, closedAt: new Date() },
    });
    return ev;
  }

  it('운영 중인 행사에서는 실행할 수 없다', async () => {
    const a = app();
    const ev = await createActiveEvent(db);
    const sa = await login(a, 'sa1');
    const r = await sa.post(`${S}/events/${ev.id}/purge-pii`, {
      confirmName: '테스트 행사',
      password: TEST_PASSWORD,
    });
    expect(r.status).toBe(409);
  });

  it('행사명·비밀번호가 맞아야 하고, 실행하면 전화번호·토큰 암호문이 삭제된다', async () => {
    const a = app();
    const ev = await closedEventWithData(a);
    const sa = await login(a, 'sa1');
    expect(
      (
        await sa.post(`${S}/events/${ev.id}/purge-pii`, {
          confirmName: '다른 행사',
          password: TEST_PASSWORD,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await sa.post(`${S}/events/${ev.id}/purge-pii`, {
          confirmName: '테스트 행사',
          password: 'wrong-pass-1',
        })
      ).status,
    ).toBe(403);
    const r = await sa.post(`${S}/events/${ev.id}/purge-pii`, {
      confirmName: '테스트 행사',
      password: TEST_PASSWORD,
    });
    expect(r.body.data).toEqual({ entries: 1 });
    const e = await db.queueEntry.findFirstOrThrow();
    expect([e.phoneEncrypted, e.phoneHash, e.phoneLast4, e.publicTokenEncrypted]).toEqual([
      null,
      null,
      null,
      null,
    ]);
    expect(e.ticketNumber).toBe(1); // 통계용 기록은 유지
    expect((await db.event.findUniqueOrThrow({ where: { id: ev.id } })).purgedAt).not.toBeNull();
    expect(await db.auditLog.count({ where: { action: 'PURGE_PII' } })).toBe(1);
  });

  it('보유기간이 지난 종료 행사만 자동으로 개인정보를 파기한다', async () => {
    const old = await createActiveEvent(db, { retentionDays: 30 });
    const a = app();
    await registerOne(a, old.publicId, '01012340001');
    await db.event.update({
      where: { id: old.id },
      data: {
        status: 'CLOSED',
        activeMarker: null,
        closedAt: new Date(Date.now() - 31 * 86_400_000),
      },
    });
    const recent = await createActiveEvent(db, { retentionDays: 30 });
    await registerOne(a, recent.publicId, '01012340002');
    await db.event.update({
      where: { id: recent.id },
      data: {
        status: 'CLOSED',
        activeMarker: null,
        closedAt: new Date(Date.now() - 5 * 86_400_000),
      },
    });

    const purged = await new PrivacyService(db).purgeExpired();
    expect(purged).toEqual([old.id]);
    const entries = await db.queueEntry.findMany({ orderBy: { id: 'asc' } });
    expect(entries[0]!.phoneEncrypted).toBeNull();
    expect(entries[1]!.phoneEncrypted).not.toBeNull();
    expect(await db.auditLog.count({ where: { action: 'PURGE_PII_AUTO' } })).toBe(1);
    expect(await new PrivacyService(db).purgeExpired()).toEqual([]); // 두 번 실행해도 다시 하지 않음
  });

  it('운영 데이터 초기화: 대기·메시지 기록을 지우고 대기번호를 처음부터', async () => {
    const a = app();
    const ev = await closedEventWithData(a);
    const sa = await login(a, 'sa1');
    const r = await sa.post(`${S}/events/${ev.id}/reset`, {
      confirmName: '테스트 행사',
      password: TEST_PASSWORD,
    });
    expect(r.body.data).toEqual({ entries: 1 });
    expect(await db.queueEntry.count()).toBe(0);
    expect(await db.messageOutbox.count()).toBe(0);
    expect((await db.event.findUniqueOrThrow({ where: { id: ev.id } })).nextTicketNumber).toBe(1);
  });
});

describe('관리자 계정', () => {
  it('계정을 만들고, 중복 아이디·약한 비밀번호는 거부한다', async () => {
    const sa = await login(app(), 'sa1');
    const r = await sa.post(`${S}/users`, {
      username: 'staff1',
      displayName: '현장1',
      role: 'OPERATOR',
      password: 'Strong-pass-123',
    });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ username: 'staff1', role: 'OPERATOR', isActive: true });
    expect(r.body.data).not.toHaveProperty('passwordHash');
    expect(
      (
        await sa.post(`${S}/users`, {
          username: 'staff1',
          displayName: '',
          role: 'OPERATOR',
          password: 'Strong-pass-123',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await sa.post(`${S}/users`, {
          username: 'staff2',
          displayName: '',
          role: 'OPERATOR',
          password: 'short',
        })
      ).status,
    ).toBe(400);
  });

  it('비활성화하면 그 계정의 로그인이 즉시 끊긴다', async () => {
    const a = app();
    const sa = await login(a, 'sa1');
    const op = await login(a, 'op1', 'OPERATOR');
    const opId = (await op.get('/api/auth/me')).body.data.id;
    await sa.patch(`${S}/users/${opId}`, { isActive: false });
    expect((await op.get('/api/auth/me')).status).toBe(401);
    expect(
      (await request(a).post('/api/auth/login').send({ username: 'op1', password: TEST_PASSWORD }))
        .status,
    ).toBe(401);
  });

  it('본인 비활성화·마지막 최고관리자 제거는 막는다', async () => {
    const sa = await login(app(), 'sa1');
    const me = (await sa.get('/api/auth/me')).body.data.id;
    expect((await sa.patch(`${S}/users/${me}`, { isActive: false })).status).toBe(409);
    expect((await sa.patch(`${S}/users/${me}`, { role: 'OPERATOR' })).status).toBe(409);
  });

  it('비밀번호를 재설정하면 기존 로그인은 끊기고 새 비밀번호로 로그인된다', async () => {
    const a = app();
    const sa = await login(a, 'sa1');
    const op = await login(a, 'op1', 'OPERATOR');
    const opId = (await op.get('/api/auth/me')).body.data.id;
    expect(
      (await sa.post(`${S}/users/${opId}/password`, { password: 'New-pass-2026' })).status,
    ).toBe(200);
    expect((await op.get('/api/auth/me')).status).toBe(401);
    expect(
      (
        await request(a)
          .post('/api/auth/login')
          .send({ username: 'op1', password: 'New-pass-2026' })
      ).status,
    ).toBe(200);
  });
});
