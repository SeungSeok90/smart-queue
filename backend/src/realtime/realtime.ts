import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { RequestHandler } from 'express';
import type { Logger } from 'pino';
import { Server, type Socket } from 'socket.io';
import { QUEUE_TOKEN_PATTERN, type PublicRealtimePayload, type RealtimeEvent } from '@sq/shared';
import type { Db } from '../db/prisma.js';
import type { KeyedRateLimiter } from '../lib/phone-rate-limiter.js';
import type { PublicEventService } from '../services/public-event-service.js';
import type { VisitorQueueService } from '../services/visitor-queue-service.js';
import type { QueueNotifier } from './notifier.js';

/** 공개 화면에 호출 번호를 함께 보내는 이벤트 */
const SHOW_TICKET: RealtimeEvent[] = ['queue:called', 'queue:started'];

type Role = 'admin' | 'public' | 'entry';

export interface RealtimeOptions {
  db: Db;
  logger: Logger;
  publicEvents: PublicEventService;
  visitorQueue: VisitorQueueService;
  sessionMiddleware: RequestHandler;
  /** 허용 출처 (PUBLIC_BASE_URL) */
  allowedOrigin: string;
  /** 조회 토큰 무작위 대입 방어 (HTTP API와 공유) */
  tokenMissLimiter: KeyedRateLimiter;
  trustProxy: number;
}

