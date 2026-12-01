import { createApp } from '../src/app.js';
import { parseEnv } from '../src/config/env.js';
import { createPrisma, type Db } from '../src/db/prisma.js';
import { createLogger } from '../src/lib/logger.js';
import { hashPassword } from '../src/lib/password.js';

const TABLES = [
  'message_logs',
  'message_outbox',
  'message_templates',
  'consent_logs',
  'queue_histories',
  'queue_entries',
  'events',
  'admin_sessions',
  'audit_logs',
  'admin_users',
  'system_settings',
];

export function testEnv() {
  return parseEnv(process.env);
}

export function createTestDb(): Db {
  const env = testEnv();
  if (!env.DATABASE_URL.includes('smart_queue_test')) throw new Error('테스트 DB가 아닙니다.');
  return createPrisma(env.DATABASE_URL, 5);
}

/** 테스트 DB의 모든 데이터를 삭제합니다. (자식 테이블부터 순서대로) */
export async function resetDb(db: Db): Promise<void> {
  for (const t of TABLES) await db.$executeRawUnsafe(`DELETE FROM \`${t}\``);
}

export function buildApp(
  db: Db,
  overrides: Partial<Record<string, string>> = {},
  loginRateLimit = 1000,
) {
  const env = parseEnv({ ...process.env, ...overrides });
  return createApp({ env, db, logger: createLogger('silent'), loginRateLimit });
}

export const TEST_PASSWORD = 'Passw0rd-for-test';

export async function createAdmin(
  db: Db,
  username: string,
  role: 'SUPER_ADMIN' | 'OPERATOR' = 'OPERATOR',
  password = TEST_PASSWORD,
) {
  return db.adminUser.create({
    data: { username, displayName: username, role, passwordHash: await hashPassword(password) },
  });
}

let eventSeq = 0;

/** 테스트용 운영 중 행사 생성 */
export async function createActiveEvent(
  db: Db,
  overrides: Partial<Parameters<Db['event']['create']>[0]['data']> = {},
) {
  eventSeq += 1;
  const publicId = `TestEvent${String(eventSeq).padStart(4, '0')}${'x'.repeat(9)}`.slice(0, 22);
  const status = overrides.status ?? 'ACTIVE';
  return db.event.create({
    data: {
      publicId,
      name: '테스트 행사',
      boothName: '테스트 부스',
      startsAt: new Date(Date.now() - 3_600_000),
      endsAt: new Date(Date.now() + 3_600_000),
      consentVersion: 'v1',
      consentText: '테스트 동의서',
      averageServiceMinutes: 5,
      ...overrides,
      status,
      activeMarker: status === 'ACTIVE' ? 1 : null,
    },
  });
}
