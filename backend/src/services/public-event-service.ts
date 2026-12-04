import { estimateWaitMinutes, type PublicEvent, type PublicStatus } from '@sq/shared';
import type { Db } from '../db/prisma.js';
import type { Tx } from '../db/transaction.js';
import type { Event } from '../generated/prisma/client.js';
import { assetUrl } from '../lib/assets.js';
import { AppError } from '../lib/errors.js';

type Client = Db | Tx;

/** 행사 등록 가능 여부와 사유 */
export function registrationState(
  event: Pick<Event, 'status' | 'startsAt' | 'endsAt' | 'registrationEnabled' | 'maxWaitingCount'>,
  waitingCount: number,
  now = new Date(),
): PublicStatus['closedReason'] {
  if (event.status !== 'ACTIVE') return 'CLOSED';
  if (now < event.startsAt) return 'NOT_STARTED';
  if (now > event.endsAt) return 'ENDED';
  if (!event.registrationEnabled) return 'PAUSED';
  if (waitingCount >= event.maxWaitingCount) return 'FULL';
  return null;
}

export async function loadQueueSnapshot(db: Client, eventId: number) {
  const [waitingCount, active] = await Promise.all([
    db.queueEntry.count({ where: { eventId, status: 'WAITING' } }),
    db.queueEntry.findMany({
      where: { eventId, status: { in: ['CALLED', 'IN_PROGRESS'] } },
      select: { ticketNumber: true, status: true },
    }),
  ]);
  return {
    waitingCount,
    callingTicket: active.find((a) => a.status === 'CALLED')?.ticketNumber ?? null,
    inProgressTicket: active.find((a) => a.status === 'IN_PROGRESS')?.ticketNumber ?? null,
    hasActiveService: active.length > 0,
  };
}

/** 공개 화면용 행사 정보·통계 (개인정보 없음) */
export class PublicEventService {
  constructor(private readonly db: Db) {}

  /** DRAFT 행사는 공개하지 않습니다. 종료된 행사는 "등록 불가" 안내를 위해 기본 정보만 반환합니다. */
  private async findPublic(publicId: string): Promise<Event> {
    const event = await this.db.event.findUnique({ where: { publicId } });
    if (!event || event.status === 'DRAFT')
      throw new AppError('NOT_FOUND', '행사를 찾을 수 없습니다.');
    return event;
  }

  async getEvent(publicId: string): Promise<PublicEvent> {
    const e = await this.findPublic(publicId);
    return {
      publicId: e.publicId,
      name: e.name,
      boothName: e.boothName,
      primaryColor: e.primaryColor,
      noticeText: e.noticeText,
      logoUrl: assetUrl(e.logoPath),
      backgroundUrl: assetUrl(e.backgroundPath),
      consentVersion: e.consentVersion,
      consentText: e.consentText ?? '',
      kioskResetSeconds: e.kioskResetSeconds,
      status: e.status === 'ACTIVE' ? 'ACTIVE' : 'CLOSED',
    };
  }

  async getStatus(publicId: string): Promise<PublicStatus> {
    const e = await this.findPublic(publicId);
    const snap = await loadQueueSnapshot(this.db, e.id);
    const closedReason = registrationState(e, snap.waitingCount);
    return {
      waitingCount: snap.waitingCount,
      estimatedWaitMinutes: estimateWaitMinutes(
        snap.waitingCount,
        snap.hasActiveService,
        e.averageServiceMinutes,
      ),
      callingTicket: snap.callingTicket,
      inProgressTicket: snap.inProgressTicket,
      registrationOpen: closedReason === null,
      closedReason,
    };
  }
}
