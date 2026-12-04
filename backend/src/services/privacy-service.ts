import type { Db } from '../db/prisma.js';
import { AppError } from '../lib/errors.js';
import type { ActionContext } from './queue-service.js';

const DAY_MS = 86_400_000;

/**
 * 개인정보 파기·운영 데이터 초기화 (docs/03-database.md 4절)
 * 운영 중 실수를 막기 위해 종료(CLOSED)된 행사에서만 실행합니다.
 */
export class PrivacyService {
  constructor(private readonly db: Db) {}

  private async closedEvent(eventId: number) {
    const ev = await this.db.event.findUnique({ where: { id: eventId } });
    if (!ev) throw new AppError('NOT_FOUND', '행사를 찾을 수 없습니다.');
    if (ev.status !== 'CLOSED')
      throw new AppError('INVALID_TRANSITION', '종료된 행사에서만 실행할 수 있습니다.');
    return ev;
  }

  /** 전화번호·조회 토큰 등 개인정보 영구 삭제 (통계용 기록은 유지) */
  async purge(eventId: number, actor: ActionContext | null): Promise<{ entries: number }> {
    await this.closedEvent(eventId);
    const result = await this.db.$transaction(async (tx) => {
      const r = await tx.queueEntry.updateMany({
        where: { eventId },
        data: {
          phoneEncrypted: null,
          phoneHash: null,
          phoneLast4: null,
          activeDedupKey: null,
          publicTokenEncrypted: null,
        },
      });
      await tx.messageOutbox.updateMany({ where: { eventId }, data: { expectPhoneHash: null } });
      await tx.event.update({ where: { id: eventId }, data: { purgedAt: new Date() } });
      await tx.auditLog.create({
        data: {
          adminUserId: actor?.adminUserId ?? null,
          action: actor ? 'PURGE_PII' : 'PURGE_PII_AUTO',
          targetType: 'event',
          targetId: String(eventId),
          detail: { entries: r.count },
          ipHash: actor?.ipHash ?? null,
        },
      });
      return r.count;
    });
    return { entries: result };
  }

  /** 운영 데이터 초기화: 해당 행사의 대기·메시지·동의 기록 삭제, 번호 발급 초기화 */
  async reset(eventId: number, actor: ActionContext): Promise<{ entries: number }> {
    const ev = await this.closedEvent(eventId);
    const count = await this.db.$transaction(async (tx) => {
      const outbox = await tx.messageOutbox.findMany({ where: { eventId }, select: { id: true } });
      await tx.messageLog.deleteMany({ where: { outboxId: { in: outbox.map((o) => o.id) } } });
      await tx.messageOutbox.deleteMany({ where: { eventId } });
      await tx.consentLog.deleteMany({ where: { eventId } });
      await tx.queueHistory.deleteMany({ where: { eventId } });
      const r = await tx.queueEntry.deleteMany({ where: { eventId } });
      await tx.event.update({
        where: { id: eventId },
        data: { nextTicketNumber: ev.ticketStartNumber, nextQueuePosition: 1 },
      });
      await tx.auditLog.create({
        data: {
          adminUserId: actor.adminUserId,
          action: 'RESET_DATA',
          targetType: 'event',
          targetId: String(eventId),
          detail: { entries: r.count },
          ipHash: actor.ipHash,
        },
      });
      return r.count;
    });
    return { entries: count };
  }

  /** 보유기간이 지난 종료 행사의 개인정보 자동 파기 (워커가 주기적으로 실행) */
  async purgeExpired(now = new Date()): Promise<number[]> {
    const candidates = await this.db.event.findMany({
      where: { status: 'CLOSED', purgedAt: null, closedAt: { not: null } },
      select: { id: true, closedAt: true, retentionDays: true },
    });
    const done: number[] = [];
    for (const ev of candidates) {
      if (ev.closedAt!.getTime() + ev.retentionDays * DAY_MS <= now.getTime()) {
        await this.purge(ev.id, null);
        done.push(ev.id);
      }
    }
    return done;
  }
}
