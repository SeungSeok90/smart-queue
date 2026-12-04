import {
  isValidPhone,
  maskPhoneLast4,
  normalizePhone,
  type AdminEntry,
  type Dashboard,
  type QueueListQuery,
  type QueueStatus,
} from '@sq/shared';
import type { Db } from '../db/prisma.js';
import { isUniqueViolation, runInTransaction, type Tx } from '../db/transaction.js';
import type { Prisma } from '../generated/prisma/client.js';
import { AppError } from '../lib/errors.js';
import { hashPhone, protectPhone, type PiiKeys } from '../lib/pii-crypto.js';
import { noopNotifier, type QueueNotifier } from '../realtime/notifier.js';
import type { RegistrationService } from './registration-service.js';
import type { RealtimeEvent } from '@sq/shared';

/** 메시지 업체가 확정되기 전까지 발송 작업은 MOCK으로 기록 (Phase 6) */
const DEFAULT_MESSAGE_PROVIDER = 'MOCK';

interface EventLockRow {
  id: number;
  public_id: string;
  next_queue_position: number;
  max_recalls_per_entry: number;
  send_cancel_message: number | boolean;
}

interface EntryLockRow {
  id: number;
  status: QueueStatus;
  version: number;
  call_count: number;
}

export interface ActionContext {
  adminUserId: number;
  ipHash: string | null;
}

type Action = 'CALL' | 'RECALL' | 'START' | 'COMPLETE' | 'MOVE_TO_END' | 'CANCEL' | 'PHONE_UPDATE';

/** 허용 상태 전환 (docs/04-queue-logic.md 2절) */
const ALLOWED_FROM: Record<Exclude<Action, 'CALL'>, QueueStatus[]> = {
  RECALL: ['CALLED'],
  START: ['CALLED'],
  COMPLETE: ['IN_PROGRESS'],
  MOVE_TO_END: ['CALLED'],
  CANCEL: ['WAITING', 'CALLED', 'IN_PROGRESS'],
  PHONE_UPDATE: ['WAITING', 'CALLED', 'IN_PROGRESS'],
};

const AUDIT_ACTION: Record<Action, string> = {
  CALL: 'CALL_NEXT',
  RECALL: 'RECALL',
  START: 'START',
  COMPLETE: 'COMPLETE',
  MOVE_TO_END: 'MOVE_TO_END',
  CANCEL: 'CANCEL',
  PHONE_UPDATE: 'PHONE_UPDATE',
};

const ACTIVE_STATUSES: QueueStatus[] = ['WAITING', 'CALLED', 'IN_PROGRESS'];

const WITH_LAST_MESSAGE = {
  messageOutbox: {
    orderBy: { id: 'desc' },
    take: 1,
    select: { messageType: true, status: true },
  },
} as const satisfies Prisma.QueueEntryInclude;

type EntryWithMessage = Prisma.QueueEntryGetPayload<{ include: typeof WITH_LAST_MESSAGE }>;

function iso(d: Date | null): string | null {
  return d ? d.toISOString() : null;
}

export function toAdminEntry(e: EntryWithMessage, order: number | null): AdminEntry {
  const last = e.messageOutbox[0];
  return {
    id: e.id,
    ticketNumber: e.ticketNumber,
    order,
    phoneMasked: maskPhoneLast4(e.phoneLast4),
    source: e.registrationSource,
    status: e.status,
    registeredAt: e.registeredAt.toISOString(),
    calledAt: iso(e.calledAt),
    lastCalledAt: iso(e.lastCalledAt),
    startedAt: iso(e.startedAt),
    completedAt: iso(e.completedAt),
    cancelledAt: iso(e.cancelledAt),
    cancelReason: e.cancelReason,
    callCount: e.callCount,
    lastMessage: last ? { type: last.messageType, status: last.status } : null,
    version: e.version,
  };
}

/**
 * 관리자 대기열 운영 (docs/04-queue-logic.md)
 * 모든 상태 변경은 행사 레코드 → 대기 건 순서로 FOR UPDATE 잠금 후 처리합니다.
 */
export class QueueService {
  constructor(
    private readonly db: Db,
    private readonly keys: PiiKeys,
    private readonly registration: RegistrationService,
    private readonly notifier: QueueNotifier = noopNotifier,
  ) {}

  /** 커밋 후 실시간 알림 */
  private emit(type: RealtimeEvent, entry: AdminEntry): AdminEntry {
    this.notifier.entryChanged(entry.id, type);
    return entry;
  }

