import type { MessageStatus } from './types.js';

/** 상태 순위 — 낮은 순위로 되돌아가지 않게 합니다 (웹훅 지연·순서 역전 대비) */
export const STATUS_RANK: Record<MessageStatus, number> = {
  PENDING: 0,
  PROCESSING: 1,
  ACCEPTED: 2,
  UNKNOWN: 2,
  SMS_SUCCESS: 9,
  SMS_FAILED: 9,
  FAILED: 9,
  SKIPPED: 9,
};

export const FINAL_STATUSES: MessageStatus[] = ['SMS_SUCCESS', 'SMS_FAILED', 'FAILED', 'SKIPPED'];

export function isFinal(s: MessageStatus): boolean {
  return FINAL_STATUSES.includes(s);
}
