import type { Db } from '../db/prisma.js';
import { isUniqueViolation } from '../db/transaction.js';
import { AppError } from '../lib/errors.js';
import type { OutboxStore } from '../messaging/outbox-store.js';
import { WebhookAuthError, type MessageProvider } from '../messaging/types.js';

/** 발송 업체 결과 웹훅 처리 (서명 검증 → 중복 무시 → 순위 규칙으로 반영) */
export class WebhookService {
  constructor(
    private readonly db: Db,
    private readonly store: OutboxStore,
    private readonly providers: Record<string, MessageProvider>,
  ) {}

  async handle(
    providerParam: string,
    headers: Record<string, string | string[] | undefined>,
    raw: Buffer,
  ) {
    const name = providerParam.toUpperCase();
    const provider = this.providers[name];
    if (!provider) throw new AppError('NOT_FOUND');
    let events;
    try {
      events = await provider.handleWebhook(headers, raw);
    } catch (err) {
      if (err instanceof WebhookAuthError)
        throw new AppError('FORBIDDEN', '서명이 올바르지 않습니다.');
      throw new AppError('VALIDATION_ERROR');
    }
    let applied = 0;
    for (const e of events) {
      const outbox = await this.db.messageOutbox.findFirst({
        where: { provider: name, providerMessageId: e.providerMessageId },
        select: { id: true },
      });
      try {
        await this.store.log({
          outboxId: outbox?.id ?? null,
          provider: name,
          kind: 'WEBHOOK',
          webhookEventId: e.eventId,
          providerStatusCode: e.providerCode,
          mappedStatus: e.status,
        });
      } catch (err) {
        if (isUniqueViolation(err, 'uq_webhook_event')) continue; // 중복 수신 무시
        throw err;
      }
      if (outbox && (await this.store.setStatus(outbox.id, e.status))) applied += 1;
    }
    return { received: events.length, applied };
  }
}
