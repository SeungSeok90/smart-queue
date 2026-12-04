import type { AdminEventDetail, AdminEventSummary, EventSettings } from '@sq/shared';
import type { Db } from '../db/prisma.js';
import { isUniqueViolation, runInTransaction } from '../db/transaction.js';
import type { Event, Prisma } from '../generated/prisma/client.js';
import { assetUrl, removeAsset, saveAsset } from '../lib/assets.js';
import { AppError } from '../lib/errors.js';
import { generatePublicId } from '../lib/pii-crypto.js';
import type { QueueNotifier } from '../realtime/notifier.js';
import type { ActionContext } from './queue-service.js';

const DEFAULT_CONSENT = [
  '[개인정보 수집·이용 동의 — 운영자 확정 전 임시 문구]',
  '수집 항목: 휴대전화 번호',
  '수집 목적: 체험부스 대기 순서 안내 및 호출 문자 발송',
  '보유 기간: 행사 종료 후 OO일 이내 파기',
  '동의를 거부할 수 있으며, 거부 시 대기 등록이 제한됩니다.',
].join('\n');

/** 행사 생성·수정·운영 시작·종료·이미지 (최고관리자) */
export class EventAdminService {
  constructor(
    private readonly db: Db,
    private readonly notifier: QueueNotifier,
    private readonly publicBaseUrl: string,
    private readonly uploadDir: string,
  ) {}

  private summary(e: Event, entryCount: number): AdminEventSummary {
    return {
      id: e.id,
      publicId: e.publicId,
      name: e.name,
      boothName: e.boothName,
      status: e.status,
      startsAt: e.startsAt.toISOString(),
      endsAt: e.endsAt.toISOString(),
      entryCount,
      closedAt: e.closedAt?.toISOString() ?? null,
      purgedAt: e.purgedAt?.toISOString() ?? null,
    };
  }

  private async find(id: number): Promise<Event> {
    const e = await this.db.event.findUnique({ where: { id } });
    if (!e) throw new AppError('NOT_FOUND', '행사를 찾을 수 없습니다.');
    return e;
  }

  async list(): Promise<AdminEventSummary[]> {
    const [events, counts] = await Promise.all([
      this.db.event.findMany({ orderBy: [{ status: 'asc' }, { startsAt: 'desc' }] }),
      this.db.queueEntry.groupBy({ by: ['eventId'], _count: { _all: true } }),
    ]);
    const map = new Map(counts.map((c) => [c.eventId, c._count._all]));
    const order = { ACTIVE: 0, DRAFT: 1, CLOSED: 2 } as const;
    return events
      .sort((a, b) => order[a.status] - order[b.status])
      .map((e) => this.summary(e, map.get(e.id) ?? 0));
  }

  async detail(id: number): Promise<AdminEventDetail> {
    const e = await this.find(id);
    const entryCount = await this.db.queueEntry.count({ where: { eventId: id } });
    const base = this.publicBaseUrl.replace(/\/$/, '');
    return {
      ...this.summary(e, entryCount),
      noticeText: e.noticeText,
      primaryColor: e.primaryColor,
      averageServiceMinutes: e.averageServiceMinutes,
      maxWaitingCount: e.maxWaitingCount,
      ticketStartNumber: e.ticketStartNumber,
      allowReregisterAfterComplete: e.allowReregisterAfterComplete,
      allowReregisterAfterCancel: e.allowReregisterAfterCancel,
      kioskResetSeconds: e.kioskResetSeconds,
      sendCancelMessage: e.sendCancelMessage,
      maxMessagesPerEvent: e.maxMessagesPerEvent,
      maxRecallsPerEntry: e.maxRecallsPerEntry,
      retentionDays: e.retentionDays,
      consentVersion: e.consentVersion,
      consentText: e.consentText ?? '',
      logoUrl: assetUrl(e.logoPath),
      backgroundUrl: assetUrl(e.backgroundPath),
      registrationEnabled: e.registrationEnabled,
      ticketStartLocked: entryCount > 0,
      registerUrl: `${base}/register?e=${e.publicId}`,
      kioskUrl: `${base}/kiosk?e=${e.publicId}`,
    };
  }

