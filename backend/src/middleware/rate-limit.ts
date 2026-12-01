import { rateLimit } from 'express-rate-limit';
import { AppError } from '../lib/errors.js';

/**
 * IP 기준 요청 제한
 * 행사장 Wi-Fi는 여러 기기가 같은 공인 IP를 쓰므로 IP 기준 한도는 넉넉하게 두고,
 * 계정·번호 기준 제한(로그인 잠금 등)을 함께 사용합니다.
 */
export function createIpRateLimiter(options: { windowMs: number; limit: number }) {
  return rateLimit({
    windowMs: options.windowMs,
    limit: options.limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, _res, next) => next(new AppError('RATE_LIMITED')),
  });
}
