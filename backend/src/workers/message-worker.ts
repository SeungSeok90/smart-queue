import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import type { Db } from '../db/prisma.js';
import { decrypt, hashPhone, type PiiKeys } from '../lib/pii-crypto.js';
import { OutboxStore, type MessageNotifier } from '../messaging/outbox-store.js';
import type { MessageSettings } from '../messaging/settings.js';
import {
  channelFor,
  DEFAULT_TEXTS,
  NEEDS_LINK,
  renderText,
  smsBytes,
  type TextMessageType,
} from '../messaging/sms-text.js';
import { ProviderTimeoutError, type MessageProvider } from '../messaging/types.js';

export interface WorkerDeps {
  db: Db;
  keys: PiiKeys;
  publicBaseUrl: string;
  providers: Record<string, MessageProvider>;
  settings: MessageSettings;
  liveAllowed: boolean;
  notifier: MessageNotifier;
  logger: Logger;
  workerId?: string;
  now?: () => Date;
  leaseMs?: number;
  firstPollMs?: number;
  pollIntervalMs?: number;
  reviewAfterMs?: number;
  sendTimeoutMs?: number;
  batchSize?: number;
  /** 동시에 보내는 문자 수 (업체 요청 제한에 맞춰 조정) */
  concurrency?: number;
}

const ACTIVE = ['WAITING', 'CALLED', 'IN_PROGRESS'];

/**
 * 문자 발송 워커 (docs/06-messaging.md 6~10절)
 * - PENDING 작업을 SKIP LOCKED로 가져와 처리 (여러 워커가 동시에 돌아도 한 번만 처리)
 * - 발송 직전 재검증, 결과 불명확 시 자동 재전송 금지, 처리 중 중단된 작업 복구
 */
export class MessageWorker {
  readonly id: string;
  private readonly store: OutboxStore;
  private readonly now: () => Date;
  private readonly leaseMs: number;
  private readonly firstPollMs: number;
  private readonly pollIntervalMs: number;
  private readonly reviewAfterMs: number;
  private readonly sendTimeoutMs: number;
  private readonly batchSize: number;
  private readonly concurrency: number;

  constructor(private readonly d: WorkerDeps) {
    this.id = d.workerId ?? `worker-${randomUUID().slice(0, 8)}`;
    this.now = d.now ?? (() => new Date());
    this.store = new OutboxStore(d.db, d.notifier, this.now);
    this.leaseMs = d.leaseMs ?? 60_000;
    this.firstPollMs = d.firstPollMs ?? 3_000;
    this.pollIntervalMs = d.pollIntervalMs ?? 30_000;
    this.reviewAfterMs = d.reviewAfterMs ?? 10 * 60_000;
    this.sendTimeoutMs = d.sendTimeoutMs ?? 10_000;
    this.batchSize = d.batchSize ?? 20;
    this.concurrency = Math.max(1, d.concurrency ?? 5);
  }

  private later(ms: number): Date {
    return new Date(this.now().getTime() + ms);
  }

