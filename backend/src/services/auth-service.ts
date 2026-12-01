import { AppError } from '../lib/errors.js';
import { verifyDummy, verifyPassword } from '../lib/password.js';
import type { AdminUserRepository } from '../repositories/admin-user-repository.js';
import type { AuditLogRepository } from '../repositories/audit-log-repository.js';

export interface AuthServiceOptions {
  maxFailures: number;
  lockMinutes: number;
}

export interface AuthenticatedAdmin {
  id: number;
  username: string;
  displayName: string;
  role: 'SUPER_ADMIN' | 'OPERATOR';
}

/** 관리자 로그인 처리 (실패 횟수 제한, 잠금, 감사 로그) */
export class AuthService {
  constructor(
    private readonly users: AdminUserRepository,
    private readonly audit: AuditLogRepository,
    private readonly options: AuthServiceOptions,
  ) {}

  async login(
    username: string,
    password: string,
    ipHash: string | null,
  ): Promise<AuthenticatedAdmin> {
    const user = await this.users.findByUsername(username);

    if (!user || !user.isActive) {
      await verifyDummy(password);
      await this.audit.write({
        adminUserId: null,
        action: 'LOGIN_FAILED',
        detail: { reason: 'UNKNOWN_OR_INACTIVE' },
        ipHash,
      });
      throw new AppError('UNAUTHENTICATED', '아이디 또는 비밀번호가 올바르지 않습니다.');
    }

    if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
      await this.audit.write({
        adminUserId: user.id,
        action: 'LOGIN_FAILED',
        detail: { reason: 'LOCKED' },
        ipHash,
      });
      throw new AppError('ACCOUNT_LOCKED');
    }

    const valid = await verifyPassword(user.passwordHash, password);
    if (!valid) {
      const { locked } = await this.users.registerFailure(
        user.id,
        this.options.maxFailures,
        this.options.lockMinutes,
      );
      await this.audit.write({
        adminUserId: user.id,
        action: locked ? 'ACCOUNT_LOCKED' : 'LOGIN_FAILED',
        detail: { reason: 'BAD_PASSWORD' },
        ipHash,
      });
      if (locked) throw new AppError('ACCOUNT_LOCKED');
      throw new AppError('UNAUTHENTICATED', '아이디 또는 비밀번호가 올바르지 않습니다.');
    }

    await this.users.registerSuccess(user.id);
    await this.audit.write({ adminUserId: user.id, action: 'LOGIN', ipHash });
    return { id: user.id, username: user.username, displayName: user.displayName, role: user.role };
  }
}
