import { defineConfig } from 'vitest/config';

// 테스트 전용 값입니다. 실제 운영 키로 사용하지 마십시오.
const TEST_ENV = {
  NODE_ENV: 'test',
  DATABASE_URL:
    process.env['TEST_DATABASE_URL'] ??
    'mysql://sq:sq_dev_password@127.0.0.1:3306/smart_queue_test',
  SESSION_SECRET: 'test-session-secret-0123456789abcdef0123456789',
  PHONE_ENC_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  PHONE_HMAC_KEY: 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=',
  TOKEN_ENC_KEY: 'AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI=',
  INTERNAL_NOTIFY_SECRET: 'test-internal-secret-0123456789abcdef012345',
  PUBLIC_BASE_URL: 'http://localhost:5173',
  COOKIE_SECURE: 'false',
  LOG_LEVEL: 'silent',
};

export default defineConfig({
  test: {
    env: TEST_ENV,
    globalSetup: ['./tests/global-setup.ts'],
    include: ['tests/**/*.test.ts'],
    // 하나의 테스트 DB를 공유하므로 파일 단위 병렬 실행을 끕니다.
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
