import { z } from 'zod';

export const QUEUE_STATUSES = [
  'WAITING',
  'CALLED',
  'IN_PROGRESS',
  'COMPLETED',
  'CANCELLED',
] as const;
export type QueueStatus = (typeof QUEUE_STATUSES)[number];

export const QUEUE_STATUS_LABEL: Record<QueueStatus, string> = {
  WAITING: '대기 중',
  CALLED: '호출 중',
  IN_PROGRESS: '이용 중',
  COMPLETED: '이용 완료',
  CANCELLED: '취소',
};

export const REGISTRATION_SOURCE_LABEL = {
  KIOSK: '태블릿',
  MOBILE: '모바일',
  ADMIN: '수동',
} as const;

export const MESSAGE_STATUS_LABEL: Record<string, string> = {
  PENDING: '발송 대기',
  PROCESSING: '발송 중',
  ACCEPTED: '접수됨',
  ALIMTALK_SUCCESS: '알림톡 성공',
  ALIMTALK_FAILED: '알림톡 실패',
  SMS_PENDING: '문자 대체 중',
  SMS_SUCCESS: '문자 성공',
  SMS_FAILED: '발송 실패',
  UNKNOWN: '확인 필요',
  FAILED: '발송 실패',
  SKIPPED: '발송 안 함',
};

export const MESSAGE_TYPE_LABEL = {
  REGISTERED: '등록 안내',
  CALLED: '호출',
  RECALLED: '재호출',
  CANCELLED: '취소 안내',
} as const;

/** 관리자 화면의 대기 건 (전화번호는 마스킹) */
export interface AdminEntry {
  id: number;
  ticketNumber: number;
  /** WAITING일 때 실제 대기 순서(1부터), 그 외 null */
  order: number | null;
  phoneMasked: string;
  source: keyof typeof REGISTRATION_SOURCE_LABEL;
  status: QueueStatus;
  registeredAt: string;
  calledAt: string | null;
  lastCalledAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  cancelReason: 'VISITOR' | 'NO_SHOW' | 'ADMIN' | 'EVENT_CLOSED' | null;
  callCount: number;
  lastMessage: { type: keyof typeof MESSAGE_TYPE_LABEL; status: string } | null;
  version: number;
}

export interface DashboardStats {
  total: number;
  waiting: number;
  called: number;
  inProgress: number;
  completed: number;
  cancelled: number;
  /** 등록 → 이용 시작 평균(분), 데이터 없으면 null */
  avgWaitMinutes: number | null;
  /** 이용 시작 → 완료 평균(분) */
  avgServiceMinutes: number | null;
}

export interface Dashboard {
  event: {
    name: string;
    boothName: string;
    publicId: string;
    registrationEnabled: boolean;
    maxRecallsPerEntry: number;
  };
  stats: DashboardStats;
  /** 현재 호출 중 또는 이용 중인 방문자 (최대 1명) */
  current: AdminEntry | null;
  serverTime: string;
}

export const queueListQuerySchema = z.object({
  status: z.enum(['ACTIVE', 'ALL', ...QUEUE_STATUSES]).default('ACTIVE'),
  q: z.string().trim().max(20).optional(),
});
export type QueueListQuery = z.infer<typeof queueListQuerySchema>;

export const stateChangeSchema = z.object({
  expectedVersion: z.number().int().min(0).optional(),
});

export const cancelSchema = z.object({
  reason: z.enum(['NO_SHOW', 'ADMIN']),
  note: z.string().trim().max(200).optional(),
  expectedVersion: z.number().int().min(0).optional(),
});

export const phoneUpdateSchema = z.object({
  phone: z.string().max(30),
  expectedVersion: z.number().int().min(0).optional(),
});

export const manualRegisterSchema = z.object({
  phone: z.string().max(30),
  /** 담당자가 방문자의 개인정보 수집·이용 동의를 구두로 확인 */
  consentConfirmed: z.literal(true),
  clientRequestId: z.uuid(),
});

export const registrationToggleSchema = z.object({ enabled: z.boolean() });
