import { pino, type Logger } from 'pino';

/**
 * 로그에 개인정보·토큰·세션 정보가 남지 않도록 합니다.
 * - 헤더(cookie, set-cookie, x-csrf-token, authorization) 제거
 * - 본문 필드(password, phone, token) 제거
 * - URL 경로의 대기 조회 토큰 마스킹
 */

export const REDACT_PATHS = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.headers["x-csrf-token"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.phone',
  '*.token',
  '*.queueToken',
  '*.csrfToken',
];

const TOKEN_PATH_PATTERNS: RegExp[] = [
  /(\/api\/public\/queue\/)[^/?#]+/g,
  /(^|\/)(queue\/|q\/)[^/?#]+/g,
];

/** URL 경로 안의 대기 조회 토큰을 [REDACTED]로 바꿉니다. */
export function maskUrl(url: string): string {
  let out = url.replace(TOKEN_PATH_PATTERNS[0]!, '$1[REDACTED]');
  out = out.replace(
    TOKEN_PATH_PATTERNS[1]!,
    (_m, p1: string, p2: string) => `${p1}${p2}[REDACTED]`,
  );
  return out;
}

export function createLogger(level: string): Logger {
  return pino({
    level,
    redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
    base: undefined,
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}
