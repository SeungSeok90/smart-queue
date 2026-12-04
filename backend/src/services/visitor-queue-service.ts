import { estimateWaitMinutes, type MyQueue } from '@sq/shared';
import type { Db } from '../db/prisma.js';
import { runInTransaction } from '../db/transaction.js';
import { assetUrl } from '../lib/assets.js';
import { AppError } from '../lib/errors.js';
import { hashToken } from '../lib/pii-crypto.js';
import type { QueueNotifier } from '../realtime/notifier.js';
import { loadQueueSnapshot } from './public-event-service.js';

/** 메시지 업체가 확정되기 전까지 발송 작업은 MOCK으로 기록 (Phase 6) */
const DEFAULT_MESSAGE_PROVIDER = 'MOCK';

const NOT_FOUND_MESSAGE = '대기 정보를 찾을 수 없습니다.';

/**
 * 방문자 개인 대기현황 (조회 토큰 기반)
 * 토큰 원본은 저장하지 않고 SHA-256 해시로만 조회합니다.
 */
export class VisitorQueueService {
  constructor(
    private readonly db: Db,
    private readonly notifier: QueueNotifier,
  ) {}

  private async findByToken(token: string) {
    const entry = await this.db.queueEntry.findUnique({
      where: { publicTokenHash: hashToken(token) },
      include: { event: true },
    });
    if (!entry || entry.event.status === 'DRAFT')
      throw new AppError('NOT_FOUND', NOT_FOUND_MESSAGE);
    return entry;
  }

  /** 토큰에 해당하는 대기 건 ID와 행사 공개 ID (실시간 연결용) */
  async resolve(token: string): Promise<{ entryId: number; publicId: string }> {
    const e = await this.findByToken(token);
    return { entryId: e.id, publicId: e.event.publicId };
  }

  async get(token: string): Promise<MyQueue> {
    const e = await this.findByToken(token);
    const snap = await loadQueueSnapshot(this.db, e.eventId);
    let aheadCount: number | null = null;
    let estimated: number | null = null;
    if (e.status === 'WAITING') {
      aheadCount = await this.db.queueEntry.count({
        where: { eventId: e.eventId, status: 'WAITING', queuePosition: { lt: e.queuePosition } },
      });
      estimated = estimateWaitMinutes(
        aheadCount,
        snap.hasActiveService,
        e.event.averageServiceMinutes,
      );
    }
    return {
      event: {
        name: e.event.name,
        boothName: e.event.boothName,
        primaryColor: e.event.primaryColor,
        noticeText: e.event.noticeText,
        logoUrl: assetUrl(e.event.logoPath),
      },
      entry: {
        ticketNumber: e.ticketNumber,
        status: e.status,
        registeredAt: e.registeredAt.toISOString(),
        aheadCount,
        estimatedWaitMinutes: estimated,
        cancellable: e.status === 'WAITING' && e.event.status === 'ACTIVE',
        cancelReason: e.cancelReason,
      },
      now: { callingTicket: snap.callingTicket, inProgressTicket: snap.inProgressTicket },
      serverTime: new Date().toISOString(),
    };
  }

  /** 방문자 직접 취소 (WAITING 상태에서만) */
  async cancel(token: string): Promise<MyQueue> {
    const found = await this.findByToken(token);
    await runInTransaction(this.db, async (tx) => {
      const evRows = await tx.$queryRaw<
        { id: number; status: string; send_cancel_message: number | boolean }[]
      >`
        SELECT id, status, send_cancel_message FROM events WHERE id = ${found.eventId} FOR UPDATE`;
      const ev = evRows[0];
      const rows = await tx.$queryRaw<{ status: string; phone_hash: Uint8Array | null }[]>`
        SELECT status, phone_hash FROM queue_entries WHERE id = ${found.id} FOR UPDATE`;
      const row = rows[0];
      if (!ev || !row) throw new AppError('NOT_FOUND', NOT_FOUND_MESSAGE);
      if (row.status !== 'WAITING' || ev.status !== 'ACTIVE') {
        throw new AppError(
          'INVALID_TRANSITION',
          row.status === 'CALLED' || row.status === 'IN_PROGRESS'
            ? '호출 이후에는 직접 취소할 수 없습니다. 부스 담당자에게 요청해 주세요.'
            : '이미 종료된 대기입니다.',
        );
      }
      await tx.queueEntry.update({
        where: { id: found.id },
        data: {
          status: 'CANCELLED',
          cancelledAt: new Date(),
          cancelReason: 'VISITOR',
          activeDedupKey: null,
          publicTokenEncrypted: null,
          version: { increment: 1 },
        },
      });
      await tx.queueHistory.create({
        data: {
          eventId: ev.id,
          queueEntryId: found.id,
          action: 'CANCEL',
          fromStatus: 'WAITING',
          toStatus: 'CANCELLED',
          actorType: 'VISITOR',
          detail: { reason: 'VISITOR' },
        },
      });
      if (ev.send_cancel_message) {
        await tx.messageOutbox.create({
          data: {
            eventId: ev.id,
            queueEntryId: found.id,
            messageType: 'CANCELLED',
            idempotencyKey: `CANCELLED:${found.id}`,
            trigger: 'AUTO',
            provider: DEFAULT_MESSAGE_PROVIDER,
            expectPhoneHash: row.phone_hash ? new Uint8Array(row.phone_hash) : null,
          },
        });
      }
    });
    this.notifier.entryChanged(found.id, 'queue:cancelled');
    return this.get(token);
  }
}
