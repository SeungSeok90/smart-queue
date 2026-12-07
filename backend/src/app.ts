import './session/types.js';
import express, { type Express } from 'express';
import session from 'express-session';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import type { Logger } from 'pino';
import type { Env } from './config/env.js';
import type { Db } from './db/prisma.js';
import { AdminQueueController } from './controllers/admin-queue-controller.js';
import { AuthController } from './controllers/auth-controller.js';
import { VisitorQueueController } from './controllers/visitor-queue-controller.js';
import {
  adminMessageRoutes,
  internalRoutes,
  webhookRoutes,
} from './controllers/message-controller.js';
import { OutboxStore } from './messaging/outbox-store.js';
import { createProviders } from './messaging/providers/index.js';
import { MessageSettings } from './messaging/settings.js';
import { MessageAdminService } from './services/message-admin-service.js';
import { settingsRoutes } from './controllers/settings-controller.js';
import { AdminUserService } from './services/admin-user-service.js';
import { EventAdminService } from './services/event-admin-service.js';
import { ExportService } from './services/export-service.js';
import { MessageSettingsService } from './services/message-settings-service.js';
import { PrivacyService } from './services/privacy-service.js';
import { assetRoutes } from './routes/assets.js';
import { resolveUploadDir } from './lib/assets.js';
import { WebhookService } from './services/webhook-service.js';
import { KeyedRateLimiter } from './lib/phone-rate-limiter.js';
import { NotifierProxy } from './realtime/notifier.js';
import { Realtime } from './realtime/realtime.js';
import { VisitorQueueService } from './services/visitor-queue-service.js';
import { PublicController } from './controllers/public-controller.js';
import { maskUrl } from './lib/logger.js';
import { loadAdmin } from './middleware/auth.js';
import { apiNotFound, errorHandler } from './middleware/error-handler.js';
import { createIpRateLimiter } from './middleware/rate-limit.js';
import { AdminUserRepository } from './repositories/admin-user-repository.js';
import { AuditLogRepository } from './repositories/audit-log-repository.js';
import { adminRoutes, authRoutes, healthRoutes, publicRoutes } from './routes/index.js';
import { AuthService } from './services/auth-service.js';
import { PublicEventService } from './services/public-event-service.js';
import { QueueService } from './services/queue-service.js';
import { RegistrationService } from './services/registration-service.js';
import { keysFromEnv } from './lib/pii-crypto.js';
import { PrismaSessionStore } from './session/prisma-session-store.js';

export interface AppDeps {
  env: Env;
  db: Db;
  logger: Logger;
  /** 로그인 API의 IP당 15분 요청 한도 (기본 50) */
  loginRateLimit?: number;
  /** 공개 API IP당 1분 요청 한도 (행사장 공용 IP를 고려해 넉넉하게) */
  publicRateLimit?: { read: number; queueRead: number; register: number };
  /** 같은 전화번호의 등록 시도 한도 (기본 10분에 5회) */
  phoneRateLimit?: { limit: number; windowMs: number };
  /** 없는 조회 토큰 시도 한도 (IP당, 기본 10분에 30회) */
  tokenMissLimit?: { limit: number; windowMs: number };
}

export interface AppInstance {
  app: Express;
  registration: RegistrationService;
  /** Socket.IO 서버 (server.ts에서 HTTP 서버에 연결) */
  realtime: Realtime;
  sessionStore: PrismaSessionStore;
  sessionCookieName: string;
}

