import express, { Router, type Request, type Response } from 'express';
import QRCode from 'qrcode';
import {
  dangerConfirmSchema,
  eventCreateSchema,
  eventUpdateSchema,
  exportRequestSchema,
  messageSettingsUpdateSchema,
  messageTextsSchema,
} from '@sq/shared';
import { z } from 'zod';
import { AppError } from '../lib/errors.js';
import { ASSET_MAX_BYTES } from '../lib/assets.js';
import { hashIp } from '../lib/crypto.js';
import { sendOk } from '../lib/http.js';
import { requireRole } from '../middleware/auth.js';
import { confirmPassword } from '../services/admin-guard.js';
import type { AdminUserService } from '../services/admin-user-service.js';
import type { EventAdminService } from '../services/event-admin-service.js';
import type { ExportService } from '../services/export-service.js';
import type { MessageSettingsService } from '../services/message-settings-service.js';
import type { PrivacyService } from '../services/privacy-service.js';
import type { ActionContext } from '../services/queue-service.js';
import type { Db } from '../db/prisma.js';

const idSchema = z.coerce.number().int().positive();

export interface SettingsDeps {
  db: Db;
  events: EventAdminService;
  messages: MessageSettingsService;
  privacy: PrivacyService;
  exporter: ExportService;
  users: AdminUserService;
  ipHashSecret: string;
}

/** 설정 API — 모두 최고관리자 전용 (requireAuth·CSRF는 adminRoutes에서 적용) */
export function settingsRoutes(d: SettingsDeps): Router {
  const r = Router();
  r.use(requireRole('SUPER_ADMIN'));

  const ctx = (req: Request): ActionContext => ({
    adminUserId: req.admin!.id,
    ipHash: hashIp(req.ip, d.ipHashSecret),
  });
  const id = (req: Request) => {
    const p = idSchema.safeParse(req.params['id']);
    if (!p.success) throw new AppError('NOT_FOUND');
    return p.data;
  };
  function body<T>(schema: z.ZodType<T>, req: Request): T {
    const p = schema.safeParse(req.body ?? {});
    if (!p.success) throw new AppError('VALIDATION_ERROR', p.error.issues[0]?.message);
    return p.data;
  }
  const kindOf = (req: Request) => {
    const k = req.params['kind'];
    if (k !== 'logo' && k !== 'background') throw new AppError('NOT_FOUND');
    return k;
  };

  // 행사
  r.get('/events', async (_req, res) => sendOk(res, await d.events.list()));
  r.post('/events', async (req, res) =>
    sendOk(res, await d.events.create(body(eventCreateSchema, req), ctx(req)), 201),
  );
  r.get('/events/:id', async (req, res) => sendOk(res, await d.events.detail(id(req))));
  r.patch('/events/:id', async (req, res) =>
    sendOk(res, await d.events.update(id(req), body(eventUpdateSchema, req), ctx(req))),
  );
  r.post('/events/:id/activate', async (req, res) =>
    sendOk(res, await d.events.activate(id(req), ctx(req))),
  );
  r.post('/events/:id/close', async (req, res) => {
    const b = body(z.object({ password: z.string().max(200) }), req);
    await confirmPassword(d.db, req.admin!.id, b.password, ctx(req).ipHash, 'EVENT_CLOSE');
    sendOk(res, await d.events.close(id(req), ctx(req)));
  });
  r.put(
    '/events/:id/assets/:kind',
    express.raw({ type: () => true, limit: ASSET_MAX_BYTES + 1024 }),
    async (req: Request, res: Response) => {
      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      sendOk(res, await d.events.uploadAsset(id(req), kindOf(req), buf, ctx(req)));
    },
  );
  r.delete('/events/:id/assets/:kind', async (req, res) =>
    sendOk(res, await d.events.removeAssetOf(id(req), kindOf(req), ctx(req))),
  );
  r.get('/events/:id/qr.png', async (req: Request, res: Response) => {
    const ev = await d.events.detail(id(req));
    const url = req.query['target'] === 'kiosk' ? ev.kioskUrl : ev.registerUrl;
    const png = await QRCode.toBuffer(url, { width: 1024, margin: 2, errorCorrectionLevel: 'M' });
    res.setHeader('Content-Type', 'image/png');
    if (req.query['download'] === '1') {
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="qr-${req.query['target'] === 'kiosk' ? 'kiosk' : 'register'}-${ev.publicId.slice(0, 6)}.png"`,
      );
    }
    res.send(png);
  });

  // 개인정보·데이터 (종료된 행사만, 행사명 재입력 + 비밀번호)
  const danger = async (req: Request, action: string) => {
    const b = body(dangerConfirmSchema, req);
    const ev = await d.events.detail(id(req));
    if (b.confirmName.trim() !== ev.name)
      throw new AppError('VALIDATION_ERROR', '행사명이 일치하지 않습니다.');
    await confirmPassword(d.db, req.admin!.id, b.password, ctx(req).ipHash, action);
  };
  r.post('/events/:id/purge-pii', async (req, res) => {
    await danger(req, 'PURGE_PII');
    sendOk(res, await d.privacy.purge(id(req), ctx(req)));
  });
  r.post('/events/:id/reset', async (req, res) => {
    await danger(req, 'RESET_DATA');
    sendOk(res, await d.privacy.reset(id(req), ctx(req)));
  });

  // 문자
  r.get('/events/:id/message-texts', async (req, res) =>
    sendOk(res, await d.messages.getTexts(id(req))),
  );
  r.put('/events/:id/message-texts', async (req, res) =>
    sendOk(res, await d.messages.saveTexts(id(req), body(messageTextsSchema, req), ctx(req))),
  );
  r.get('/message-settings', async (_req, res) => sendOk(res, await d.messages.view()));
  r.patch('/message-settings', async (req, res) =>
    sendOk(res, await d.messages.update(body(messageSettingsUpdateSchema, req), ctx(req))),
  );

  // 엑셀 (POST: 비밀번호를 URL에 남기지 않기 위해)
  r.post('/export', async (req: Request, res: Response) => {
    const file = await d.exporter.build(body(exportRequestSchema, req), ctx(req));
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    res.send(file.buffer);
  });

  // 관리자 계정
  r.get('/users', async (_req, res) => sendOk(res, await d.users.list()));
  r.post('/users', async (req, res) =>
    sendOk(
      res,
      await d.users.create(
        body(
          z.object({
            username: z.string(),
            displayName: z.string().max(50),
            role: z.enum(['SUPER_ADMIN', 'OPERATOR']),
            password: z.string().max(200),
          }),
          req,
        ),
        ctx(req),
      ),
      201,
    ),
  );
  r.patch('/users/:id', async (req, res) =>
    sendOk(
      res,
      await d.users.update(
        id(req),
        body(
          z.object({
            isActive: z.boolean().optional(),
            role: z.enum(['SUPER_ADMIN', 'OPERATOR']).optional(),
            displayName: z.string().max(50).optional(),
          }),
          req,
        ),
        ctx(req),
      ),
    ),
  );
  r.post('/users/:id/password', async (req, res) =>
    sendOk(
      res,
      await d.users.resetPassword(
        id(req),
        body(z.object({ password: z.string().max(200) }), req).password,
        ctx(req),
      ),
    ),
  );
  return r;
}