  private toData(input: Partial<EventSettings>): Prisma.EventUpdateInput {
    const { startsAt, endsAt, ...rest } = input;
    const data: Prisma.EventUpdateInput = { ...rest };
    if (startsAt) data.startsAt = new Date(startsAt);
    if (endsAt) data.endsAt = new Date(endsAt);
    if (rest.primaryColor) data.primaryColor = rest.primaryColor.toUpperCase();
    return data;
  }

  async create(
    input: Partial<EventSettings> & {
      name: string;
      boothName: string;
      startsAt: string;
      endsAt: string;
    },
    ctx: ActionContext,
  ) {
    if (new Date(input.endsAt) <= new Date(input.startsAt)) {
      throw new AppError('VALIDATION_ERROR', '종료 시각은 시작 시각 이후여야 합니다.');
    }
    const start = input.ticketStartNumber ?? 1;
    const e = await this.db.event.create({
      data: {
        ...(this.toData(input) as Prisma.EventCreateInput),
        name: input.name,
        boothName: input.boothName,
        startsAt: new Date(input.startsAt),
        endsAt: new Date(input.endsAt),
        publicId: generatePublicId(),
        status: 'DRAFT',
        ticketStartNumber: start,
        nextTicketNumber: start,
        consentVersion: input.consentVersion ?? 'draft-v1',
        consentText: input.consentText ?? DEFAULT_CONSENT,
      },
    });
    await this.audit(ctx, 'EVENT_CREATED', e.id);
    return this.detail(e.id);
  }

  async update(
    id: number,
    patch: Partial<EventSettings>,
    ctx: ActionContext,
  ): Promise<AdminEventDetail> {
    const e = await this.find(id);
    if (e.status === 'CLOSED')
      throw new AppError('INVALID_TRANSITION', '종료된 행사는 수정할 수 없습니다.');
    const starts = patch.startsAt ? new Date(patch.startsAt) : e.startsAt;
    const ends = patch.endsAt ? new Date(patch.endsAt) : e.endsAt;
    if (ends <= starts)
      throw new AppError('VALIDATION_ERROR', '종료 시각은 시작 시각 이후여야 합니다.');
    await runInTransaction(this.db, async (tx) => {
      await tx.$queryRaw`SELECT id FROM events WHERE id = ${id} FOR UPDATE`;
      const data = this.toData(patch);
      if (
        patch.ticketStartNumber !== undefined &&
        patch.ticketStartNumber !== e.ticketStartNumber
      ) {
        const count = await tx.queueEntry.count({ where: { eventId: id } });
        if (count > 0)
          throw new AppError(
            'INVALID_TRANSITION',
            '첫 등록 이후에는 대기번호 시작값을 바꿀 수 없습니다.',
          );
        data.nextTicketNumber = patch.ticketStartNumber;
      }
      await tx.event.update({ where: { id }, data });
    });
    await this.audit(ctx, 'SETTINGS_UPDATE', id, { fields: Object.keys(patch) });
    if (e.status === 'ACTIVE') this.notifier.eventChanged(e.publicId, 'event:status_changed');
    return this.detail(id);
  }

  async activate(id: number, ctx: ActionContext): Promise<AdminEventDetail> {
    const e = await this.find(id);
    if (e.status !== 'DRAFT')
      throw new AppError('INVALID_TRANSITION', '준비 중인 행사만 운영을 시작할 수 있습니다.');
    try {
      await this.db.event.update({ where: { id }, data: { status: 'ACTIVE', activeMarker: 1 } });
    } catch (err) {
      if (isUniqueViolation(err, 'active_marker')) {
        throw new AppError(
          'INVALID_TRANSITION',
          '이미 운영 중인 행사가 있습니다. 먼저 운영을 종료해 주세요.',
        );
      }
      throw err;
    }
    await this.audit(ctx, 'EVENT_ACTIVATED', id);
    return this.detail(id);
  }

