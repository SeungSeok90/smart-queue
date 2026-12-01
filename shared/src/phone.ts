/**
 * 휴대전화 번호 규칙 (프론트엔드·백엔드 공용)
 * - 국내 010으로 시작하는 11자리만 지원합니다.
 * - 저장·검증 전 숫자 이외 문자(하이픈, 공백 등)를 제거합니다.
 */

export const PHONE_PATTERN = /^010\d{8}$/;
export const PHONE_MAX_DIGITS = 11;

/** 숫자 이외 문자를 제거합니다. */
export function normalizePhone(input: string): string {
  return input.replace(/\D/g, '');
}

/** 정규화 후 010 + 8자리인지 검사합니다. */
export function isValidPhone(input: string): boolean {
  return PHONE_PATTERN.test(normalizePhone(input));
}

/** 입력 중인 번호에 하이픈을 자동으로 넣습니다. (010-1234-5678) */
export function formatPhoneInput(input: string): string {
  const d = normalizePhone(input).slice(0, PHONE_MAX_DIGITS);
  if (d.length <= 3) return d;
  if (d.length <= 7) return `${d.slice(0, 3)}-${d.slice(3)}`;
  return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
}

/** 관리자 화면용 마스킹 (010-****-1234) */
export function maskPhoneLast4(last4: string | null | undefined): string {
  if (!last4 || !/^\d{4}$/.test(last4)) return '010-****-****';
  return `010-****-${last4}`;
}
