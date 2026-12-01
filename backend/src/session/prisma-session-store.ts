import session from 'express-session';
import type { Db } from '../db/prisma.js';
import type { Prisma } from '../generated/prisma/client.js';
import { sha256Hex } from '../lib/crypto.js';

type Callback = (err?: unknown) => void;

/**
 * admin_sessions 테이블 기반 세션 저장소
 * - DB에는 세션 ID 원본 대신 SHA-256 해시를 저장합니다.
 * - 비활동 만료(idle)와 절대 만료(absolute)를 모두 검사합니다.
 * - 서버를 재시작해도 로그인 상태가 유지됩니다.
 */
export class PrismaSessionStore extends session.Store {
  constructor(
    private readonly db: Db,
    private readonly idleMs: number,
    private readonly absoluteMs: number,
  ) {
    super();
  }

  override get(
    sid: string,
    cb: (err: unknown, session?: session.SessionData | null) => void,
  ): void {
    const id = sha256Hex(sid);
    this.db.adminSession
      .findUnique({ where: { id } })
      .then(async (row) => {
        if (!row) return cb(null, null);
        const now = Date.now();
        if (row.idleExpiresAt.getTime() <= now || row.absoluteExpiresAt.getTime() <= now) {
          await this.db.adminSession.deleteMany({ where: { id } });
          return cb(null, null);
        }
        cb(null, row.data as unknown as session.SessionData);
      })
      .catch((err: unknown) => cb(err));
  }

  override set(sid: string, sess: session.SessionData, cb?: Callback): void {
    const id = sha256Hex(sid);
    const now = new Date();
    const data = JSON.parse(JSON.stringify(sess)) as Prisma.InputJsonValue;
    const idleExpiresAt = new Date(now.getTime() + this.idleMs);
    this.db.adminSession
      .upsert({
        where: { id },
        create: {
          id,
          adminUserId: sess.adminUserId ?? null,
          data,
          createdAt: now,
          lastSeenAt: now,
          idleExpiresAt,
          absoluteExpiresAt: new Date(now.getTime() + this.absoluteMs),
          ipHash: sess.ipHash ?? null,
          userAgent: sess.userAgent?.slice(0, 255) ?? null,
        },
        update: {
          adminUserId: sess.adminUserId ?? null,
          data,
          lastSeenAt: now,
          idleExpiresAt,
        },
      })
      .then(() => cb?.())
      .catch((err: unknown) => cb?.(err));
  }

  override touch(sid: string, _sess: session.SessionData, cb?: Callback): void {
    const now = new Date();
    this.db.adminSession
      .updateMany({
        where: { id: sha256Hex(sid) },
        data: { lastSeenAt: now, idleExpiresAt: new Date(now.getTime() + this.idleMs) },
      })
      .then(() => cb?.())
      .catch((err: unknown) => cb?.(err));
  }

  override destroy(sid: string, cb?: Callback): void {
    this.db.adminSession
      .deleteMany({ where: { id: sha256Hex(sid) } })
      .then(() => cb?.())
      .catch((err: unknown) => cb?.(err));
  }

  /** 특정 관리자의 모든 세션 삭제 (비밀번호 변경·계정 비활성화 시) */
  async destroyAllForUser(adminUserId: number): Promise<void> {
    await this.db.adminSession.deleteMany({ where: { adminUserId } });
  }

  /** 만료 세션 정리 */
  async pruneExpired(): Promise<number> {
    const now = new Date();
    const r = await this.db.adminSession.deleteMany({
      where: { OR: [{ idleExpiresAt: { lte: now } }, { absoluteExpiresAt: { lte: now } }] },
    });
    return r.count;
  }
}