export function createApp({
  env,
  db,
  logger,
  loginRateLimit = 50,
  publicRateLimit = {
    read: env.PUBLIC_READ_LIMIT_PER_MIN,
    queueRead: env.PUBLIC_QUEUE_READ_LIMIT_PER_MIN,
    register: env.PUBLIC_REGISTER_LIMIT_PER_MIN,
  },
  phoneRateLimit = { limit: 5, windowMs: 10 * 60_000 },
  tokenMissLimit = { limit: 30, windowMs: 10 * 60_000 },
}: AppDeps): AppInstance {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY);

  app.use(
    pinoHttp({
      logger,
      genReqId: (req, res) => {
        const id = crypto.randomUUID();
        res.setHeader('X-Request-Id', id);
        return id;
      },
      serializers: {
        req: (req: { id: string; method: string; url: string }) => ({
          id: req.id,
          method: req.method,
          url: maskUrl(req.url),
        }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
      customLogLevel: (_req, res, err) =>
        err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
    }),
  );

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
      },
      referrerPolicy: { policy: 'no-referrer' },
      strictTransportSecurity: env.NODE_ENV === 'production',
    }),
  );
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  // 발송 업체 웹훅은 서명 검증을 위해 원문(raw) 그대로 받음 → JSON 파서보다 먼저 등록
  const messageSettings = new MessageSettings(db);
  const providers = createProviders({
    settings: messageSettings,
    internalSecret: env.INTERNAL_NOTIFY_SECRET,
  });
  const realtimeRef: { current: Realtime | null } = { current: null };
  const messageNotifier = {
    messageChanged: (id: number) => realtimeRef.current?.messageChanged(id),
  };
  const outboxStore = new OutboxStore(db, messageNotifier);
  app.use('/api/webhooks/messages', webhookRoutes(new WebhookService(db, outboxStore, providers)));
  app.use(express.json({ limit: '100kb' }));

  const users = new AdminUserRepository(db);
  const audit = new AuditLogRepository(db);
  const authService = new AuthService(users, audit, {
    maxFailures: env.LOGIN_MAX_FAILURES,
    lockMinutes: env.LOGIN_LOCK_MINUTES,
  });

  // 운영(HTTPS)에서는 __Host- 접두사로 쿠키 범위를 엄격히 제한
  const sessionCookieName = env.COOKIE_SECURE ? '__Host-sq_sid' : 'sq_sid';
  const idleMs = env.SESSION_IDLE_HOURS * 3_600_000;
  const sessionStore = new PrismaSessionStore(db, idleMs, env.SESSION_ABSOLUTE_HOURS * 3_600_000);
  const sessionMiddleware = session({
    name: sessionCookieName,
    secret: env.SESSION_SECRET,
    store: sessionStore,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    unset: 'destroy',
    cookie: {
      httpOnly: true,
      secure: env.COOKIE_SECURE,
      sameSite: 'strict',
      path: '/',
      maxAge: idleMs,
    },
  });

  const authController = new AuthController(
    authService,
    audit,
    env.SESSION_SECRET,
    sessionCookieName,
  );
  const loginLimiter = createIpRateLimiter({ windowMs: 15 * 60_000, limit: loginRateLimit });

  const notifier = new NotifierProxy();
  const registration = new RegistrationService(db, keysFromEnv(env), {
    phoneLimit: phoneRateLimit.limit,
    phoneWindowMs: phoneRateLimit.windowMs,
    notifier,
  });
  const publicEvents = new PublicEventService(db);
  const publicController = new PublicController(publicEvents, registration);
  const visitorQueue = new VisitorQueueService(db, notifier);
  const tokenMissLimiter = new KeyedRateLimiter(tokenMissLimit.limit, tokenMissLimit.windowMs);
  const realtime = new Realtime({
    db,
    logger,
    publicEvents,
    visitorQueue,
    sessionMiddleware,
    allowedOrigin: env.PUBLIC_BASE_URL,
    tokenMissLimiter,
    trustProxy: env.TRUST_PROXY,
  });
  notifier.target = realtime;
  realtimeRef.current = realtime;
  app.use(
    '/internal',
    internalRoutes(env.INTERNAL_NOTIFY_SECRET, (id) => realtime.messageChanged(id)),
  );

  app.use('/api/health', healthRoutes(db));
  app.use(
    '/api/public',
    publicRoutes(publicController, new VisitorQueueController(visitorQueue, tokenMissLimiter), {
      read: createIpRateLimiter({ windowMs: 60_000, limit: publicRateLimit.read }),
      queueRead: createIpRateLimiter({ windowMs: 60_000, limit: publicRateLimit.queueRead }),
      register: createIpRateLimiter({ windowMs: 60_000, limit: publicRateLimit.register }),
      cancel: createIpRateLimiter({ windowMs: 60_000, limit: publicRateLimit.register }),
    }),
  );
  // 세션은 관리자 관련 경로에만 적용 (공개 API는 쿠키를 사용하지 않음)
  app.use(['/api/auth', '/api/admin'], sessionMiddleware, loadAdmin(users));
  app.use('/api/auth', authRoutes(authController, loginLimiter));
  const queueService = new QueueService(db, keysFromEnv(env), registration, notifier);
  const uploadDir = resolveUploadDir(env.UPLOAD_DIR);
  const settingsRouter = settingsRoutes({
    db,
    events: new EventAdminService(db, notifier, env.PUBLIC_BASE_URL, uploadDir),
    messages: new MessageSettingsService(db, keysFromEnv(env), messageSettings, {
      liveAllowed: env.MESSAGE_LIVE_ALLOWED,
      publicBaseUrl: env.PUBLIC_BASE_URL,
      availableProviders: Object.keys(providers),
    }),
    privacy: new PrivacyService(db),
    exporter: new ExportService(db, keysFromEnv(env)),
    users: new AdminUserService(db, sessionStore),
    ipHashSecret: env.SESSION_SECRET,
  });
  app.use('/api/public/assets', assetRoutes(uploadDir));
  app.use(
    '/api/admin',
    adminRoutes(
      new AdminQueueController(queueService, env.SESSION_SECRET),
      adminMessageRoutes(new MessageAdminService(db, outboxStore), env.SESSION_SECRET),
      settingsRouter,
    ),
  );

  app.use('/api', apiNotFound);
  app.use(errorHandler);

  return { app, registration, realtime, sessionStore, sessionCookieName };
}
