import './config/load-dotenv.js';
import { createServer } from 'node:http';
import { EnvValidationError, getEnv } from './config/env.js';
import { createApp } from './app.js';
import { createPrisma } from './db/prisma.js';
import { createLogger } from './lib/logger.js';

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
  const db = createPrisma(env.DATABASE_URL, env.DATABASE_CONNECTION_LIMIT);
  await db.$queryRaw`SELECT 1`;

  const { app, sessionStore, realtime } = createApp({ env, db, logger });
  const server = createServer(app);
  realtime.attach(server);
  server.listen(env.PORT, () => {
    logger.info({ port: env.PORT, env: env.NODE_ENV }, 'Smart Queue backend started');
  });

  // 만료 세션 정리 (10분마다)
  const pruneTimer = setInterval(() => {
    sessionStore
      .pruneExpired()
      .catch((err: unknown) => logger.warn({ err }, 'session prune failed'));
  }, 10 * 60_000);
  pruneTimer.unref();

  const shutdown = (signal: string) => {
    logger.info({ signal }, 'shutting down');
    clearInterval(pruneTimer);
    void realtime.close();
    server.close(() => {
      db.$disconnect().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err: unknown) => {
  console.error('서버 시작 실패:', err instanceof Error ? err.message : err);
  process.exit(1);
});
