import type { Request, Response } from 'express';
import {
  cancelSchema,
  manualRegisterSchema,
  phoneUpdateSchema,
  queueListQuerySchema,
  registrationToggleSchema,
  stateChangeSchema,
} from '@sq/shared';
import { z } from 'zod';
import { AppError } from '../lib/errors.js';
import { hashIp } from '../lib/crypto.js';
import { sendOk } from '../lib/http.js';
import type { ActionContext, QueueService } from '../services/queue-service.js';

const idSchema = z.coerce.number().int().positive();

export class AdminQueueController {
  constructor(
    private readonly queue: QueueService,
    private readonly ipHashSecret: string,
  ) {}

  private ctx(req: Request): ActionContext {
    if (!req.admin) throw new AppError('UNAUTHENTICATED');
    return { adminUserId: req.admin.id, ipHash: hashIp(req.ip, this.ipHashSecret) };
  }

  private id(req: Request): number {
    const parsed = idSchema.safeParse(req.params['id']);
    if (!parsed.success) throw new AppError('NOT_FOUND', '대기 정보를 찾을 수 없습니다.');
    return parsed.data;
  }

  private body<T>(schema: z.ZodType<T>, req: Request, message?: string): T {
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) throw new AppError('VALIDATION_ERROR', message);
    return parsed.data;
  }

  dashboard = async (_req: Request, res: Response) => sendOk(res, await this.queue.dashboard());

  list = async (req: Request, res: Response) => {
    const parsed = queueListQuerySchema.safeParse(req.query);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR');
    sendOk(res, await this.queue.list(parsed.data));
  };

  manualRegister = async (req: Request, res: Response) => {
    const b = this.body(manualRegisterSchema, req, '전화번호와 동의 확인이 필요합니다.');
    sendOk(res, await this.queue.manualRegister(b.phone, b.clientRequestId, this.ctx(req)), 201);
  };

  callNext = async (req: Request, res: Response) =>
    sendOk(res, await this.queue.callNext(this.ctx(req)));

  recall = async (req: Request, res: Response) => {
    const b = this.body(stateChangeSchema, req);
    sendOk(res, await this.queue.recall(this.id(req), this.ctx(req), b.expectedVersion));
  };

  start = async (req: Request, res: Response) => {
    const b = this.body(stateChangeSchema, req);
    sendOk(res, await this.queue.start(this.id(req), this.ctx(req), b.expectedVersion));
  };

  complete = async (req: Request, res: Response) => {
    const b = this.body(stateChangeSchema, req);
    sendOk(res, await this.queue.complete(this.id(req), this.ctx(req), b.expectedVersion));
  };

  moveToEnd = async (req: Request, res: Response) => {
    const b = this.body(stateChangeSchema, req);
    sendOk(res, await this.queue.moveToEnd(this.id(req), this.ctx(req), b.expectedVersion));
  };

  cancel = async (req: Request, res: Response) => {
    const b = this.body(cancelSchema, req, '취소 사유를 선택해 주세요.');
    sendOk(
      res,
      await this.queue.cancel(this.id(req), b.reason, b.note, this.ctx(req), b.expectedVersion),
    );
  };

  updatePhone = async (req: Request, res: Response) => {
    const b = this.body(phoneUpdateSchema, req);
    sendOk(
      res,
      await this.queue.updatePhone(this.id(req), b.phone, this.ctx(req), b.expectedVersion),
    );
  };

  setRegistration = async (req: Request, res: Response) => {
    const b = this.body(registrationToggleSchema, req);
    sendOk(res, await this.queue.setRegistrationEnabled(b.enabled, this.ctx(req)));
  };
}
