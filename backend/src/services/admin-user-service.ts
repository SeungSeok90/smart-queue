import { adminPasswordSchema, adminUsernameSchema, type AdminUserView } from '@sq/shared';
import type { Db } from '../db/prisma.js';
import type { AdminUser } from '../generated/prisma/client.js';
import { AppError } from '../lib/errors.js';
import { hashPassword } from '../lib/password.js';
import type { PrismaSessionStore } from '../session/prisma-session-store.js';
import type { ActionContext } from './queue-service.js';

const view = (u: AdminUser): AdminUserView => ({
  id: u.id,
  username: u.username,
  displayName: u.displayName,
  role: u.role,
  isActive: u.isActive,
  lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
  lockedUntil: u.lockedUntil && u.lockedUntil > new Date() ? u.lockedUntil.toISOString() : null,
});

/** 관리자 계정 관리 (최고관리자) */
export class AdminUserService {
  constructor(
    private readonly db: Db,
    private readonly sessions: PrismaSessionStore,
  ) {}

  async list(): Promise<AdminUserView[]> {
    return (
      await this.db.adminUser.findMany({ orderBy: [{ isActive: 'desc' }, { id: 'asc' }] })
    ).map(view);
  }

  private async audit(ctx: ActionContext, action: string, id: number, detail?: object) {
    await this.db.auditLog.create({
      data: {
        adminUserId: ctx.adminUserId,
        action,
        targetType: 'admin_user',
        targetId: String(id),
        detail: detail as never,
        ipHash: ctx.ipHash,
      },
    });
  }

  async create(
    input: {
      username: string;
      displayName: string;
      role: 'SUPER_ADMIN' | 'OPERATOR';
      password: string;
    },
    ctx: ActionContext,
  ) {
    const username = adminUsernameSchema.safeParse(input.username);
    if (!username.success)
      throw new AppError('VALIDATION_ERROR', username.error.issues[0]?.message);
    const pw = adminPasswordSchema.safeParse(input.password);
    if (!pw.success)
      throw new AppError('VALIDATION_ERROR', pw.error.issues.map((i) => i.message).join(' '));
    if (await this.db.adminUser.findUnique({ where: { username: username.data } })) {
      throw new AppError('VALIDATION_ERROR', '이미 사용 중인 아이디입니다.');
    }
    const u = await this.db.adminUser.create({
      data: {
        username: username.data,
        displayName: input.displayName.trim().slice(0, 50) || username.data,
        role: input.role,
        passwordHash: await hashPassword(pw.data),
      },
    });
    await this.audit(ctx, 'ADMIN_CREATED', u.id, { role: input.role });
    return view(u);
  }

  async update(
    id: number,
    patch: { isActive?: boolean; role?: 'SUPER_ADMIN' | 'OPERATOR'; displayName?: string },
    ctx: ActionContext,
  ) {
    const u = await this.db.adminUser.findUnique({ where: { id } });
    if (!u) throw new AppError('NOT_FOUND', '계정을 찾을 수 없습니다.');
    if (id === ctx.adminUserId && (patch.isActive === false || patch.role === 'OPERATOR')) {
      throw new AppError(
        'INVALID_TRANSITION',
        '본인 계정은 비활성화하거나 권한을 낮출 수 없습니다.',
      );
    }
    const losingSuper =
      u.role === 'SUPER_ADMIN' && (patch.isActive === false || patch.role === 'OPERATOR');
    if (losingSuper) {
      const others = await this.db.adminUser.count({
        where: { role: 'SUPER_ADMIN', isActive: true, id: { not: id } },
      });
      if (others === 0)
        throw new AppError('INVALID_TRANSITION', '활성 최고관리자가 최소 1명은 있어야 합니다.');
    }
    const updated = await this.db.adminUser.update({
      where: { id },
      data: {
        isActive: patch.isActive,
        role: patch.role,
        displayName: patch.displayName?.trim().slice(0, 50) || undefined,
      },
    });
    if (patch.isActive === false || (patch.role && patch.role !== u.role))
      await this.sessions.destroyAllForUser(id);
    await this.audit(ctx, 'ADMIN_UPDATED', id, patch);
    return view(updated);
  }

  /** 비밀번호 재설정: 기존 로그인 세션 모두 종료, 잠금 해제 */
  async resetPassword(id: number, password: string, ctx: ActionContext) {
    const pw = adminPasswordSchema.safeParse(password);
    if (!pw.success)
      throw new AppError('VALIDATION_ERROR', pw.error.issues.map((i) => i.message).join(' '));
    const u = await this.db.adminUser.findUnique({ where: { id } });
    if (!u) throw new AppError('NOT_FOUND', '계정을 찾을 수 없습니다.');
    const updated = await this.db.adminUser.update({
      where: { id },
      data: {
        passwordHash: await hashPassword(pw.data),
        passwordChangedAt: new Date(),
        failedLoginCount: 0,
        lockedUntil: null,
      },
    });
    await this.sessions.destroyAllForUser(id);
    await this.audit(ctx, 'ADMIN_PASSWORD_RESET', id);
    return view(updated);
  }
}
