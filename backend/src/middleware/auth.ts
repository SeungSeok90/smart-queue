import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { AdminRole } from '@sq/shared';
import { AppError } from '../lib/errors.js';
import type { AdminUserRepository } from '../repositories/admin-user-repository.js';

/**
 * 세션에 로그인 정보가 있으면 관리자 정보를 req.admin에 담습니다.
 * 계정이 비활성화되었거나 로그인 이후 비밀번호가 바뀐 경우 세션을 폐기합니다.
 */
export function loadAdmin(users: AdminUserRepository): RequestHandler {
  return async (req, _res, next) => {
    try {
      const userId = req.session?.adminUserId;
      if (!userId) return next();
      const user = await users.findById(userId);
      const authenticatedAt = req.session.authenticatedAt ?? 0;
      const invalid = !user || !user.isActive || user.passwordChangedAt.getTime() > authenticatedAt;
      if (invalid) {
        await new Promise<void>((resolve) => req.session.destroy(() => resolve()));
        return next();
      }
      req.admin = {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        role: user.role,
      };
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  if (!req.admin) return next(new AppError('UNAUTHENTICATED'));
  next();
}

/** 지정한 역할 중 하나를 가진 관리자만 허용 (SUPER_ADMIN은 항상 허용) */
export function requireRole(...roles: AdminRole[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.admin) return next(new AppError('UNAUTHENTICATED'));
    if (req.admin.role === 'SUPER_ADMIN' || roles.includes(req.admin.role)) return next();
    next(new AppError('FORBIDDEN'));
  };
}
