import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { RequestHandler } from 'express';
import type { Logger } from 'pino';
import { Server, type Socket } from 'socket.io';
import {
  estimateWaitMinutes,
  PERSONAL_EVENT,
  QUEUE_TOKEN_PATTERN,
  type MyQueueLive,
  type PublicRealtimePayload,
  type RealtimeEvent,
} from '@sq/shared';
import type { Db } from '../db/prisma.js';
import type { KeyedRateLimiter } from '../lib/phone-rate-limiter.js';
import type { PublicEventService } from '../services/public-event-service.js';
import type { VisitorQueueService } from '../services/visitor-queue-service.js';
import type { QueueNotifier } from './notifier.js';

/** 방문자 개인 정보(앞 대기 인원 등)가 바뀌는 이벤트 — 새 등록은 기존 대기자 순서에 영향 없음 */
const PERSONAL_EVENTS: RealtimeEvent[] = [
  'queue:called',
  'queue:started',
  'queue:completed',
  'queue:cancelled',
  'queue:reordered',
  'event:status_changed',
];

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
      const token = typeof auth.token === 'string' ? auth.token : '';
      let found: { entryId: number; publicId: string } | null = null;
      try {
        if (QUEUE_TOKEN_PATTERN.test(token)) found = await this.o.visitorQueue.resolve(token);
      } catch {
        found = null;
      }
      if (!found) {
        // 없는 토큰만 횟수 제한 (올바른 토큰은 공용 IP가 차단 중이어도 연결 허용)
        const allowed = this.o.tokenMissLimiter.consume(ip);
        throw new Error(allowed ? 'NOT_FOUND' : 'RATE_LIMITED');
      }
      await socket.join([`entry:${found.entryId}`, `public:${found.publicId}`]);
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

  /** 행사별 알림 순서 보장용 체인 */
  private readonly chains = new Map<number, Promise<void>>();

  /**
   * 같은 행사의 알림은 하나씩 순서대로 계산·전송합니다.
   * (먼저 계산된 옛 정보가 나중에 도착해 최신 정보를 덮어쓰는 일을 막음)
   */
  private broadcast(
    eventId: number,
    publicId: string,
    type: RealtimeEvent,
    target: { entryId?: number; ticketNumber?: number },
  ): Promise<void> {
    const prev = this.chains.get(eventId) ?? Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(() => this.broadcastNow(eventId, publicId, type, target));
    this.chains.set(eventId, next);
    void next.finally(() => {
      if (this.chains.get(eventId) === next) this.chains.delete(eventId);
    });
    return next;
  }

  private async broadcastNow(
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
    if (PERSONAL_EVENTS.includes(type)) await this.pushPersonal(eventId);
  }

  /**
   * 연결된 방문자마다 본인 정보만 계산해 보냄 (DB 조회는 행사당 1번)
   * 다른 방문자의 정보는 담지 않습니다.
   */
  private async pushPersonal(eventId: number): Promise<void> {
    const rooms = this.io.sockets.adapter.rooms;
    const [ev, entries] = await Promise.all([
      this.o.db.event.findUnique({
        where: { id: eventId },
        select: { status: true, averageServiceMinutes: true },
      }),
      this.o.db.queueEntry.findMany({
        where: { eventId, status: { in: ['WAITING', 'CALLED', 'IN_PROGRESS'] } },
        orderBy: { queuePosition: 'asc' },
        select: { id: true, status: true, ticketNumber: true },
      }),
    ]);
    if (!ev) return;
    const calling = entries.find((e) => e.status === 'CALLED')?.ticketNumber ?? null;
    const inProgress = entries.find((e) => e.status === 'IN_PROGRESS')?.ticketNumber ?? null;
    const hasActive = calling !== null || inProgress !== null;
    const now = { callingTicket: calling, inProgressTicket: inProgress };
    let ahead = 0;
    for (const e of entries) {
      const waiting = e.status === 'WAITING';
      const room = `entry:${e.id}`;
      if (rooms.has(room)) {
        const payload: MyQueueLive = {
          status: e.status,
          aheadCount: waiting ? ahead : null,
          estimatedWaitMinutes: waiting
            ? estimateWaitMinutes(ahead, hasActive, ev.averageServiceMinutes)
            : null,
          cancellable: waiting && ev.status === 'ACTIVE',
          now,
        };
        this.io.to(room).emit(PERSONAL_EVENT, payload);
      }
      if (waiting) ahead += 1;
    }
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
