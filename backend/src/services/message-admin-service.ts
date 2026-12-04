import { maskPhoneLast4, type AdminMessage, type AdminMessageDetail } from '@sq/shared';
import type { Db } from '../db/prisma.js';
import type { Prisma } from '../generated/prisma/client.js';
import { AppError } from '../lib/errors.js';
import type { OutboxStore } from '../messaging/outbox-store.js';
import type { ActionContext } from './queue-service.js';

const ALERT = ['SMS_FAILED', 'FAILED', 'UNKNOWN'] as const;

type Row = Prisma.MessageOutboxGetPayload<{
  include: { queueEntry: { select: { ticketNumber: true; phoneLast4: true } } };
}>;

function toAdmin(r: Row): AdminMessage {
  return {
    id: r.id,
    entryId: r.queueEntryId,
    ticketNumber: r.queueEntry.ticketNumber,
    phoneMasked: maskPhoneLast4(r.queueEntry.phoneLast4),
    type: r.messageType,
    trigger: r.trigger,
    channel: r.channel,
    status: r.status,
    attemptCount: r.attemptCount,
    lastErrorCode: r.lastErrorCode,
    needsReview: r.needsReview,
    createdAt: r.createdAt.toISOString(),
    finalizedAt: r.finalizedAt ? r.finalizedAt.toISOString() : null,
  };
}

/** 관리자 메시지 발송 내역 (운영 중 행사) */
export class MessageAdminService {
  constructor(
    private readonly db: Db,
    private readonly store: OutboxStore,
  ) {}

  private async activeEventId(): Promise<number> {
    const ev = await this.db.event.findFirst({
      where: { status: 'ACTIVE', activeMarker: 1 },
      select: { id: true },
    });
    if (!ev) throw new AppError('NOT_FOUND', '운영 중인 행사가 없습니다.');
    return ev.id;
  }

  async list(q: { status: string; type: string }): Promise<AdminMessage[]> {
    const where: Prisma.MessageOutboxWhereInput = { eventId: await this.activeEventId() };
    if (q.status === 'ALERT') where.OR = [{ status: { in: [...ALERT] } }, { needsReview: true }];
    else if (q.status !== 'ALL')
      where.status = q.status as Prisma.EnumMessageStatusFilter['equals'];
    if (q.type !== 'ALL') where.messageType = q.type as Prisma.EnumMessageTypeFilter['equals'];
    const rows = await this.db.messageOutbox.findMany({
      where,
      include: { queueEntry: { select: { ticketNumber: true, phoneLast4: true } } },
      orderBy: { id: 'desc' },
      take: 500,
    });
    return rows.map(toAdmin);
  }

  async detail(id: number): Promise<AdminMessageDetail> {
    const r = await this.db.messageOutbox.findFirst({
      where: { id, eventId: await this.activeEventId() },
      include: {
        queueEntry: { select: { ticketNumber: true, phoneLast4: true } },
        logs: { orderBy: { id: 'asc' }, take: 100 },
      },
    });
    if (!r) throw new AppError('NOT_FOUND', '발송 내역을 찾을 수 없습니다.');
    return {
      ...toAdmin(r),
      logs: r.logs.map((l) => ({
        kind: l.kind,
        status: l.mappedStatus,
        code: l.providerStatusCode,
        at: l.createdAt.toISOString(),
        note: l.payloadMasked ? JSON.stringify(l.payloadMasked) : null,
      })),
    };
  }

  /**
   * 결과를 알 수 없는 발송(UNKNOWN)을 담당자가 확인해 처리 (최고관리자)
   * 재발송이 필요하면 호출 화면의 재호출을 사용합니다.
   */
  async resolve(id: number, result: 'SENT' | 'FAILED', ctx: ActionContext): Promise<AdminMessage> {
    const r = await this.db.messageOutbox.findFirst({
      where: { id, eventId: await this.activeEventId() },
    });
    if (!r) throw new AppError('NOT_FOUND', '발송 내역을 찾을 수 없습니다.');
    if (r.status !== 'UNKNOWN' && !(r.status === 'ACCEPTED' && r.needsReview)) {
      throw new AppError('INVALID_TRANSITION', '확인이 필요한 발송만 처리할 수 있습니다.');
    }
    await this.store.setStatus(id, result === 'SENT' ? 'SMS_SUCCESS' : 'FAILED', {
      errorCode: result === 'SENT' ? 'MANUAL_CONFIRMED' : 'MANUAL_FAILED',
      needsReview: false,
    });
    await this.store.log({
      outboxId: id,
      provider: r.provider,
      kind: 'INTERNAL',
      note: { event: 'MANUAL_RESOLVE', result },
    });
    await this.db.auditLog.create({
      data: {
        adminUserId: ctx.adminUserId,
        action: 'MESSAGE_RESOLVE',
        targetType: 'message_outbox',
        targetId: String(id),
        detail: { result },
        ipHash: ctx.ipHash,
      },
    });
    const row = await this.db.messageOutbox.findUniqueOrThrow({
      where: { id },
      include: { queueEntry: { select: { ticketNumber: true, phoneLast4: true } } },
    });
    return toAdmin(row);
  }
}
