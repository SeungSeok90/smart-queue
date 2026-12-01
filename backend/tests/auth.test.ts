import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { sha256Hex } from '../src/lib/crypto.js';
import { buildApp, createAdmin, createTestDb, resetDb, TEST_PASSWORD } from './helpers.js';

const db = createTestDb();

afterAll(async () => {
  await db.$disconnect();
});

beforeEach(async () => {
  await resetDb(db);
});

function cookieOf(res: request.Response): string {
  const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
  const c = raw?.find((v) => v.startsWith('sq_sid='));
  if (!c) throw new Error('세션 쿠키가 없습니다.');
  return c.split(';')[0]!;
}

async function login(
  app: ReturnType<typeof buildApp>['app'],
  username: string,
  password = TEST_PASSWORD,
) {
  return request(app).post('/api/auth/login').send({ username, password });
}

describe('관리자 로그인', () => {
  it('정상 로그인 시 HttpOnly·SameSite=Strict 세션 쿠키와 CSRF 토큰을 발급한다', async () => {
    await createAdmin(db, 'operator1');
    const { app } = buildApp(db);
    const res = await login(app, 'operator1');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toMatchObject({ username: 'operator1', role: 'OPERATOR' });
    expect(res.body.data.csrfToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(res.body.data).not.toHaveProperty('passwordHash');

    const setCookie = (res.headers['set-cookie'] as unknown as string[]).join(';');
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Strict/i);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('비밀번호가 틀리면 401과 공통 안내 문구를 반환한다', async () => {
    await createAdmin(db, 'operator1');
    const { app } = buildApp(db);
    const res = await login(app, 'operator1', 'wrong-password-1');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
    expect(res.body.error.message).toBe('아이디 또는 비밀번호가 올바르지 않습니다.');
  });

  it('존재하지 않는 계정도 같은 응답을 반환한다 (계정 존재 여부 비노출)', async () => {
    const { app } = buildApp(db);
    const res = await login(app, 'nobody');
    expect(res.status).toBe(401);
    expect(res.body.error.message).toBe('아이디 또는 비밀번호가 올바르지 않습니다.');
  });

  it('비활성화된 계정은 로그인할 수 없다', async () => {
    const u = await createAdmin(db, 'operator1');
    await db.adminUser.update({ where: { id: u.id }, data: { isActive: false } });
    const { app } = buildApp(db);
    expect((await login(app, 'operator1')).status).toBe(401);
  });

  it('5회 실패하면 계정이 잠기고, 올바른 비밀번호로도 로그인할 수 없다', async () => {
    await createAdmin(db, 'operator1');
    const { app } = buildApp(db);
    for (let i = 0; i < 4; i++) {
      expect((await login(app, 'operator1', 'wrong-password-1')).status).toBe(401);
    }
    const fifth = await login(app, 'operator1', 'wrong-password-1');
    expect(fifth.status).toBe(423);
    expect(fifth.body.error.code).toBe('ACCOUNT_LOCKED');

    const correct = await login(app, 'operator1');
    expect(correct.status).toBe(423);

    const user = await db.adminUser.findUniqueOrThrow({ where: { username: 'operator1' } });
    expect(user.lockedUntil!.getTime()).toBeGreaterThan(Date.now() + 14 * 60_000);
  });

  it('잠금 시간이 지나면 다시 로그인할 수 있다', async () => {
    const u = await createAdmin(db, 'operator1');
    await db.adminUser.update({
      where: { id: u.id },
      data: { lockedUntil: new Date(Date.now() - 1000) },
    });
    const { app } = buildApp(db);
    expect((await login(app, 'operator1')).status).toBe(200);
  });

  it('동시에 틀린 비밀번호를 보내도 실패 횟수가 누락되지 않는다', async () => {
    await createAdmin(db, 'operator1');
    const { app } = buildApp(db);
    await Promise.all(Array.from({ length: 5 }, () => login(app, 'operator1', 'wrong-password-1')));
    const user = await db.adminUser.findUniqueOrThrow({ where: { username: 'operator1' } });
    expect(user.lockedUntil).not.toBeNull();
  });

  it('입력값이 없으면 400을 반환한다', async () => {
    const { app } = buildApp(db);
    const res = await request(app).post('/api/auth/login').send({ username: '' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('잘못된 JSON 본문은 400을 반환하고 내부 오류 내용을 노출하지 않는다', async () => {
    const { app } = buildApp(db);
    const res = await request(app)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"username":');
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toMatch(/stack|SyntaxError|at /i);
  });

  it('IP 기준 요청 한도를 넘으면 429를 반환한다', async () => {
    const { app } = buildApp(db, {}, 3);
    for (let i = 0; i < 3; i++) await login(app, 'nobody');
    const res = await login(app, 'nobody');
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
  });

  it('로그인 성공·실패를 감사 로그에 남긴다', async () => {
    await createAdmin(db, 'operator1');
    const { app } = buildApp(db);
    await login(app, 'operator1', 'wrong-password-1');
    await login(app, 'operator1');
    const actions = (await db.auditLog.findMany({ orderBy: { id: 'asc' } })).map((a) => a.action);
    expect(actions).toEqual(['LOGIN_FAILED', 'LOGIN']);
  });
});

describe('세션', () => {
  it('로그인 후 /me로 본인 정보를 조회할 수 있다', async () => {
    await createAdmin(db, 'super1', 'SUPER_ADMIN');
    const { app } = buildApp(db);
    const cookie = cookieOf(await login(app, 'super1'));
    const me = await request(app).get('/api/auth/me').set('Cookie', cookie);
    expect(me.status).toBe(200);
    expect(me.body.data).toMatchObject({ username: 'super1', role: 'SUPER_ADMIN' });
  });

  it('로그인하지 않으면 /me와 관리자 API가 401을 반환한다', async () => {
    const { app } = buildApp(db);
    expect((await request(app).get('/api/auth/me')).status).toBe(401);
    expect((await request(app).get('/api/admin/anything')).status).toBe(401);
    expect((await request(app).post('/api/admin/queue/call-next')).status).toBe(401);
  });

  it('DB에는 세션 ID 원본이 아닌 해시만 저장된다', async () => {
    await createAdmin(db, 'operator1');
    const { app } = buildApp(db);
    const cookie = cookieOf(await login(app, 'operator1'));
    // 쿠키 값 형식: s:<sid>.<signature>
    const sid = decodeURIComponent(cookie.split('=')[1]!).slice(2).split('.')[0]!;
    const rows = await db.adminSession.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe(sha256Hex(sid));
    expect(rows[0]!.id).not.toBe(sid);
  });

  it('서버 앱을 새로 만들어도(재시작) 세션이 유지된다', async () => {
    await createAdmin(db, 'operator1');
    const cookie = cookieOf(await login(buildApp(db).app, 'operator1'));
    const me = await request(buildApp(db).app).get('/api/auth/me').set('Cookie', cookie);
    expect(me.status).toBe(200);
  });

  it('비활동 만료 시간이 지난 세션은 사용할 수 없다', async () => {
    await createAdmin(db, 'operator1');
    const { app } = buildApp(db);
    const cookie = cookieOf(await login(app, 'operator1'));
    await db.adminSession.updateMany({ data: { idleExpiresAt: new Date(Date.now() - 1000) } });
    expect((await request(app).get('/api/auth/me').set('Cookie', cookie)).status).toBe(401);
    expect(await db.adminSession.count()).toBe(0);
  });

  it('절대 만료 시간이 지난 세션은 사용할 수 없다', async () => {
    await createAdmin(db, 'operator1');
    const { app } = buildApp(db);
    const cookie = cookieOf(await login(app, 'operator1'));
    await db.adminSession.updateMany({ data: { absoluteExpiresAt: new Date(Date.now() - 1000) } });
    expect((await request(app).get('/api/auth/me').set('Cookie', cookie)).status).toBe(401);
  });

  it('비밀번호가 변경되면 기존 세션이 무효화된다', async () => {
    const u = await createAdmin(db, 'operator1');
    const { app } = buildApp(db);
    const cookie = cookieOf(await login(app, 'operator1'));
    await db.adminUser.update({
      where: { id: u.id },
      data: { passwordChangedAt: new Date(Date.now() + 1000) },
    });
    expect((await request(app).get('/api/auth/me').set('Cookie', cookie)).status).toBe(401);
  });

  it('계정이 비활성화되면 기존 세션이 무효화된다', async () => {
    const u = await createAdmin(db, 'operator1');
    const { app } = buildApp(db);
    const cookie = cookieOf(await login(app, 'operator1'));
    await db.adminUser.update({ where: { id: u.id }, data: { isActive: false } });
    expect((await request(app).get('/api/auth/me').set('Cookie', cookie)).status).toBe(401);
  });

  it('로그인할 때마다 세션 ID가 새로 발급된다 (세션 고정 방지)', async () => {
    await createAdmin(db, 'operator1');
    const { app } = buildApp(db);
    const c1 = cookieOf(await login(app, 'operator1'));
    const res2 = await request(app)
      .post('/api/auth/login')
      .set('Cookie', c1)
      .send({ username: 'operator1', password: TEST_PASSWORD });
    const c2 = cookieOf(res2);
    expect(c2).not.toBe(c1);
    expect((await request(app).get('/api/auth/me').set('Cookie', c1)).status).toBe(401);
  });
});

describe('로그아웃과 CSRF', () => {
  it('CSRF 토큰 없이 로그아웃하면 403을 반환한다', async () => {
    await createAdmin(db, 'operator1');
    const { app } = buildApp(db);
    const cookie = cookieOf(await login(app, 'operator1'));
    const res = await request(app).post('/api/auth/logout').set('Cookie', cookie);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF_INVALID');
  });

  it('틀린 CSRF 토큰은 거부한다', async () => {
    await createAdmin(db, 'operator1');
    const { app } = buildApp(db);
    const cookie = cookieOf(await login(app, 'operator1'));
    const res = await request(app)
      .post('/api/auth/logout')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', 'x'.repeat(43));
    expect(res.status).toBe(403);
  });

  it('관리자 API의 상태 변경 요청도 CSRF 토큰이 필요하다', async () => {
    await createAdmin(db, 'operator1');
    const { app } = buildApp(db);
    const cookie = cookieOf(await login(app, 'operator1'));
    const res = await request(app).post('/api/admin/queue/call-next').set('Cookie', cookie);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF_INVALID');
  });

  it('올바른 CSRF 토큰으로 로그아웃하면 세션이 삭제된다', async () => {
    await createAdmin(db, 'operator1');
    const { app } = buildApp(db);
    const loginRes = await login(app, 'operator1');
    const cookie = cookieOf(loginRes);
    const res = await request(app)
      .post('/api/auth/logout')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', loginRes.body.data.csrfToken);
    expect(res.status).toBe(200);
    expect(await db.adminSession.count()).toBe(0);
    expect((await request(app).get('/api/auth/me').set('Cookie', cookie)).status).toBe(401);
  });
});

describe('공통', () => {
  it('없는 API 경로는 404 공통 형식으로 응답한다', async () => {
    const { app } = buildApp(db);
    const res = await request(app).get('/api/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      success: false,
      error: { code: 'NOT_FOUND', message: expect.any(String) },
    });
  });

  it('보안 헤더를 설정하고 X-Powered-By를 노출하지 않는다', async () => {
    const { app } = buildApp(db);
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});