  /** 현재 운영 중인 행사 */
  private async activeEvent() {
    const ev = await this.db.event.findFirst({ where: { status: 'ACTIVE', activeMarker: 1 } });
    if (!ev) throw new AppError('NOT_FOUND', '운영 중인 행사가 없습니다.');
    return ev;
  }

  private async lockActiveEvent(tx: Tx): Promise<EventLockRow> {
    const rows = await tx.$queryRaw<EventLockRow[]>`
      SELECT id, public_id, next_queue_position, max_recalls_per_entry, send_cancel_message
      FROM events WHERE status = 'ACTIVE' AND active_marker = 1 FOR UPDATE`;
    const ev = rows[0];
    if (!ev) throw new AppError('NOT_FOUND', '운영 중인 행사가 없습니다.');
    return ev;
  }

  private async lockEntry(tx: Tx, eventId: number, id: number): Promise<EntryLockRow> {
    const rows = await tx.$queryRaw<EntryLockRow[]>`
      SELECT id, status, version, call_count FROM queue_entries
      WHERE id = ${id} AND event_id = ${eventId} FOR UPDATE`;
    const row = rows[0];
    if (!row) throw new AppError('NOT_FOUND', '대기 정보를 찾을 수 없습니다.');
    return row;
  }

  private async waitingOrder(client: Db | Tx, eventId: number): Promise<Map<number, number>> {
    const waiting = await client.queueEntry.findMany({
      where: { eventId, status: 'WAITING' },
      orderBy: { queuePosition: 'asc' },
      select: { id: true },
    });
    return new Map(waiting.map((w, i) => [w.id, i + 1]));
  }

  private async loadEntry(client: Db | Tx, id: number): Promise<AdminEntry> {
    const e = await client.queueEntry.findUniqueOrThrow({
      where: { id },
      include: WITH_LAST_MESSAGE,
    });
    const order =
      e.status === 'WAITING'
        ? ((await this.waitingOrder(client, e.eventId)).get(id) ?? null)
        : null;
    return toAdminEntry(e, order);
  }

  private async record(
    tx: Tx,
    ctx: ActionContext,
    action: Action,
    eventId: number,
    entryId: number,
    from: QueueStatus | null,
    to: QueueStatus | null,
    detail?: Prisma.InputJsonValue,
  ): Promise<void> {
    const historyAction = action === 'CALL' ? 'CALL' : action;
    await tx.queueHistory.create({
      data: {
        eventId,
        queueEntryId: entryId,
        action: historyAction,
        fromStatus: from,
        toStatus: to,
        actorType: 'ADMIN',
        adminUserId: ctx.adminUserId,
        detail,
      },
    });
    await tx.auditLog.create({
      data: {
        adminUserId: ctx.adminUserId,
        action: AUDIT_ACTION[action],
        targetType: 'queue_entry',
        targetId: String(entryId),
        detail,
        ipHash: ctx.ipHash,
      },
    });
  }

  // ───────────────────────────── 조회 ─────────────────────────────

  async dashboard(): Promise<Dashboard> {
    const ev = await this.activeEvent();
    const [groups, avg, currentRow, messageAlerts] = await Promise.all([
      this.db.queueEntry.groupBy({
        by: ['status'],
        where: { eventId: ev.id },
        _count: { _all: true },
      }),
      this.db.$queryRaw<{ avg_wait: number | null; avg_service: number | null }[]>`
        SELECT
          AVG(CASE WHEN started_at IS NOT NULL THEN TIMESTAMPDIFF(SECOND, registered_at, started_at) END) AS avg_wait,
          AVG(CASE WHEN status = 'COMPLETED' THEN TIMESTAMPDIFF(SECOND, started_at, completed_at) END) AS avg_service
        FROM queue_entries WHERE event_id = ${ev.id}`,
      this.db.queueEntry.findFirst({
        where: { eventId: ev.id, status: { in: ['CALLED', 'IN_PROGRESS'] } },
        include: WITH_LAST_MESSAGE,
        orderBy: { lastCalledAt: 'desc' },
      }),
      this.db.messageOutbox.count({
        where: { eventId: ev.id, status: { in: ['SMS_FAILED', 'FAILED', 'UNKNOWN'] } },
      }),
    ]);
    const count = (s: QueueStatus) => groups.find((g) => g.status === s)?._count._all ?? 0;
    const toMinutes = (sec: unknown) =>
      sec === null || sec === undefined ? null : Math.round((Number(sec) / 60) * 10) / 10;
    return {
      event: {
        name: ev.name,
        boothName: ev.boothName,
        publicId: ev.publicId,
        registrationEnabled: ev.registrationEnabled,
        maxRecallsPerEntry: ev.maxRecallsPerEntry,
      },
      stats: {
        total: groups.reduce((n, g) => n + g._count._all, 0),
        waiting: count('WAITING'),
        called: count('CALLED'),
        inProgress: count('IN_PROGRESS'),
        completed: count('COMPLETED'),
        cancelled: count('CANCELLED'),
        avgWaitMinutes: toMinutes(avg[0]?.avg_wait),
        avgServiceMinutes: toMinutes(avg[0]?.avg_service),
      },
      current: currentRow ? toAdminEntry(currentRow, null) : null,
      messageAlerts,
      serverTime: new Date().toISOString(),
    };
  }

