import type { Db } from '../db/prisma.js';
import type { Prisma } from '../generated/prisma/client.js';
import { isFinal, STATUS_RANK } from './status.js';
import type { Channel, MessageStatus } from './types.js';

/** 발송 결과 변경 알림 (관리자 화면 실시간 갱신용) */
export interface MessageNotifier {
  messageChanged(outboxId: number): void;
}

export const noopMessageNotifier: MessageNotifier = { messageChanged: () => undefined };

export interface StatusExtra {
  providerMessageId?: string;
  errorCode?: string | null;
  nextAttemptAt?: Date;
  needsReview?: boolean;
  channel?: Channel;
}

/**
 * 발송 작업 상태 저장 (워커·웹훅·관리자 공용)
 * 순위가 낮아지는 변경은 무시합니다. 최종 상태는 바뀌지 않습니다.
 */
export class OutboxStore {
  constructor(
    private readonly db: Db,
    private readonly notifier: MessageNotifier = noopMessageNotifier,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async setStatus(id: number, status: MessageStatus, extra: StatusExtra = {}): Promise<boolean> {
    const rank = STATUS_RANK[status];
    const final = isFinal(status);
    // 같은 순위의 중간 상태끼리(ACCEPTED ↔ UNKNOWN)는 허용, 최종 상태 이후는 변경 불가
    const rankCond: Prisma.MessageOutboxWhereInput = final
      ? { statusRank: { lt: rank } }
      : { OR: [{ statusRank: { lt: rank } }, { statusRank: rank }] };
    const data: Prisma.MessageOutboxUpdateManyMutationInput = {
      status,
      statusRank: rank,
      lockedBy: null,
      leaseUntil: null,
    };
    if (final) data.finalizedAt = this.now();
    if (extra.providerMessageId) data.providerMessageId = extra.providerMessageId;
    if (extra.errorCode !== undefined) data.lastErrorCode = extra.errorCode;
    if (extra.nextAttemptAt) data.nextAttemptAt = extra.nextAttemptAt;
    if (extra.needsReview !== undefined) data.needsReview = extra.needsReview;
    if (extra.channel) data.channel = extra.channel;
    const r = await this.db.messageOutbox.updateMany({ where: { id, ...rankCond }, data });
    if (r.count > 0) this.notifier.messageChanged(id);
    return r.count > 0;
  }

  /** 발송 기록 (개인정보·문구·링크는 넣지 않음) */
  async log(entry: {
    outboxId: number | null;
    provider: string;
    kind: 'REQUEST' | 'RESPONSE' | 'WEBHOOK' | 'POLL' | 'INTERNAL';
    channel?: Channel | null;
    providerStatusCode?: string | null;
    mappedStatus?: MessageStatus | null;
    webhookEventId?: string | null;
    note?: Prisma.InputJsonValue;
  }): Promise<void> {
    await this.db.messageLog.create({
      data: {
        outboxId: entry.outboxId,
        provider: entry.provider,
        kind: entry.kind,
        channel: entry.channel ?? null,
        providerStatusCode: entry.providerStatusCode ?? null,
        mappedStatus: entry.mappedStatus ?? null,
        webhookEventId: entry.webhookEventId ?? null,
        payloadMasked: entry.note ?? undefined,
      },
    });
  }
}
