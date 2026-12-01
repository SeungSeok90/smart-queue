import { Router } from 'express';
import type { AuthController } from '../controllers/auth-controller.js';
import type { PublicController } from '../controllers/public-controller.js';
import { requireAuth } from '../middleware/auth.js';
import { requireCsrf } from '../middleware/csrf.js';
import type { Db } from '../db/prisma.js';
import { sendOk } from '../lib/http.js';
import type { RequestHandler } from 'express';

export function healthRoutes(db: Db): Router {
  const r = Router();
  // 운영 점검용: DB 연결 확인 (민감 정보 없음)
  r.get('/', async (_req, res) => {
    await db.$queryRaw`SELECT 1`;
    sendOk(res, { status: 'ok' });
  });
  return r;
}

export function authRoutes(ctrl: AuthController, loginLimiter: RequestHandler): Router {
  const r = Router();
  r.post('/login', loginLimiter, ctrl.login);
  r.post('/logout', requireAuth, requireCsrf, ctrl.logout);
  r.get('/me', requireAuth, ctrl.me);
  return r;
}

/**
 * 관리자 API 라우터
 * 모든 경로에 로그인과 CSRF 검사를 기본 적용합니다. 기능 API는 Phase 4부터 추가합니다.
 */
export function adminRoutes(): Router {
  const r = Router();
  r.use(requireAuth, requireCsrf);
  return r;
}

/** 공개 API (로그인·쿠키 없음) */
export function publicRoutes(
  ctrl: PublicController,
  limiters: { read: RequestHandler; register: RequestHandler },
): Router {
  const r = Router();
  r.get('/events/:eventId', limiters.read, ctrl.getEvent);
  r.get('/events/:eventId/status', limiters.read, ctrl.getStatus);
  r.post('/events/:eventId/register', limiters.register, ctrl.register);
  return r;
}
