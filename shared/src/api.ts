/** 공통 API 응답 형식 (docs/05-api.md) */

export const ERROR_CODES = [
  'VALIDATION_ERROR',
  'INVALID_PHONE',
  'CONSENT_REQUIRED',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'CSRF_INVALID',
  'NOT_FOUND',
  'DUPLICATE_ACTIVE',
  'REREGISTER_NOT_ALLOWED',
  'QUEUE_FULL',
  'REGISTRATION_CLOSED',
  'ACTIVE_CALL_EXISTS',
  'QUEUE_EMPTY',
  'INVALID_TRANSITION',
  'STALE_STATE',
  'RECALL_LIMIT',
  'ACCOUNT_LOCKED',
  'RATE_LIMITED',
  'INTERNAL_ERROR',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ApiSuccess<T> {
  success: true;
  data: T;
}

export interface ApiFailure {
  success: false;
  error: { code: ErrorCode; message: string };
}

export type ApiResponse<T> = ApiSuccess<T> | ApiFailure;

/** CSRF 토큰을 담는 요청 헤더 이름 */
export const CSRF_HEADER = 'x-csrf-token';
