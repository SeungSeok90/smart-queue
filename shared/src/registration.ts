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
