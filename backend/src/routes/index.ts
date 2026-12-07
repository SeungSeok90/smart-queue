import { Router } from 'express';
import type { AdminQueueController } from '../controllers/admin-queue-controller.js';
import type { AuthController } from '../controllers/auth-controller.js';
import type { PublicController } from '../controllers/public-controller.js';
import type { VisitorQueueController } from '../controllers/visitor-queue-controller.js';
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
 * 모든 경로에 로그인과 CSRF 검사를 기본 적용합니다.
 * 대기열 운영 기능은 OPERATOR 이상이면 사용할 수 있습니다. (SUPER_ADMIN 전용 기능은 Phase 7)
 */
export function adminRoutes(
  queue: AdminQueueController,
  messages: Router,
  settings: Router,
): Router {
  const r = Router();
  r.use(requireAuth, requireCsrf);
  r.use('/messages', messages);
  r.use('/settings', settings);
  r.get('/dashboard', queue.dashboard);
  r.get('/queue', queue.list);
  r.post('/queue', queue.manualRegister);
  r.post('/queue/call-next', queue.callNext);
  r.post('/queue/:id/recall', queue.recall);
  r.post('/queue/:id/start', queue.start);
  r.post('/queue/:id/complete', queue.complete);
  r.post('/queue/:id/move-to-end', queue.moveToEnd);
  r.post('/queue/:id/cancel', queue.cancel);
  r.patch('/queue/:id/phone', queue.updatePhone);
  r.patch('/events/current/registration', queue.setRegistration);
  return r;
}

/** 공개 API (로그인·쿠키 없음) */
export function publicRoutes(
  ctrl: PublicController,
  visitor: VisitorQueueController,
  limiters: {
    read: RequestHandler;
    queueRead: RequestHandler;
    register: RequestHandler;
    cancel: RequestHandler;
  },
): Router {
  const r = Router();
  r.get('/queue/:token', limiters.queueRead, visitor.get);
  r.post('/queue/:token/cancel', limiters.cancel, visitor.cancel);
  r.get('/events/:eventId', limiters.read, ctrl.getEvent);
  r.get('/events/:eventId/status', limiters.read, ctrl.getStatus);
  r.post('/events/:eventId/register', limiters.register, ctrl.register);
  return r;
}
