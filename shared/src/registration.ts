import { z } from 'zod';

export const PUBLIC_REGISTRATION_SOURCES = ['KIOSK', 'MOBILE'] as const;
export type PublicRegistrationSource = (typeof PUBLIC_REGISTRATION_SOURCES)[number];

/** 공개 등록 요청 (태블릿·모바일 공용) */
export const registerRequestSchema = z.object({
  phone: z.string().max(30),
  consentAgreed: z.boolean(),
  consentVersion: z.string().max(20),
  source: z.enum(PUBLIC_REGISTRATION_SOURCES),
  clientRequestId: z.uuid(),
});
export type RegisterRequest = z.infer<typeof registerRequestSchema>;

export interface RegisterResult {
  ticketNumber: number;
  /** MOBILE 등록에만 포함 (공용 태블릿에는 노출하지 않음) */
  queueToken?: string;
}

/** 행사 공개 정보 */
export interface PublicEvent {
  publicId: string;
  name: string;
  boothName: string;
  primaryColor: string;
  noticeText: string;
  logoUrl: string | null;
  backgroundUrl: string | null;
  consentVersion: string;
  consentText: string;
  kioskResetSeconds: number;
  status: 'ACTIVE' | 'CLOSED';
}

/** 공개 대기 통계 (개인정보 없음) */
export interface PublicStatus {
  waitingCount: number;
  /** 지금 새로 등록하는 사람 기준 예상 대기시간(분, 추정치) */
  estimatedWaitMinutes: number;
  callingTicket: number | null;
  inProgressTicket: number | null;
  registrationOpen: boolean;
  /** 등록을 받지 않는 이유 */
  closedReason: 'NOT_STARTED' | 'ENDED' | 'PAUSED' | 'FULL' | 'CLOSED' | null;
}

/** 예상 대기시간 계산 (docs/04-queue-logic.md 4절) */
export function estimateWaitMinutes(
  aheadCount: number,
  hasActiveService: boolean,
  averageServiceMinutes: number,
): number {
  return Math.ceil((aheadCount + (hasActiveService ? 1 : 0)) * averageServiceMinutes);
}

/** 방문자 개인 대기현황 (개인정보 없음) */
export interface MyQueue {
  event: {
    name: string;
    boothName: string;
    primaryColor: string;
    noticeText: string;
    logoUrl: string | null;
  };
  entry: {
    ticketNumber: number;
    status: 'WAITING' | 'CALLED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';
    registeredAt: string;
    /** WAITING일 때만: 나보다 앞에 있는 실제 대기 인원 */
    aheadCount: number | null;
    /** WAITING일 때만: 예상 대기시간(분, 추정치) */
    estimatedWaitMinutes: number | null;
    /** 방문자가 직접 취소할 수 있는지 (WAITING만) */
    cancellable: boolean;
    cancelReason: 'VISITOR' | 'NO_SHOW' | 'ADMIN' | 'EVENT_CLOSED' | null;
  };
  now: { callingTicket: number | null; inProgressTicket: number | null };
  serverTime: string;
}

/** 실시간 이벤트 이름 (docs/05-api.md 7절) */
export const REALTIME_EVENTS = [
  'queue:registered',
  'queue:updated',
  'queue:called',
  'queue:started',
  'queue:completed',
  'queue:cancelled',
  'queue:reordered',
  'message:updated',
  'event:status_changed',
] as const;
export type RealtimeEvent = (typeof REALTIME_EVENTS)[number];

/** 공개 화면용 실시간 알림 내용 */
export interface PublicRealtimePayload {
  type: RealtimeEvent;
  /** 호출·이용 시작 시에만 해당 대기번호 */
  ticketNumber?: number;
  status: PublicStatus | null;
}

/** 대기 조회 토큰: 128비트 무작위값, base64url 22자 (문자 단문에 맞추기 위해 짧게) */
export const QUEUE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{22}$/;

/**
 * 방문자 개인 실시간 알림 ('queue:me')
 * 대기열이 바뀌면 서버가 한 번 계산해 각 방문자에게 본인 정보만 보냄 → 화면이 다시 조회할 필요 없음
 */
export const PERSONAL_EVENT = 'queue:me';
export interface MyQueueLive {
  status: MyQueue['entry']['status'];
  aheadCount: number | null;
  estimatedWaitMinutes: number | null;
  cancellable: boolean;
  now: MyQueue['now'];
}
