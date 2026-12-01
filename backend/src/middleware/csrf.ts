import type { NextFunction, Request, Response } from 'express';
import { CSRF_HEADER } from '@sq/shared';
import { AppError } from '../lib/errors.js';
import { safeEqual } from '../lib/crypto.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * 상태를 바꾸는 요청(POST/PATCH/PUT/DELETE)에 대해
 * 세션에 저장된 CSRF 토큰과 X-CSRF-Token 헤더가 일치하는지 검사합니다.
 * (SameSite=Strict 쿠키와 함께 이중으로 방어)
 */
export function requireCsrf(req: Request, _res: Response, next: NextFunction): void {
  if (SAFE_METHODS.has(req.method)) return next();
  const expected = req.session?.csrfToken;
  const actual = req.get(CSRF_HEADER);
  if (!expected || !actual || !safeEqual(expected, actual)) {
    return next(new AppError('CSRF_INVALID'));
  }
  next();
}
