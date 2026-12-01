import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** 감사 로그용 IP 해시 (원본 IP는 저장하지 않음) */
export function hashIp(ip: string | undefined, secret: string): string | null {
  if (!ip) return null;
  return createHmac('sha256', secret).update(`ip:${ip}`).digest('hex');
}

/** URL에 안전한 무작위 문자열 (기본 32바이트 = 256비트) */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** 길이가 달라도 안전하게 비교 */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb) && a.length === b.length;
}