  /** 운영 종료: 남은 대기자는 "행사 종료"로 일괄 취소, 문자는 보내지 않음 (2026-12-04 결정) */
  async close(id: number, ctx: ActionContext): Promise<AdminEventDetail> {
    const e = await this.find(id);
    if (e.status !== 'ACTIVE')
      throw new AppError('INVALID_TRANSITION', '운영 중인 행사만 종료할 수 있습니다.');
    const cancelled = await runInTransaction(this.db, async (tx) => {
      await tx.$queryRaw`SELECT id FROM events WHERE id = ${id} FOR UPDATE`;
      const active = await tx.queueEntry.findMany({
        where: { eventId: id, status: { in: ['WAITING', 'CALLED', 'IN_PROGRESS'] } },
        select: { id: true, status: true },
      });
      const now = new Date();
      if (active.length) {
        await tx.queueEntry.updateMany({
          where: { id: { in: active.map((a) => a.id) } },
          data: {
            status: 'CANCELLED',
            cancelledAt: now,
            cancelReason: 'EVENT_CLOSED',
            activeDedupKey: null,
            publicTokenEncrypted: null,
            version: { increment: 1 },
          },
        });
        await tx.queueHistory.createMany({
          data: active.map((a) => ({
            eventId: id,
            queueEntryId: a.id,
            action: 'CANCEL' as const,
            fromStatus: a.status,
            toStatus: 'CANCELLED' as const,
            actorType: 'ADMIN' as const,
            adminUserId: ctx.adminUserId,
            detail: { reason: 'EVENT_CLOSED' },
          })),
        });
      }
      await tx.event.update({
        where: { id },
        data: { status: 'CLOSED', activeMarker: null, closedAt: now, registrationEnabled: false },
      });
      return active.length;
    });
    await this.audit(ctx, 'EVENT_CLOSED', id, { cancelled });
    this.notifier.eventChanged(e.publicId, 'event:status_changed');
    return this.detail(id);
  }

  async uploadAsset(id: number, kind: 'logo' | 'background', buf: Buffer, ctx: ActionContext) {
    const e = await this.find(id);
    const name = await saveAsset(this.uploadDir, e.publicId, kind, buf);
    const old = kind === 'logo' ? e.logoPath : e.backgroundPath;
    await this.db.event.update({
      where: { id },
      data: kind === 'logo' ? { logoPath: name } : { backgroundPath: name },
    });
    await removeAsset(this.uploadDir, old);
    await this.audit(ctx, 'ASSET_UPLOADED', id, { kind });
    if (e.status === 'ACTIVE') this.notifier.eventChanged(e.publicId, 'event:status_changed');
    return this.detail(id);
  }

  async removeAssetOf(id: number, kind: 'logo' | 'background', ctx: ActionContext) {
    const e = await this.find(id);
    const old = kind === 'logo' ? e.logoPath : e.backgroundPath;
    await this.db.event.update({
      where: { id },
      data: kind === 'logo' ? { logoPath: null } : { backgroundPath: null },
    });
    await removeAsset(this.uploadDir, old);
    await this.audit(ctx, 'ASSET_REMOVED', id, { kind });
    return this.detail(id);
  }

  private async audit(
    ctx: ActionContext,
    action: string,
    eventId: number,
    detail?: Prisma.InputJsonValue,
  ) {
    await this.db.auditLog.create({
      data: {
        adminUserId: ctx.adminUserId,
        action,
        targetType: 'event',
        targetId: String(eventId),
        detail,
        ipHash: ctx.ipHash,
      },
    });
  }
}