  /**
   * 대기열 목록
   * 정렬: 이용 중 → 호출 중 → 대기(실제 순서) → 완료·취소(최근 순)
   * 검색: 대기번호, 전화번호 끝 4자리, 전체 번호(11자리, 해시 일치)
   */
  async list(query: QueueListQuery): Promise<AdminEntry[]> {
    const ev = await this.activeEvent();
    const where: Prisma.QueueEntryWhereInput = { eventId: ev.id };
    if (query.status === 'ACTIVE') where.status = { in: ACTIVE_STATUSES };
    else if (query.status !== 'ALL') where.status = query.status;

    const q = query.q ? normalizePhone(query.q) : '';
    if (query.q && !q) return [];
    if (q) {
      if (q.length === 11) {
        if (!isValidPhone(q)) return [];
        where.phoneHash = hashPhone(q, this.keys);
      } else if (q.length === 4) {
        // 4자리: 전화번호 끝자리 또는 대기번호 (대기번호는 0으로 시작하지 않음)
        where.OR = q.startsWith('0')
          ? [{ phoneLast4: q }]
          : [{ phoneLast4: q }, { ticketNumber: Number(q) }];
      } else if (q.length <= 5) {
        where.ticketNumber = Number(q);
      } else {
        return [];
      }
    }

    const [rows, order] = await Promise.all([
      this.db.queueEntry.findMany({ where, include: WITH_LAST_MESSAGE, take: 2000 }),
      this.waitingOrder(this.db, ev.id),
    ]);
    const rank: Record<QueueStatus, number> = {
      IN_PROGRESS: 0,
      CALLED: 1,
      WAITING: 2,
      COMPLETED: 3,
      CANCELLED: 3,
    };
    rows.sort((a, b) => {
      if (rank[a.status] !== rank[b.status]) return rank[a.status] - rank[b.status];
      if (a.status === 'WAITING') return a.queuePosition - b.queuePosition;
      return b.updatedAt.getTime() - a.updatedAt.getTime();
    });
    return rows.map((r) =>
      toAdminEntry(r, r.status === 'WAITING' ? (order.get(r.id) ?? null) : null),
    );
  }

  // ───────────────────────────── 상태 변경 ─────────────────────────────

  /** 다음 대기자 호출 (동시에 1명만 호출·이용 가능) */
  async callNext(ctx: ActionContext): Promise<AdminEntry> {
    const id = await runInTransaction(this.db, async (tx) => {
      const ev = await this.lockActiveEvent(tx);
      const busy = await tx.queueEntry.count({
        where: { eventId: ev.id, status: { in: ['CALLED', 'IN_PROGRESS'] } },
      });
      if (busy > 0) throw new AppError('ACTIVE_CALL_EXISTS');

      const rows = await tx.$queryRaw<
        { id: number; call_count: number; called_at: Date | null; phone_hash: Uint8Array | null }[]
      >`
        SELECT id, call_count, called_at, phone_hash FROM queue_entries
        WHERE event_id = ${ev.id} AND status = 'WAITING'
        ORDER BY queue_position ASC LIMIT 1 FOR UPDATE`;
      const next = rows[0];
      if (!next) throw new AppError('QUEUE_EMPTY');

      const now = new Date();
      const callCount = next.call_count + 1;
      await tx.queueEntry.update({
        where: { id: next.id },
        data: {
          status: 'CALLED',
          callCount,
          calledAt: next.called_at ?? now,
          lastCalledAt: now,
          version: { increment: 1 },
        },
      });
      await this.createMessage(tx, ev.id, next.id, 'CALLED', callCount, next.phone_hash, null);
      await this.record(tx, ctx, 'CALL', ev.id, next.id, 'WAITING', 'CALLED', { callCount });
      return next.id;
    });
    return this.emit('queue:called', await this.loadEntry(this.db, id));
  }

