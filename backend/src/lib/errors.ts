import type { ErrorCode } from '@sq/shared';

/** 오류 코드별 기본 HTTP 상태와 사용자 안내 메시지 */
const DEFAULTS: Record<ErrorCode, { status: number; message: string }> = {
  VALIDATION_ERROR: { status: 400, message: '입력값을 확인해 주세요.' },
  INVALID_PHONE: { status: 400, message: '010으로 시작하는 휴대전화 번호 11자리를 입력해 주세요.' },
  CONSENT_REQUIRED: { status: 400, message: '개인정보 수집·이용에 동의해 주세요.' },
  UNAUTHENTICATED: { status: 401, message: '로그인이 필요합니다.' },
  FORBIDDEN: { status: 403, message: '권한이 없습니다.' },
  CSRF_INVALID: { status: 403, message: '요청이 만료되었습니다. 페이지를 새로고침해 주세요.' },
  NOT_FOUND: { status: 404, message: '요청한 정보를 찾을 수 없습니다.' },
  DUPLICATE_ACTIVE: { status: 409, message: '이미 대기 중인 번호입니다.' },
  REREGISTER_NOT_ALLOWED: { status: 409, message: '이미 이용하신 번호는 다시 등록할 수 없습니다.' },
  QUEUE_FULL: { status: 409, message: '대기 인원이 가득 찼습니다.' },
  REGISTRATION_CLOSED: { status: 409, message: '현재 대기 등록을 받지 않습니다.' },
  ACTIVE_CALL_EXISTS: { status: 409, message: '호출 또는 이용 중인 방문자가 있습니다.' },
  QUEUE_EMPTY: { status: 409, message: '대기 중인 방문자가 없습니다.' },
  INVALID_TRANSITION: { status: 409, message: '현재 상태에서는 처리할 수 없는 요청입니다.' },
  STALE_STATE: {
    status: 409,
    message: '다른 곳에서 상태가 변경되었습니다. 화면을 새로고침해 주세요.',
  },
  RECALL_LIMIT: { status: 409, message: '재호출 가능 횟수를 초과했습니다.' },
  ACCOUNT_LOCKED: {
    status: 423,
    message: '로그인 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.',
  },
  RATE_LIMITED: { status: 429, message: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.' },
  INTERNAL_ERROR: {
    status: 500,
    message: '일시적인 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.',
  },
};

export class AppError extends Error {
  readonly status: number;

  constructor(
    readonly code: ErrorCode,
    message?: string,
  ) {
    const d = DEFAULTS[code];
    super(message ?? d.message);
    this.name = 'AppError';
    this.status = d.status;
  }
}

export function defaultMessage(code: ErrorCode): string {
  return DEFAULTS[code].message;
}