/** 프록시 설정을 반영한 접속 IP */
export function clientIp(req: IncomingMessage, trustProxy: number): string {
  const direct = req.socket.remoteAddress ?? 'unknown';
  if (trustProxy <= 0) return direct;
  const chain = String(req.headers['x-forwarded-for'] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return chain[Math.max(0, chain.length - trustProxy)] ?? direct;
}

/**
 * Socket.IO 실시간 알림
 * Room 구성
 * - admin:{eventId}  : 로그인한 관리자 (세션 쿠키 확인)
 * - public:{publicId}: 등록 화면·대기현황 화면 (공개 통계만)
 * - entry:{entryId}  : 방문자 개인 (조회 토큰 확인 후 서버가 배정)
 * 알림에는 전화번호 등 개인정보를 넣지 않습니다.
 */
export class Realtime implements QueueNotifier {
  readonly io: Server;

  constructor(private readonly o: RealtimeOptions) {
    const allowedHost = new URL(o.allowedOrigin).host;
    this.io = new Server({
      serveClient: false,
      // 같은 출처에서만 접속 허용 (교차 사이트 WebSocket 차단)
      allowRequest: (req, cb) => {
        const origin = req.headers.origin;
        if (!origin) return cb(null, true);
        try {
          const host = new URL(origin).host;
          cb(null, host === allowedHost || host === req.headers.host);
        } catch {
          cb(null, false);
        }
      },
    });

    this.io.use((socket, next) => {
      this.authorize(socket)
        .then(() => next())
        .catch((err: Error) => next(err));
    });
  }

  /** HTTP 서버에 연결 (engine은 연결 후 생성됨) */
  attach(server: HttpServer): void {
    this.io.attach(server);
    // 관리자 인증을 위해 연결 시작(handshake) 요청에만 세션 미들웨어 적용
    this.io.engine.use(
      (req: IncomingMessage & { _query?: { sid?: string } }, res: unknown, next: () => void) => {
        if (req._query?.sid === undefined) {
          (this.o.sessionMiddleware as unknown as (a: unknown, b: unknown, c: () => void) => void)(
            req,
            res,
            next,
          );
        } else {
          next();
        }
      },
    );
  }

  private async authorize(socket: Socket): Promise<void> {
    const auth = (socket.handshake.auth ?? {}) as {
      role?: Role;
      token?: unknown;
      publicId?: unknown;
    };

    if (auth.role === 'admin') {
      const req = socket.request as IncomingMessage & {
        session?: { adminUserId?: number; authenticatedAt?: number };
      };
      const userId = req.session?.adminUserId;
      if (!userId) throw new Error('UNAUTHENTICATED');
      const user = await this.o.db.adminUser.findUnique({ where: { id: userId } });
      if (
        !user ||
        !user.isActive ||
        user.passwordChangedAt.getTime() > (req.session?.authenticatedAt ?? 0)
      ) {
        throw new Error('UNAUTHENTICATED');
      }
      const ev = await this.o.db.event.findFirst({
        where: { status: 'ACTIVE', activeMarker: 1 },
        select: { id: true },
      });
      if (ev) await socket.join(`admin:${ev.id}`);
      return;
    }

    if (auth.role === 'entry') {
      const ip = clientIp(socket.request, this.o.trustProxy);
      if (this.o.tokenMissLimiter.isLimited(ip)) throw new Error('RATE_LIMITED');
      const token = typeof auth.token === 'string' ? auth.token : '';
      try {
        if (!QUEUE_TOKEN_PATTERN.test(token)) throw new Error('NOT_FOUND');
        const { entryId, publicId } = await this.o.visitorQueue.resolve(token);
        await socket.join([`entry:${entryId}`, `public:${publicId}`]);
      } catch {
        this.o.tokenMissLimiter.consume(ip);
        throw new Error('NOT_FOUND');
      }
      return;
    }

    if (auth.role === 'public') {
      const publicId = typeof auth.publicId === 'string' ? auth.publicId : '';
      if (!/^[0-9A-Za-z]{22}$/.test(publicId)) throw new Error('NOT_FOUND');
      const ev = await this.o.db.event.findUnique({
        where: { publicId },
        select: { status: true },
      });
      if (!ev || ev.status === 'DRAFT') throw new Error('NOT_FOUND');
      await socket.join(`public:${publicId}`);
      return;
    }

    throw new Error('BAD_REQUEST');
  }

  entryChanged(entryId: number, type: RealtimeEvent): void {
    this.o.db.queueEntry
      .findUnique({
        where: { id: entryId },
        select: { ticketNumber: true, event: { select: { id: true, publicId: true } } },
      })
      .then((e) => {
        if (!e) return;
        return this.broadcast(e.event.id, e.event.publicId, type, {
          entryId,
          ticketNumber: e.ticketNumber,
        });
      })
      .catch((err: unknown) => this.o.logger.warn({ err }, 'realtime emit failed'));
  }

  eventChanged(publicId: string, type: RealtimeEvent): void {
    this.o.db.event
      .findUnique({ where: { publicId }, select: { id: true } })
      .then((e) => (e ? this.broadcast(e.id, publicId, type, {}) : undefined))
      .catch((err: unknown) => this.o.logger.warn({ err }, 'realtime emit failed'));
  }

  private async broadcast(
    eventId: number,
    publicId: string,
    type: RealtimeEvent,
    target: { entryId?: number; ticketNumber?: number },
  ): Promise<void> {
    const status = await this.o.publicEvents.getStatus(publicId).catch(() => null);
    this.io
      .to(`admin:${eventId}`)
      .emit(type, { type, entryId: target.entryId, ticketNumber: target.ticketNumber });
    const pub: PublicRealtimePayload = { type, status };
    if (target.ticketNumber !== undefined && SHOW_TICKET.includes(type))
      pub.ticketNumber = target.ticketNumber;
    this.io.to(`public:${publicId}`).emit(type, pub);
    if (target.entryId !== undefined)
      this.io.to(`entry:${target.entryId}`).emit('queue:updated', { type });
  }

  /** 발송 결과 변경 → 관리자 화면에만 알림 (방문자에게는 보내지 않음) */
  messageChanged(outboxId: number): void {
    this.o.db.messageOutbox
      .findUnique({
        where: { id: outboxId },
        select: { eventId: true, queueEntryId: true, status: true },
      })
      .then((m) => {
        if (!m) return;
        this.io.to(`admin:${m.eventId}`).emit('message:updated', {
          type: 'message:updated',
          outboxId,
          entryId: m.queueEntryId,
          status: m.status,
        });
      })
      .catch((err: unknown) => this.o.logger.warn({ err }, 'realtime emit failed'));
  }

  close(): Promise<void> {
    return new Promise((resolve) => this.io.close(() => resolve()));
  }
}
