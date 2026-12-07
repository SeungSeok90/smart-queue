import '../config/load-dotenv.js';
import { EnvValidationError, getEnv } from '../config/env.js';
import { createPrisma } from '../db/prisma.js';
import { createLogger } from '../lib/logger.js';
import { keysFromEnv } from '../lib/pii-crypto.js';
import type { MessageNotifier } from '../messaging/outbox-store.js';
import { createProviders } from '../messaging/providers/index.js';
import { MessageSettings } from '../messaging/settings.js';
import { MessageWorker } from './message-worker.js';
import { PrivacyService } from '../services/privacy-service.js';

/** 워커 → backend 내부 알림 (관리자 화면 실시간 갱신). 실패해도 발송 처리에는 영향 없음 */
function httpNotifier(baseUrl: string, secret: string): MessageNotifier {
  return {
    messageChanged(outboxId) {
      void fetch(`${baseUrl}/internal/notify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-internal-secret': secret },
        body: JSON.stringify({ outboxId }),
        signal: AbortSignal.timeout(3_000),
      }).catch(() => undefined);
    },
  };
}

async function main(): Promise<void> {
  let env;
  try {
    env = getEnv();
  } catch (err) {
    if (err instanceof EnvValidationError) {
      console.error(err.message);
      process.exit(1);
    }
    throw err;
  }
  const logger = createLogger(env.LOG_LEVEL);
  const db = createPrisma(env.DATABASE_URL, 3);
  await db.$queryRaw`SELECT 1`;

  const backendUrl = env.BACKEND_INTERNAL_URL ?? `http://127.0.0.1:${env.PORT}`;
  const settings = new MessageSettings(db);
  const worker = new MessageWorker({
    db,
    keys: keysFromEnv(env),
    publicBaseUrl: env.PUBLIC_BASE_URL,
    providers: createProviders({
      settings,
      internalSecret: env.INTERNAL_NOTIFY_SECRET,
      webhookBaseUrl: backendUrl,
    }),
    settings,
    liveAllowed: env.MESSAGE_LIVE_ALLOWED,
    concurrency: env.WORKER_CONCURRENCY,
    notifier: httpNotifier(backendUrl, env.INTERNAL_NOTIFY_SECRET),
    logger,
  });
  logger.info({ workerId: worker.id, mode: (await settings.get()).mode }, 'message worker started');

  let stopping = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const loop = async () => {
    let more = false;
    try {
      const r = await worker.tick();
      more = r.more;
      if (r.processed || r.recovered) logger.info(r, 'message worker tick');
    } catch (err) {
      logger.error({ err }, 'message worker tick failed');
    }
    if (!stopping) timer = setTimeout(() => void loop(), more ? 0 : env.WORKER_INTERVAL_MS);
  };
  void loop();

  // 보유기간이 지난 종료 행사의 개인정보 자동 파기 (시작 시 1회 + 1시간마다)
  const privacy = new PrivacyService(db);
  const purge = () =>
    privacy
      .purgeExpired()
      .then((ids) => ids.length && logger.info({ events: ids }, 'expired personal data purged'))
      .catch((err: unknown) => logger.error({ err }, 'personal data purge failed'));
  void purge();
  const purgeTimer = setInterval(() => void purge(), 60 * 60_000);

  const shutdown = (signal: string) => {
    stopping = true;
    if (timer) clearTimeout(timer);
    clearInterval(purgeTimer);
    logger.info({ signal }, 'message worker stopping');
    // 처리 중이던 작업은 lease 만료 후 다음 워커가 복구
    setTimeout(() => void db.$disconnect().finally(() => process.exit(0)), 500);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err: unknown) => {
  console.error('워커 시작 실패:', err instanceof Error ? err.message : err);
  process.exit(1);
});
