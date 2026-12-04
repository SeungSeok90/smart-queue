import { z } from 'zod';
import { NEEDS_LINK } from './sms.js';

/** 행사 설정 (생성·수정 공용, 수정은 일부만 보내도 됨) */
export const eventSettingsSchema = z.object({
  name: z.string().trim().min(1).max(100),
  boothName: z.string().trim().min(1).max(100),
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
  noticeText: z.string().max(500),
  primaryColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  averageServiceMinutes: z.number().int().min(1).max(120),
  maxWaitingCount: z.number().int().min(1).max(10_000),
  ticketStartNumber: z.number().int().min(1).max(99_999),
  allowReregisterAfterComplete: z.boolean(),
  allowReregisterAfterCancel: z.boolean(),
  kioskResetSeconds: z.number().int().min(3).max(60),
  sendCancelMessage: z.boolean(),
  maxMessagesPerEvent: z.number().int().min(0).max(100_000),
  maxRecallsPerEntry: z.number().int().min(0).max(10),
  retentionDays: z.number().int().min(1).max(365),
  consentVersion: z.string().trim().min(1).max(20),
  consentText: z.string().max(5_000),
});
export type EventSettings = z.infer<typeof eventSettingsSchema>;
export const eventCreateSchema = eventSettingsSchema.partial().extend({
  name: z.string().trim().min(1).max(100),
  boothName: z.string().trim().min(1).max(100),
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
});
export const eventUpdateSchema = eventSettingsSchema.partial();

export interface AdminEventSummary {
  id: number;
  publicId: string;
  name: string;
  boothName: string;
  status: 'DRAFT' | 'ACTIVE' | 'CLOSED';
  startsAt: string;
  endsAt: string;
  entryCount: number;
  closedAt: string | null;
  purgedAt: string | null;
}

export interface AdminEventDetail extends AdminEventSummary, EventSettings {
  logoUrl: string | null;
  backgroundUrl: string | null;
  registrationEnabled: boolean;
  /** 첫 등록 이후에는 대기번호 시작값을 바꿀 수 없음 */
  ticketStartLocked: boolean;
  registerUrl: string;
  kioskUrl: string;
}

/** 문자 문구 3종 (재호출은 호출 문구 공용) */
export const messageTextsSchema = z
  .object({
    REGISTERED: z.string().trim().min(1).max(1000),
    CALLED: z.string().trim().min(1).max(1000),
    CANCELLED: z.string().trim().min(1).max(1000),
  })
  .superRefine((v, ctx) => {
    for (const k of ['REGISTERED', 'CALLED'] as const) {
      if (NEEDS_LINK.includes(k) && !v[k].includes('{link}')) {
        ctx.addIssue({
          code: 'custom',
          path: [k],
          message: '대기현황 링크 {link}가 들어가야 합니다.',
        });
      }
    }
  });
export type MessageTexts = z.infer<typeof messageTextsSchema>;

export const MESSAGE_MODES = ['MOCK', 'TEST', 'LIVE'] as const;
export const messageSettingsUpdateSchema = z.object({
  mode: z.enum(MESSAGE_MODES).optional(),
  mockScenario: z.string().max(30).optional(),
  testRecipients: z.array(z.string().max(30)).max(20).optional(),
  /** 실제 발송(LIVE) 전환 시 비밀번호 재확인 */
  password: z.string().max(200).optional(),
});

export interface MessageSettingsView {
  mode: (typeof MESSAGE_MODES)[number];
  provider: string | null;
  availableProviders: string[];
  liveAllowed: boolean;
  mockScenario: string;
  mockScenarios: string[];
  testRecipientsMasked: string[];
  publicBaseUrl: string;
}

/** 위험 작업 확인 (행사명 재입력 + 비밀번호) */
export const dangerConfirmSchema = z.object({
  confirmName: z.string().max(100),
  password: z.string().min(1).max(200),
});

export const exportRequestSchema = z.object({
  eventId: z.number().int().positive(),
  type: z.enum(['queue', 'messages']),
  unmasked: z.boolean().default(false),
  reason: z.string().trim().max(200).optional(),
  password: z.string().max(200).optional(),
});

export interface AdminUserView {
  id: number;
  username: string;
  displayName: string;
  role: 'SUPER_ADMIN' | 'OPERATOR';
  isActive: boolean;
  lastLoginAt: string | null;
  lockedUntil: string | null;
}