  async recall(id: number, ctx: ActionContext, expectedVersion?: number): Promise<AdminEntry> {
    await this.mutate(id, 'RECALL', ctx, expectedVersion, async (tx, ev, entry) => {
      if (entry.call_count - 1 >= ev.max_recalls_per_entry) throw new AppError('RECALL_LIMIT');
      const callCount = entry.call_count + 1;
      const row = await tx.queueEntry.update({
        where: { id },
        data: { callCount, lastCalledAt: new Date(), version: { increment: 1 } },
        select: { phoneHash: true },
      });
      await this.createMessage(
        tx,
        ev.id,
        id,
        'RECALLED',
        callCount,
        row.phoneHash,
        ctx.adminUserId,
      );
      return { to: 'CALLED', detail: { callCount } };
    });
    return this.emit('queue:called', await this.loadEntry(this.db, id));
  }

  async start(id: number, ctx: ActionContext, expectedVersion?: number): Promise<AdminEntry> {
    await this.mutate(id, 'START', ctx, expectedVersion, async (tx) => {
      await tx.queueEntry.update({
        where: { id },
        data: { status: 'IN_PROGRESS', startedAt: new Date(), version: { increment: 1 } },
      });
      return { to: 'IN_PROGRESS' };
    });
    return this.emit('queue:started', await this.loadEntry(this.db, id));
  }

  async complete(id: number, ctx: ActionContext, expectedVersion?: number): Promise<AdminEntry> {
    await this.mutate(id, 'COMPLETE', ctx, expectedVersion, async (tx) => {
      await tx.queueEntry.update({
        where: { id },
        data: {
          status: 'COMPLETED',
          completedAt: new Date(),
          activeDedupKey: null,
          publicTokenEncrypted: null,
          version: { increment: 1 },
        },
      });
      return { to: 'COMPLETED' };
    });
    return this.emit('queue:completed', await this.loadEntry(this.db, id));
  }

  /** 미방문자 대기열 맨 뒤로 이동 (대기번호·등록시간 유지) */
  async moveToEnd(id: number, ctx: ActionContext, expectedVersion?: number): Promise<AdminEntry> {
    await this.mutate(id, 'MOVE_TO_END', ctx, expectedVersion, async (tx, ev) => {
      const before = await tx.queueEntry.findUniqueOrThrow({
        where: { id },
        select: { queuePosition: true },
      });
      const position = ev.next_queue_position;
      await tx.event.update({ where: { id: ev.id }, data: { nextQueuePosition: position + 1 } });
      await tx.queueEntry.update({
        where: { id },
        data: { status: 'WAITING', queuePosition: position, version: { increment: 1 } },
      });
      return {
        to: 'WAITING',
        detail: { fromPosition: before.queuePosition, toPosition: position },
      };
    });
    return this.emit('queue:reordered', await this.loadEntry(this.db, id));
  }

  async cancel(
    id: number,
    reason: 'NO_SHOW' | 'ADMIN',
    note: string | undefined,
    ctx: ActionContext,
    expectedVersion?: number,
  ): Promise<AdminEntry> {
    await this.mutate(id, 'CANCEL', ctx, expectedVersion, async (tx, ev) => {
      const row = await tx.queueEntry.update({
        where: { id },
        data: {
          status: 'CANCELLED',
          cancelledAt: new Date(),
          cancelReason: reason,
          cancelNote: note || null,
          activeDedupKey: null,
          publicTokenEncrypted: null,
          version: { increment: 1 },
        },
        select: { phoneHash: true },
      });
      if (ev.send_cancel_message) {
        await this.createMessage(tx, ev.id, id, 'CANCELLED', null, row.phoneHash, ctx.adminUserId);
      }
      return { to: 'CANCELLED', detail: { reason } };
    });
    return this.emit('queue:cancelled', await this.loadEntry(this.db, id));
  }

