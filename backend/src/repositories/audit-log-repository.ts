import type { Db } from '../db/prisma.js';
import type { Prisma } from '../generated/prisma/client.js';

export interface AuditEntry {
  adminUserId: number | null;
  action: string;
  targetType?: string;
  targetId?: string;
  /** 개인정보를 넣지 마십시오 (마스킹된 값만) */
  detail?: Prisma.InputJsonValue;
  ipHash?: string | null;
}

export class AuditLogRepository {
  constructor(private readonly db: Db) {}

  async write(entry: AuditEntry): Promise<void> {
    await this.db.auditLog.create({
      data: {
        adminUserId: entry.adminUserId,
        action: entry.action,
        targetType: entry.targetType ?? null,
        targetId: entry.targetId ?? null,
        detail: entry.detail ?? undefined,
        ipHash: entry.ipHash ?? null,
      },
    });
  }
}
