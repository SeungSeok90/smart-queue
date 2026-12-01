import type { Request, Response } from 'express';
import { registerRequestSchema } from '@sq/shared';
import { z } from 'zod';
import { AppError } from '../lib/errors.js';
import { sendOk } from '../lib/http.js';
import type { PublicEventService } from '../services/public-event-service.js';
import type { RegistrationService } from '../services/registration-service.js';

const publicIdSchema = z.string().regex(/^[0-9A-Za-z]{22}$/);

function publicIdOf(req: Request): string {
  const parsed = publicIdSchema.safeParse(req.params['eventId']);
  if (!parsed.success) throw new AppError('NOT_FOUND', '행사를 찾을 수 없습니다.');
  return parsed.data;
}

export class PublicController {
  constructor(
    private readonly events: PublicEventService,
    private readonly registration: RegistrationService,
  ) {}

  getEvent = async (req: Request, res: Response): Promise<void> => {
    sendOk(res, await this.events.getEvent(publicIdOf(req)));
  };

  getStatus = async (req: Request, res: Response): Promise<void> => {
    sendOk(res, await this.events.getStatus(publicIdOf(req)));
  };

  register = async (req: Request, res: Response): Promise<void> => {
    const publicId = publicIdOf(req);
    const parsed = registerRequestSchema.safeParse(req.body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR');
    const result = await this.registration.registerPublic(publicId, parsed.data);
    sendOk(res, result, 201);
  };
}
