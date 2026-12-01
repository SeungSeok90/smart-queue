import type { Db } from '../db/prisma.js';
import type { AdminRole } from '../generated/prisma/client.js';

export interface FailureResult {
  locked: boolean;
}

export class AdminUserRepository {
  constructor(private readonly db: Db) {}

  findByUsername(username: string) {
    return this.db.adminUser.findUnique({ where: { username } });
  }

  findById(id: number) {
    return this.db.adminUser.findUnique({ where: { id } });
  }

  create(input: { username: string; displayName: string; passwordHash: string; role: AdminRole }) {
    return this.db.adminUser.create({ data: input });
  }

  /**
   * 로그인 실패 횟수를 원자적으로 증가시키고, 한도에 도달하면 잠급니다.
   * 잠글 때 실패 횟수를 0으로 되돌려 잠금 해제 후 다시 한도만큼 시도할 수 있게 합니다.
   */
  async registerFailure(
    id: number,
    maxFailures: number,
    lockMinutes: number,
  ): Promise<FailureResult> {
    return this.db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ failed_login_count: number }[]>`
        SELECT failed_login_count FROM admin_users WHERE id = ${id} FOR UPDATE`;
      const next = Number(rows[0]?.failed_login_count ?? 0) + 1;
      if (next >= maxFailures) {
        await tx.adminUser.update({
          where: { id },
          data: {
            failedLoginCount: 0,
            lockedUntil: new Date(Date.now() + lockMinutes * 60_000),
          },
        });
        return { locked: true };
      }
      await tx.adminUser.update({ where: { id }, data: { failedLoginCount: next } });
      return { locked: false };
    });
  }

  async registerSuccess(id: number): Promise<void> {
    await this.db.adminUser.update({
      where: { id },
      data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() },
    });
  }
}
