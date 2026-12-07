import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { EnvValidationError, parseEnv } from '../src/config/env.js';
import { AppError } from '../src/lib/errors.js';
import { maskUrl } from '../src/lib/logger.js';
import { requireRole } from '../src/middleware/auth.js';

describe('환경변수 검증', () => {
  const valid = { ...process.env };

  it('정상 값이면 통과한다', () => {
    expect(() => parseEnv(valid)).not.toThrow();
  });

  it('필수 값이 없으면 변수 이름만 알려주고 실패한다', () => {
    const { SESSION_SECRET: _omit, ...rest } = valid;
    try {
      parseEnv(rest);
      throw new Error('should fail');
    } catch (e) {
      expect(e).toBeInstanceOf(EnvValidationError);
      expect((e as Error).message).toContain('SESSION_SECRET');
    }
  });

  it('암호화 키가 32바이트 base64가 아니면 실패한다', () => {
    expect(() => parseEnv({ ...valid, PHONE_ENC_KEY: 'short' })).toThrow(/PHONE_ENC_KEY/);
  });

  it('암호화 키를 서로 같은 값으로 쓰면 실패하고, 키 값은 메시지에 노출하지 않는다', () => {
    try {
      parseEnv({ ...valid, PHONE_HMAC_KEY: valid['PHONE_ENC_KEY'] });
      throw new Error('should fail');
    } catch (e) {
      expect((e as Error).message).toContain('서로 다른 값');
      expect((e as Error).message).not.toContain(valid['PHONE_ENC_KEY']!);
    }
  });

  it('운영 환경에서 Secure 쿠키를 끌 수 없다', () => {
    expect(() => parseEnv({ ...valid, NODE_ENV: 'production', COOKIE_SECURE: 'false' })).toThrow(
      /COOKIE_SECURE/,
    );
    expect(
      parseEnv({ ...valid, NODE_ENV: 'production', COOKIE_SECURE: undefined }).COOKIE_SECURE,
    ).toBe(true);
  });
});

describe('로그 URL 마스킹', () => {
  it('대기 조회 토큰을 가린다', () => {
    expect(maskUrl('/api/public/queue/abcDEF123_-xyz')).toBe('/api/public/queue/[REDACTED]');
    expect(maskUrl('/api/public/queue/abc/cancel')).toBe('/api/public/queue/[REDACTED]/cancel');
    expect(maskUrl('/queue/abc?x=1')).toBe('/queue/[REDACTED]?[REDACTED]');
    expect(maskUrl('/api/admin/queue?q=01012345678')).toBe('/api/admin/queue?[REDACTED]');
    expect(maskUrl('/q/Ab3dE9kQ2xLmP7rT5vW1yZ')).toBe('/q/[REDACTED]');
    expect(maskUrl('/quiz/abc')).toBe('/quiz/abc');
    expect(maskUrl('/api/auth/me')).toBe('/api/auth/me');
  });
});

describe('권한 검사 (requireRole)', () => {
  function run(role?: 'SUPER_ADMIN' | 'OPERATOR') {
    const req = {
      admin: role ? { id: 1, username: 'u', displayName: 'u', role } : undefined,
    } as Request;
    const next = vi.fn() as unknown as NextFunction & ReturnType<typeof vi.fn>;
    requireRole('SUPER_ADMIN')(req, {} as Response, next);
    return (next as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as unknown;
  }

  it('SUPER_ADMIN 전용 기능에 OPERATOR가 접근하면 403', () => {
    const err = run('OPERATOR');
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe('FORBIDDEN');
  });

  it('SUPER_ADMIN은 통과', () => {
    expect(run('SUPER_ADMIN')).toBeUndefined();
  });

  it('로그인하지 않으면 401', () => {
    expect((run() as AppError).code).toBe('UNAUTHENTICATED');
  });
});