  /** 한 번의 처리 주기 */
  async tick(): Promise<{ processed: number; polled: number; recovered: number; more: boolean }> {
    const recovered = await this.recoverExpired();
    const ids = await this.claim();
    // 동시에 concurrency건씩 발송 (각 작업은 이미 이 워커가 선점했으므로 중복 처리 없음)
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(this.concurrency, ids.length) }, async () => {
        while (next < ids.length) {
          const id = ids[next++]!;
          try {
            await this.process(id);
          } catch (err) {
            this.d.logger.error({ err, outboxId: id }, 'message process error');
          }
        }
      }),
    );
    const polled = await this.pollResults();
    // 한 묶음을 꽉 채웠다면 남은 작업이 있을 가능성이 높음 → 쉬지 않고 다음 주기
    return { processed: ids.length, polled, recovered, more: ids.length >= this.batchSize };
  }

  /** 처리 기한이 지난 PROCESSING 작업 복구 (워커가 중간에 종료된 경우) */
  async recoverExpired(): Promise<number> {
    const expired = await this.d.db.messageOutbox.findMany({
      where: { status: 'PROCESSING', leaseUntil: { lt: this.now() } },
      select: { id: true, requestSentAt: true, provider: true },
    });
    for (const e of expired) {
      if (!e.requestSentAt) {
        // 아직 업체에 보내지 않았으므로 다시 처리해도 안전
        const r = await this.d.db.messageOutbox.updateMany({
          where: { id: e.id, status: 'PROCESSING' },
          data: {
            status: 'PENDING',
            statusRank: 0,
            lockedBy: null,
            leaseUntil: null,
            nextAttemptAt: this.now(),
          },
        });
        if (r.count)
          await this.store.log({
            outboxId: e.id,
            provider: e.provider,
            kind: 'INTERNAL',
            note: { event: 'RECOVERED_TO_PENDING' },
          });
      } else {
        // 업체에 요청했을 수 있으므로 재전송하지 않고 결과 조회로 확인
        const r = await this.d.db.messageOutbox.updateMany({
          where: { id: e.id, status: 'PROCESSING' },
          data: {
            status: 'UNKNOWN',
            statusRank: 2,
            lockedBy: null,
            leaseUntil: null,
            nextAttemptAt: this.now(),
            lastErrorCode: 'WORKER_INTERRUPTED',
          },
        });
        if (r.count) {
          await this.store.log({
            outboxId: e.id,
            provider: e.provider,
            kind: 'INTERNAL',
            mappedStatus: 'UNKNOWN',
            note: { event: 'RECOVERED_TO_UNKNOWN' },
          });
          this.d.notifier.messageChanged(e.id);
        }
      }
    }
    return expired.length;
  }

  /** 처리할 작업을 잠그고 PROCESSING으로 표시 (호출·재호출 문자를 등록 안내보다 먼저) */
  async claim(): Promise<number[]> {
    const now = this.now();
    return this.d.db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: number }[]>`
        SELECT id FROM message_outbox
        WHERE status = 'PENDING' AND next_attempt_at <= ${now}
        ORDER BY CASE WHEN message_type IN ('CALLED', 'RECALLED') THEN 0 ELSE 1 END, id
        LIMIT ${this.batchSize} FOR UPDATE SKIP LOCKED`;
      const ids = rows.map((r) => Number(r.id));
      if (ids.length === 0) return [];
      await tx.messageOutbox.updateMany({
        where: { id: { in: ids } },
        data: {
          status: 'PROCESSING',
          statusRank: 1,
          lockedBy: this.id,
          leaseUntil: this.later(this.leaseMs),
          attemptCount: { increment: 1 },
        },
      });
      return ids;
    });
  }

  private async process(id: number): Promise<void> {
    const job = await this.d.db.messageOutbox.findUnique({
      where: { id },
      include: { queueEntry: true, event: true },
    });
    if (!job || job.status !== 'PROCESSING' || job.lockedBy !== this.id) return;
    const entry = job.queueEntry;
    const type = job.messageType as TextMessageType;

    // ① 발송 직전 재검증
    const skip = this.revalidate(
      job.messageType,
      job.expectCallCount,
      job.expectPhoneHash,
      entry,
      job.event.status,
    );
    if (skip) {
      await this.store.setStatus(id, 'SKIPPED', { errorCode: skip });
      await this.store.log({
        outboxId: id,
        provider: job.provider,
        kind: 'INTERNAL',
        mappedStatus: 'SKIPPED',
        note: { reason: skip },
      });
      return;
    }

    // ② 발송 모드·업체·상한
    const settings = await this.d.settings.get();
    const providerName = settings.mode === 'MOCK' ? 'MOCK' : settings.provider;
    const provider = providerName ? this.d.providers[providerName] : undefined;
    const fail = async (code: string) => {
      await this.store.setStatus(id, 'FAILED', { errorCode: code });
      await this.store.log({
        outboxId: id,
        provider: providerName ?? 'NONE',
        kind: 'INTERNAL',
        mappedStatus: 'FAILED',
        note: { reason: code },
      });
    };
    if (!provider) return fail('PROVIDER_NOT_CONFIGURED');
    if (settings.mode === 'LIVE' && !this.d.liveAllowed) return fail('LIVE_NOT_ALLOWED');
    // ③ 문구 생성 (번호·토큰은 메모리에서만 복호화)
    const phone = decrypt(entry.phoneEncrypted!, this.d.keys.phoneEncKey);
    if (settings.mode === 'TEST') {
      const h = Buffer.from(hashPhone(phone, this.d.keys)).toString('hex');
      if (!settings.testRecipientHashes.includes(h)) return fail('TEST_MODE_BLOCKED');
    }
    const token = entry.publicTokenEncrypted
      ? decrypt(entry.publicTokenEncrypted, this.d.keys.tokenEncKey)
      : null;
    const link = token ? `${this.d.publicBaseUrl.replace(/\/$/, '')}/q/${token}` : null;
    const template = await this.d.db.messageTemplate.findFirst({
      where: { eventId: job.eventId, messageType: job.messageType, isEnabled: true },
      orderBy: { updatedAt: 'desc' },
      select: { smsText: true },
    });
    const text = renderText(template?.smsText || DEFAULT_TEXTS[type], {
      booth: job.event.boothName,
      event: job.event.name,
      ticket: entry.ticketNumber,
      link: NEEDS_LINK.includes(type) ? link : null,
    });
    const channel = channelFor(text);

    // ④ 행사 발송 한도 확인 + 업체 요청 전 기록을 행사 단위로 잠가 한 번에 하나씩
    //    (동시 발송 중에도 한도를 넘지 않음. 기록 이후 중단되면 재전송하지 않고 조회로 확인)
    const reserved = await this.d.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM events WHERE id = ${job.eventId} FOR UPDATE`;
      const sentCount = await tx.messageOutbox.count({
        where: { eventId: job.eventId, requestSentAt: { not: null } },
      });
      if (sentCount >= job.event.maxMessagesPerEvent) return false;
      await tx.messageOutbox.update({
        where: { id },
        data: { requestSentAt: this.now(), provider: provider.name, channel },
      });
      return true;
    });
    if (!reserved) return fail('EVENT_LIMIT');
    await this.store.log({
      outboxId: id,
      provider: provider.name,
      kind: 'REQUEST',
      channel,
      note: { type, bytes: smsBytes(text) },
    });

    try {
      const res = await this.withTimeout(
        provider.sendSms({ idempotencyKey: job.idempotencyKey, to: phone, text, channel }),
      );
      if (res.outcome === 'ACCEPTED') {
        await this.store.setStatus(id, 'ACCEPTED', {
          providerMessageId: res.providerMessageId,
          nextAttemptAt: this.later(this.firstPollMs),
          errorCode: null,
        });
        await this.store.log({
          outboxId: id,
          provider: provider.name,
          kind: 'RESPONSE',
          mappedStatus: 'ACCEPTED',
          note: { outcome: 'ACCEPTED' },
        });
      } else {
        await this.store.setStatus(id, 'FAILED', { errorCode: res.errorCode ?? 'REJECTED' });
        await this.store.log({
          outboxId: id,
          provider: provider.name,
          kind: 'RESPONSE',
          mappedStatus: 'FAILED',
          providerStatusCode: res.errorCode ?? null,
          note: { outcome: 'REJECTED' },
        });
      }
    } catch (err) {
      // 결과를 알 수 없음 → 자동 재전송하지 않고 조회로 확인
      const code = err instanceof ProviderTimeoutError ? 'TIMEOUT' : 'SEND_ERROR';
      await this.store.setStatus(id, 'UNKNOWN', {
        errorCode: code,
        nextAttemptAt: this.later(this.firstPollMs),
      });
      await this.store.log({
        outboxId: id,
        provider: provider.name,
        kind: 'RESPONSE',
        mappedStatus: 'UNKNOWN',
        note: { error: code },
      });
    }
  }

  private revalidate(
    type: string,
    expectCallCount: number | null,
    expectPhoneHash: Uint8Array | null,
    entry: {
      status: string;
      callCount: number;
      phoneHash: Uint8Array | null;
      phoneEncrypted: Uint8Array | null;
      publicTokenEncrypted: Uint8Array | null;
    },
    eventStatus: string,
  ): string | null {
    if (eventStatus !== 'ACTIVE') return 'EVENT_NOT_ACTIVE';
    if (!entry.phoneEncrypted || !entry.phoneHash) return 'PII_PURGED';
    if (expectPhoneHash && !Buffer.from(expectPhoneHash).equals(Buffer.from(entry.phoneHash)))
      return 'PHONE_CHANGED';
    if (type === 'REGISTERED' && !ACTIVE.includes(entry.status)) return 'NOT_ACTIVE';
    if (
      (type === 'CALLED' || type === 'RECALLED') &&
      (entry.status !== 'CALLED' || entry.callCount !== expectCallCount)
    )
      return 'STALE_CALL';
    if (type === 'CANCELLED' && entry.status !== 'CANCELLED') return 'NOT_CANCELLED';
    if (NEEDS_LINK.includes(type as TextMessageType) && !entry.publicTokenEncrypted)
      return 'TOKEN_MISSING';
    return null;
  }

  /** 접수됨·확인 필요 작업의 최종 결과 조회 */
  async pollResults(): Promise<number> {
    const rows = await this.d.db.messageOutbox.findMany({
      where: {
        status: { in: ['ACCEPTED', 'UNKNOWN'] },
        nextAttemptAt: { lte: this.now() },
        needsReview: false,
      },
      take: 50,
      orderBy: { nextAttemptAt: 'asc' },
    });
    for (const r of rows) {
      const provider = this.d.providers[r.provider];
      const scheduleNext = () =>
        this.d.db.messageOutbox.updateMany({
          where: { id: r.id, status: r.status },
          data: { nextAttemptAt: this.later(this.pollIntervalMs) },
        });
      const tooOld =
        r.requestSentAt && this.now().getTime() - r.requestSentAt.getTime() > this.reviewAfterMs;
      if (!provider || (!r.providerMessageId && !provider.capabilities.lookupByIdempotencyKey)) {
        if (tooOld) await this.markReview(r.id, r.provider);
        else await scheduleNext();
        continue;
      }
      let res;
      try {
        res = await this.withTimeout(
          provider.getMessageStatus({
            providerMessageId: r.providerMessageId,
            idempotencyKey: r.idempotencyKey,
          }),
        );
      } catch {
        await scheduleNext();
        continue;
      }
      await this.store.log({
        outboxId: r.id,
        provider: r.provider,
        kind: 'POLL',
        providerStatusCode: res?.providerCode ?? null,
        mappedStatus: res?.status ?? null,
      });
      if (!res) {
        if (tooOld) await this.markReview(r.id, r.provider);
        else await scheduleNext();
        continue;
      }
      if (res.status === 'ACCEPTED') {
        await this.store.setStatus(r.id, 'ACCEPTED', {
          providerMessageId: res.providerMessageId,
          nextAttemptAt: this.later(this.pollIntervalMs),
        });
        if (tooOld) await this.markReview(r.id, r.provider);
      } else {
        await this.store.setStatus(r.id, res.status, {
          providerMessageId: res.providerMessageId,
          errorCode: res.status === 'SMS_FAILED' ? res.providerCode : null,
        });
      }
    }
    return rows.length;
  }

  private async markReview(id: number, provider: string): Promise<void> {
    await this.d.db.messageOutbox.update({ where: { id }, data: { needsReview: true } });
    await this.store.log({
      outboxId: id,
      provider,
      kind: 'INTERNAL',
      note: { event: 'NEEDS_REVIEW' },
    });
    this.d.notifier.messageChanged(id);
  }

  private withTimeout<T>(p: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const t = setTimeout(() => reject(new ProviderTimeoutError()), this.sendTimeoutMs);
      p.then(
        (v) => {
          clearTimeout(t);
          resolve(v);
        },
        (e: unknown) => {
          clearTimeout(t);
          reject(e instanceof Error ? e : new Error(String(e)));
        },
      );
    });
  }
}
