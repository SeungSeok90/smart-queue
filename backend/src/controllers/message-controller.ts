import express, { Router, type Request, type Response } from 'express';
import { messageListQuerySchema, messageResolveSchema } from '@sq/shared';
import { z } from 'zod';
import { AppError } from '../lib/errors.js';
import { hashIp, safeEqual } from '../lib/crypto.js';
import { sendOk } from '../lib/http.js';
import { requireRole } from '../middleware/auth.js';
import type { MessageAdminService } from '../services/message-admin-service.js';
import type { WebhookService } from '../services/webhook-service.js';

const idSchema = z.coerce.number().int().positive();

/** 관리자 메시지 내역 API (requireAuth·CSRF는 adminRoutes에서 적용) */
export function adminMessageRoutes(service: MessageAdminService, ipHashSecret: string): Router {
  const r = Router();
  r.get('/', async (req: Request, res: Response) => {
    const q = messageListQuerySchema.safeParse(req.query);
    if (!q.success) throw new AppError('VALIDATION_ERROR');
    sendOk(res, await service.list(q.data));
  });
  r.get('/:id', async (req: Request, res: Response) => {
    const id = idSchema.safeParse(req.params['id']);
    if (!id.success) throw new AppError('NOT_FOUND');
    sendOk(res, await service.detail(id.data));
  });
  r.post('/:id/resolve', requireRole('SUPER_ADMIN'), async (req: Request, res: Response) => {
    const id = idSchema.safeParse(req.params['id']);
    const b = messageResolveSchema.safeParse(req.body ?? {});
    if (!id.success) throw new AppError('NOT_FOUND');
    if (!b.success) throw new AppError('VALIDATION_ERROR');
    sendOk(
      res,
      await service.resolve(id.data, b.data.result, {
        adminUserId: req.admin!.id,
        ipHash: hashIp(req.ip, ipHashSecret),
      }),
    );
  });
  return r;
}

/** 발송 업체 웹훅 (원문 그대로 받아 서명 검증) */
export function webhookRoutes(service: WebhookService): Router {
  const r = Router();
  r.post(
    '/:provider',
    express.raw({ type: '*/*', limit: '256kb' }),
    async (req: Request, res: Response) => {
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      sendOk(res, await service.handle(String(req.params['provider']), req.headers, raw));
    },
  );
  return r;
}

/** 워커 → backend 내부 알림 (외부 공개 금지: Nginx에서 /internal 차단) */
export function internalRoutes(secret: string, onMessage: (outboxId: number) => void): Router {
  const r = Router();
  r.post('/notify', (req: Request, res: Response) => {
    const given = req.get('x-internal-secret') ?? '';
    if (!given || !safeEqual(given, secret)) throw new AppError('FORBIDDEN');
    const id = idSchema.safeParse((req.body as { outboxId?: unknown } | undefined)?.outboxId);
    if (!id.success) throw new AppError('VALIDATION_ERROR');
    onMessage(id.data);
    sendOk(res, {});
  });
  return r;
}
