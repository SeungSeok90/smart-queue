import type { Request, Response } from 'express';
import { QUEUE_TOKEN_PATTERN } from '@sq/shared';
import { AppError } from '../lib/errors.js';
import { sendOk } from '../lib/http.js';
import type { KeyedRateLimiter } from '../lib/phone-rate-limiter.js';
import type { VisitorQueueService } from '../services/visitor-queue-service.js';

/**
 * 방문자 개인 대기현황 API
 * 조회 토큰 무작위 대입 방어: 같은 IP에서 없는 토큰 조회가 한도를 넘으면 잠시 모든 토큰 조회를 차단
 */
export class VisitorQueueController {
  constructor(
    private readonly service: VisitorQueueService,
    private readonly missLimiter: KeyedRateLimiter,
  ) {}

  private async withToken<T>(req: Request, fn: (token: string) => Promise<T>): Promise<T> {
    const ip = req.ip ?? 'unknown';
    if (this.missLimiter.isLimited(ip)) throw new AppError('RATE_LIMITED');
    const token = String(req.params['token'] ?? '');
    try {
      if (!QUEUE_TOKEN_PATTERN.test(token))
        throw new AppError('NOT_FOUND', '대기 정보를 찾을 수 없습니다.');
      return await fn(token);
    } catch (err) {
      if (err instanceof AppError && err.code === 'NOT_FOUND') this.missLimiter.consume(ip);
      throw err;
    }
  }

  get = async (req: Request, res: Response) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    sendOk(res, await this.withToken(req, (t) => this.service.get(t)));
  };

  cancel = async (req: Request, res: Response) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    sendOk(res, await this.withToken(req, (t) => this.service.cancel(t)));
  };
}
