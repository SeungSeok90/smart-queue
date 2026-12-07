import { z } from 'zod';

/**
 * 환경변수 검증
 * - 필수 값이 없거나 형식이 잘못되면 서버가 시작되지 않습니다.
 * - 오류 메시지에는 변수 이름만 표시하고 값은 표시하지 않습니다.
 */

const base64Key32 = z
  .string()
  .refine((v) => /^[A-Za-z0-9+/]{43}=$/.test(v) && Buffer.from(v, 'base64').length === 32, {
    message: '32바이트 base64 키여야 합니다. (openssl rand -base64 32)',
  });

const booleanString = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    DATABASE_URL: z.string().regex(/^mysql:\/\/.+/, 'mysql:// 형식이어야 합니다.'),
    DATABASE_CONNECTION_LIMIT: z.coerce.number().int().min(1).max(100).default(10),
    SESSION_SECRET: z.string().min(32, '32자 이상이어야 합니다.'),
    PHONE_ENC_KEY: base64Key32,
    PHONE_HMAC_KEY: base64Key32,
    TOKEN_ENC_KEY: base64Key32,
    INTERNAL_NOTIFY_SECRET: z.string().min(32, '32자 이상이어야 합니다.'),
    PUBLIC_BASE_URL: z.url(),
    TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
    COOKIE_SECURE: booleanString.optional(),
    MESSAGE_LIVE_ALLOWED: booleanString.default(false),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    SESSION_IDLE_HOURS: z.coerce.number().min(0.1).max(72).default(8),
    SESSION_ABSOLUTE_HOURS: z.coerce.number().min(1).max(168).default(24),
    LOGIN_MAX_FAILURES: z.coerce.number().int().min(3).max(20).default(5),
    LOGIN_LOCK_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),
    /** 워커 → backend 내부 알림·Mock 웹훅 주소 (기본: 같은 서버) */
    BACKEND_INTERNAL_URL: z.url().optional(),
    /**
     * 공개 API IP당 1분 요청 한도. 행사장 Wi-Fi는 모든 방문자가 같은 IP를 쓰므로 넉넉하게.
     * (토큰 무작위 대입은 별도의 '없는 토큰 조회 한도'로 막음)
     */
    PUBLIC_READ_LIMIT_PER_MIN: z.coerce.number().int().min(1).default(300),
    PUBLIC_QUEUE_READ_LIMIT_PER_MIN: z.coerce.number().int().min(1).default(1200),
    PUBLIC_REGISTER_LIMIT_PER_MIN: z.coerce.number().int().min(1).default(120),
    /** 로고·배경 이미지 저장 폴더 (기본: backend/uploads) */
    UPLOAD_DIR: z.string().min(1).optional(),
    /** 워커가 동시에 보내는 문자 수 (업체 초당 요청 제한에 맞춰 조정) */
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(5),
    WORKER_INTERVAL_MS: z.coerce.number().int().min(200).max(60_000).default(1000),
  })
  .transform((e) => ({
    ...e,
    // 운영 환경에서는 Secure 쿠키를 기본으로 사용
    COOKIE_SECURE: e.COOKIE_SECURE ?? e.NODE_ENV === 'production',
  }))
  .superRefine((e, ctx) => {
    const keys = [e.PHONE_ENC_KEY, e.PHONE_HMAC_KEY, e.TOKEN_ENC_KEY];
    if (new Set(keys).size !== keys.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['PHONE_HMAC_KEY'],
        message: 'PHONE_ENC_KEY, PHONE_HMAC_KEY, TOKEN_ENC_KEY는 서로 다른 값이어야 합니다.',
      });
    }
    if (e.NODE_ENV === 'production' && !e.COOKIE_SECURE) {
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_SECURE'],
        message: '운영 환경에서는 COOKIE_SECURE=false를 사용할 수 없습니다.',
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

export class EnvValidationError extends Error {
  constructor(public readonly issues: string[]) {
    super(`환경변수 설정 오류:\n${issues.map((i) => `  - ${i}`).join('\n')}`);
    this.name = 'EnvValidationError';
  }
}

export function parseEnv(source: NodeJS.ProcessEnv): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new EnvValidationError(issues);
  }
  return result.data;
}

let cached: Env | undefined;

export function getEnv(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}
