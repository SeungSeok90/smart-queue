import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { normalizePhone } from '@sq/shared';

/**
 * 개인정보 암호화 (docs/03-database.md 3절)
 * - 전화번호: AES-256-GCM (무작위 12바이트 IV), 저장 형식 = IV(12) | 인증태그(16) | 암호문
 * - 검색·중복 검사: HMAC-SHA256 (암호화 키와 다른 별도 키)
 * - 대기 조회 토큰: 32바이트 무작위값, DB에는 SHA-256만 저장
 */

const IV_LEN = 12;

/** DB(Prisma Bytes)에 그대로 저장할 수 있는 바이트 배열 */
export type Bytes = Uint8Array<ArrayBuffer>;

function toBytes(buf: Buffer): Bytes {
  return new Uint8Array(buf);
}
const TAG_LEN = 16;

export interface PiiKeys {
  phoneEncKey: Buffer;
  phoneHmacKey: Buffer;
  tokenEncKey: Buffer;
}

export function keysFromEnv(env: {
  PHONE_ENC_KEY: string;
  PHONE_HMAC_KEY: string;
  TOKEN_ENC_KEY: string;
}): PiiKeys {
  return {
    phoneEncKey: Buffer.from(env.PHONE_ENC_KEY, 'base64'),
    phoneHmacKey: Buffer.from(env.PHONE_HMAC_KEY, 'base64'),
    tokenEncKey: Buffer.from(env.TOKEN_ENC_KEY, 'base64'),
  };
}

export function encrypt(plain: string, key: Buffer): Bytes {
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return toBytes(Buffer.concat([iv, cipher.getAuthTag(), ct]));
}

/** 변조되었거나 키가 다르면 예외가 발생합니다. */
export function decrypt(data: Uint8Array, key: Buffer): string {
  const buf = Buffer.from(data);
  const iv = buf.subarray(0, IV_LEN);
  const tag = buf.subarray(IV_LEN, IV_LEN + TAG_LEN);
  const ct = buf.subarray(IV_LEN + TAG_LEN);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}

export interface ProtectedPhone {
  encrypted: Bytes;
  hash: Bytes;
  last4: string;
}

/** 정규화된 전화번호를 저장용 값(암호문, 해시, 끝 4자리)으로 변환 */
export function protectPhone(phone: string, keys: PiiKeys): ProtectedPhone {
  const normalized = normalizePhone(phone);
  return {
    encrypted: encrypt(normalized, keys.phoneEncKey),
    hash: hashPhone(normalized, keys),
    last4: normalized.slice(-4),
  };
}

export function hashPhone(phone: string, keys: PiiKeys): Bytes {
  return toBytes(createHmac('sha256', keys.phoneHmacKey).update(normalizePhone(phone)).digest());
}

export interface IssuedToken {
  /** 방문자에게 전달하는 원본 (URL에 사용) */
  token: string;
  hash: Bytes;
  encrypted: Bytes;
}

export function hashToken(token: string): Bytes {
  return toBytes(createHash('sha256').update(token).digest());
}

/** 대기 조회 토큰 발급 (128비트, base64url 22자 — 문자 단문에 링크를 넣기 위해 짧게) */
export function issueQueueToken(keys: PiiKeys): IssuedToken {
  const token = randomBytes(16).toString('base64url');
  return { token, hash: hashToken(token), encrypted: encrypt(token, keys.tokenEncKey) };
}

/** 행사 공개 식별자 (base62 22자, 약 131비트) */
export function generatePublicId(length = 22): string {
  const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  let out = '';
  while (out.length < length) {
    for (const b of randomBytes(length * 2)) {
      // 248 = 62 * 4 → 편향 없는 선택
      if (b < 248) out += alphabet[b % 62];
      if (out.length === length) break;
    }
  }
  return out;
}
