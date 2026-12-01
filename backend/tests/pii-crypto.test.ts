import { describe, expect, it } from 'vitest';
import { KeyedRateLimiter } from '../src/lib/phone-rate-limiter.js';
import {
  decrypt,
  encrypt,
  generatePublicId,
  hashPhone,
  issueQueueToken,
  keysFromEnv,
} from '../src/lib/pii-crypto.js';
import { testEnv } from './helpers.js';

const keys = keysFromEnv(testEnv());

describe('개인정보 암호화', () => {
  it('같은 번호도 매번 다른 암호문이 되고, 복호화하면 원문이 나온다', () => {
    const a = encrypt('01012345678', keys.phoneEncKey);
    const b = encrypt('01012345678', keys.phoneEncKey);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
    expect(decrypt(a, keys.phoneEncKey)).toBe('01012345678');
  });

  it('암호문이 변조되면 복호화에 실패한다', () => {
    const a = Buffer.from(encrypt('01012345678', keys.phoneEncKey));
    a[a.length - 1]! ^= 1;
    expect(() => decrypt(a, keys.phoneEncKey)).toThrow();
  });

  it('다른 키로는 복호화할 수 없다', () => {
    const a = encrypt('01012345678', keys.phoneEncKey);
    expect(() => decrypt(a, keys.tokenEncKey)).toThrow();
  });

  it('검색용 해시는 하이픈 유무와 관계없이 같다', () => {
    expect(Buffer.from(hashPhone('010-1234-5678', keys))).toEqual(
      Buffer.from(hashPhone('01012345678', keys)),
    );
  });

  it('조회 토큰은 43자 base64url이고 매번 다르다', () => {
    const t1 = issueQueueToken(keys).token;
    const t2 = issueQueueToken(keys).token;
    expect(t1).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(t1).not.toBe(t2);
  });

  it('행사 공개 ID는 22자 영숫자', () => {
    expect(generatePublicId()).toMatch(/^[0-9A-Za-z]{22}$/);
  });
});

describe('번호별 요청 제한', () => {
  it('한도를 넘으면 거부하고, 시간이 지나면 다시 허용한다', () => {
    let now = 0;
    const l = new KeyedRateLimiter(2, 1000, () => now);
    expect(l.consume('a')).toBe(true);
    expect(l.consume('a')).toBe(true);
    expect(l.consume('a')).toBe(false);
    expect(l.consume('b')).toBe(true);
    now = 1001;
    expect(l.consume('a')).toBe(true);
  });

  it('같은 요청 ID의 재전송은 한 번으로 센다', () => {
    const l = new KeyedRateLimiter(1, 1000);
    expect(l.consume('a', 'r1')).toBe(true);
    expect(l.consume('a', 'r1')).toBe(true);
    expect(l.consume('a', 'r2')).toBe(false);
  });
});
