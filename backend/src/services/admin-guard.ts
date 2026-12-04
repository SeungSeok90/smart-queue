import type { Db } from '../db/prisma.js';
import { AppError } from '../lib/errors.js';
import { verifyPassword } from '../lib/password.js';

/** 위험 작업 전 본인 비밀번호 재확인 */
export async function confirmPassword(
  db: Db,
  adminUserId: number,
  password: string | undefined,
  ipHash: string | null,
  action: string,
): Promise<void> {
  const user = await db.adminUser.findUnique({ where: { id: adminUserId } });
  const ok = !!user && !!password && (await verifyPassword(user.passwordHash, password));
  if (!ok) {
    await db.auditLog.create({
      data: { adminUserId, action: 'DANGER_CONFIRM_FAILED', detail: { action }, ipHash },
    });
    throw new AppError('FORBIDDEN', '비밀번호가 올바르지 않습니다.');
  }
}