  async updatePhone(
    id: number,
    phone: string,
    ctx: ActionContext,
    expectedVersion?: number,
  ): Promise<AdminEntry> {
    if (!isValidPhone(phone)) throw new AppError('INVALID_PHONE');
    const p = protectPhone(phone, this.keys);
    try {
      await this.mutate(id, 'PHONE_UPDATE', ctx, expectedVersion, async (tx, ev, entry) => {
        const before = await tx.queueEntry.findUniqueOrThrow({
          where: { id },
          select: { phoneLast4: true },
        });
        const dup = await tx.queueEntry.findFirst({
          where: { eventId: ev.id, activeDedupKey: p.hash, id: { not: id } },
          select: { id: true },
        });
        if (dup) throw new AppError('DUPLICATE_ACTIVE', '이미 다른 대기 건에 등록된 번호입니다.');
        await tx.queueEntry.update({
          where: { id },
          data: {
            phoneEncrypted: p.encrypted,
            phoneHash: p.hash,
            phoneLast4: p.last4,
            activeDedupKey: p.hash,
            version: { increment: 1 },
          },
        });
        return { to: entry.status, detail: { fromLast4: before.phoneLast4, toLast4: p.last4 } };
      });
    } catch (err) {
      if (isUniqueViolation(err, 'uq_active_phone')) {
        throw new AppError('DUPLICATE_ACTIVE', '이미 다른 대기 건에 등록된 번호입니다.');
      }
      throw err;
    }
    return this.emit('queue:updated', await this.loadEntry(this.db, id));
  }

  /** 관리자 수동 등록 (일시중지·정원 초과 중에도 허용) */
  async manualRegister(phone: string, clientRequestId: string, ctx: ActionContext) {
    const ev = await this.activeEvent();
    const result = await this.registration.register(ev.publicId, {
      phone,
      consentAgreed: true,
      consentVersion: ev.consentVersion,
      source: 'ADMIN',
      clientRequestId,
      adminUserId: ctx.adminUserId,
    });
    await this.db.auditLog.create({
      data: {
        adminUserId: ctx.adminUserId,
        action: 'MANUAL_REGISTER',
        targetType: 'event',
        targetId: String(ev.id),
        detail: { ticketNumber: result.ticketNumber },
        ipHash: ctx.ipHash,
      },
    });
    return { ticketNumber: result.ticketNumber };
  }

  /** 신규 등록 일시 중지·재개 */
  async setRegistrationEnabled(
    enabled: boolean,
    ctx: ActionContext,
  ): Promise<{ registrationEnabled: boolean }> {
    const ev = await this.activeEvent();
    await this.db.event.update({ where: { id: ev.id }, data: { registrationEnabled: enabled } });
    await this.db.auditLog.create({
      data: {
        adminUserId: ctx.adminUserId,
        action: enabled ? 'REGISTRATION_RESUMED' : 'REGISTRATION_PAUSED',
        targetType: 'event',
        targetId: String(ev.id),
        ipHash: ctx.ipHash,
      },
    });
    this.notifier.eventChanged(ev.publicId, 'event:status_changed');
    return { registrationEnabled: enabled };
  }

  // ───────────────────────────── 내부 ─────────────────────────────

  private async mutate(
    id: number,
    action: Exclude<Action, 'CALL'>,
    ctx: ActionContext,
    expectedVersion: number | undefined,
    fn: (
      tx: Tx,
      ev: EventLockRow,
      entry: EntryLockRow,
    ) => Promise<{ to: QueueStatus; detail?: Prisma.InputJsonValue }>,
  ): Promise<void> {
    await runInTransaction(this.db, async (tx) => {
      const ev = await this.lockActiveEvent(tx);
      const entry = await this.lockEntry(tx, ev.id, id);
      if (!ALLOWED_FROM[action].includes(entry.status)) throw new AppError('INVALID_TRANSITION');
      if (expectedVersion !== undefined && expectedVersion !== entry.version) {
        throw new AppError('STALE_STATE');
      }
      const { to, detail } = await fn(tx, ev, entry);
      await this.record(tx, ctx, action, ev.id, id, entry.status, to, detail);
    });
  }

  private async createMessage(
    tx: Tx,
    eventId: number,
    entryId: number,
    type: 'CALLED' | 'RECALLED' | 'CANCELLED',
    callCount: number | null,
    phoneHash: Uint8Array | null,
    requestedBy: number | null,
  ): Promise<void> {
    const key = callCount === null ? `${type}:${entryId}` : `${type}:${entryId}:${callCount}`;
    await tx.messageOutbox.create({
      data: {
        eventId,
        queueEntryId: entryId,
        messageType: type,
        idempotencyKey: key,
        trigger: type === 'CALLED' ? 'AUTO' : 'MANUAL',
        requestedBy,
        provider: DEFAULT_MESSAGE_PROVIDER,
        expectCallCount: callCount,
        expectPhoneHash: phoneHash ? new Uint8Array(phoneHash) : null,
      },
    });
  }
}
