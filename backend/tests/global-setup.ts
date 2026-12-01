import { execFileSync } from 'node:child_process';
import path from 'node:path';

/** 테스트 DB에 최신 마이그레이션을 적용합니다. (테스트 DB 전용, 운영 DB에 사용 금지) */
export default function setup(): void {
  const url =
    process.env['TEST_DATABASE_URL'] ??
    'mysql://sq:sq_dev_password@127.0.0.1:3306/smart_queue_test';
  if (!/\/smart_queue_test(\?|$)/.test(url)) {
    throw new Error('테스트는 smart_queue_test 데이터베이스에서만 실행할 수 있습니다.');
  }
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    cwd: path.resolve(import.meta.dirname, '..'),
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe',
  });
}
