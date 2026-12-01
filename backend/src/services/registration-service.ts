import { createHash } from 'node:crypto';
import {
  isValidPhone,
  normalizePhone,
  type RegisterRequest,
  type RegisterResult,
} from '@sq/shared';
import type { Db } from '../db/prisma.js';
import { isUniqueViolation, runInTransaction, type Tx } from '../db/transaction.js';
import type { RegistrationSource } from '../generated/prisma/client.js';
import { AppError } from '../lib/errors.js';
import { KeyedRateLimiter } from '../lib/phone-rate-limiter.js';
import { decrypt, issueQueueToken, protectPhone, type PiiKeys } from '../lib/pii-crypto.js';
import { registrationState } from './public-event-service.js';
import { noopNotifier, type QueueNotifier } from '../realtime/notifier.js';

/** 메시지 업체가 확정되기 전까지 발송 작업은 MOCK으로 기록합니다. (Phase 6) */
const DEFAULT_MESSAGE_PROVIDER = 'MOCK';

interface EventRow {
  id: number;
  status: 'DRAFT' | 'ACTIVE' | 'CLOSED';
  starts_at: Date;
  ends_at: Date;
  registration_enabled: number | boolean;
  next_ticket_number: number;
  next_queue_position: number;
  max_waiting_count: number;
  allow_reregister_after_complete: number | boolean;
  allow_reregister_after_cancel: number | boolean;
  consent_version: string;
  consent_text: string | null;
}

export interface RegisterInput {
  phone: string;
  consentAgreed: boolean;
  consentVersion: string;
  source: RegistrationSource;
  clientRequestId: string | null;
  /** 관리자 수동 등록 시 담당자 ID (Phase 4) */
  adminUserId?: number;
}

const CLOSED_MESSAGES = {
  CLOSED: '현재 등록을 받지 않는 행사입니다.',
  NOT_STARTED: '아직 대기 등록 시간이 아닙니다.',
  ENDED: '대기 등록이 마감되었습니다.',
  PAUSED: '현재 신규 대기 등록이 일시 중지되었습니다.',
  FULL: '대기 인원이 가득 찼습니다. 잠시 후 다시 시도해 주세요.',
} as const;

/**
 * 대기 등록 (docs/04-queue-logic.md 3.2절)
 * 행사 레코드를 FOR UPDATE로 잠가 대기번호 발급·중복 검사·정원 검사를 직렬화합니다.
 */
export class RegistrationService {
  private readonly phoneLimiter: KeyedRateLimiter;
  private readonly notifier: QueueNotifier;

  constructor(
    private readonly db: Db,
    private readonly keys: PiiKeys,
    options: { phoneLimit?: number; phoneWindowMs?: number; notifier?: QueueNotifier } = {},
  ) {
    this.notifier = options.notifier ?? noopNotifier;
    this.phoneLimiter = new KeyedRateLimiter(
      options.phoneLimit ?? 5,
      options.phoneWindowMs ?? 10 * 60_000,
    );
  }

  /** 공개 API 요청 검증 후 등록 */
  async registerPublic(publicId: string, req: RegisterRequest): Promise<RegisterResult> {
    return this.register(publicId, {
      phone: req.phone,
      consentAgreed: req.consentAgreed,
      consentVersion: req.consentVersion,
      source: req.source,
      clientRequestId: req.clientRequestId,
    });
  }

  async register(publicId: string, input: RegisterInput): Promise<RegisterResult> {
    if (!input.consentAgreed) throw new AppError('CONSENT_REQUIRED');
    if (!isValidPhone(input.phone)) throw new AppError('INVALID_PHONE');

    const phone = normalizePhone(input.phone);
    const protectedPhone = protectPhone(phone, this.keys);
    // 번호별 요청 제한은 방문자 등록에만 적용
    if (
      input.source !== 'ADMIN' &&
      !this.phoneLimiter.consume(
        Buffer.from(protectedPhone.hash).toString('hex'),
        input.clientRequestId ?? undefined,
      )
    ) {
      throw new AppError('RATE_LIMITED');
    }

    try {
      const result = await runInTransaction(this.db, (tx) =>
        this.registerInTx(tx, publicId, input, protectedPhone),
      );
      this.notifier.eventChanged(publicId, 'queue:registered');
      return result;
    } catch (err) {
      if (isUniqueViolation(err, 'uq_active_phone')) throw new AppError('DUPLICATE_ACTIVE');
      if (isUniqueViolation(err, 'uq_request')) {
        // 같은 요청이 동시에 두 번 들어온 경우: 먼저 처리된 결과를 반환
        return this.findIdempotent(publicId, input, protectedPhone.hash);
      }
      throw err;
    }
  }

  private async registerInTx(
    tx: Tx,
    publicId: string,
    input: RegisterInput,
    phone: ReturnType<typeof protectPhone>,
  ): Promise<RegisterResult> {
    const rows = await tx.$queryRaw<EventRow[]>`
      SELECT id, status, starts_at, ends_at, registration_enabled, next_ticket_number,
             next_queue_position, max_waiting_count, allow_reregister_after_complete,
             allow_reregister_after_cancel, consent_version, consent_text
      FROM events WHERE public_id = ${publicId} FOR UPDATE`;
    const ev = rows[0];
    if (!ev || ev.status === 'DRAFT') throw new AppError('NOT_FOUND', '행사를 찾을 수 없습니다.');

    // 1) 같은 요청 재전송(네트워크 재시도) → 처음 결과 그대로 반환
    if (input.clientRequestId) {
      const prev = await tx.queueEntry.findUnique({
        where: {
          eventId_clientRequestId: { eventId: ev.id, clientRequestId: input.clientRequestId },
        },
      });
      if (prev) return this.toIdempotentResult(prev, input, phone.hash);
    }

    // 2) 행사 상태·운영 기간·등록 허용·정원
    const waitingCount = await tx.queueEntry.count({
      where: { eventId: ev.id, status: 'WAITING' },
    });
    const closed = registrationState(
      {
        status: ev.status,
        startsAt: ev.starts_at,
        endsAt: ev.ends_at,
        registrationEnabled: Boolean(ev.registration_enabled),
        maxWaitingCount: ev.max_waiting_count,
      },
      waitingCount,
    );
    // 관리자 수동 등록은 일시중지·정원 초과 중에도 허용 (현장 담당자 판단, 2026-12-01 사용자 결정)
    const adminOverride = input.source === 'ADMIN' && (closed === 'PAUSED' || closed === 'FULL');
    if (closed && !adminOverride) {
      throw new AppError(
        closed === 'FULL' ? 'QUEUE_FULL' : 'REGISTRATION_CLOSED',
        CLOSED_MESSAGES[closed],
      );
    }

    // 3) 동의서 버전 (화면을 연 뒤 동의서가 바뀐 경우)
    if (input.source !== 'ADMIN' && input.consentVersion !== ev.consent_version) {
      throw new AppError(
        'VALIDATION_ERROR',
        '안내 문구가 변경되었습니다. 화면을 새로고침해 주세요.',
      );
    }

    // 4) 활성 등록 중복 (UNIQUE 제약으로도 보장)
    const active = await tx.queueEntry.findFirst({
      where: { eventId: ev.id, activeDedupKey: phone.hash },
      select: { id: true },
    });
    if (active) throw new AppError('DUPLICATE_ACTIVE');

    // 5) 완료·취소 이후 재등록 정책
    const blocked: ('COMPLETED' | 'CANCELLED')[] = [];
    if (!ev.allow_reregister_after_complete) blocked.push('COMPLETED');
    if (!ev.allow_reregister_after_cancel) blocked.push('CANCELLED');
    if (blocked.length > 0) {
      const past = await tx.queueEntry.findFirst({
        where: { eventId: ev.id, phoneHash: phone.hash, status: { in: blocked } },
        select: { id: true },
      });
      if (past) throw new AppError('REREGISTER_NOT_ALLOWED');
    }

    // 6) 대기번호·순서 발급
    const token = issueQueueToken(this.keys);
    const now = new Date();
    await tx.event.update({
      where: { id: ev.id },
      data: {
        nextTicketNumber: ev.next_ticket_number + 1,
        nextQueuePosition: ev.next_queue_position + 1,
      },
    });
    const entry = await tx.queueEntry.create({
      data: {
        eventId: ev.id,
        ticketNumber: ev.next_ticket_number,
        queuePosition: ev.next_queue_position,
        phoneEncrypted: phone.encrypted,
        phoneHash: phone.hash,
        phoneLast4: phone.last4,
        activeDedupKey: phone.hash,
        publicTokenHash: token.hash,
        publicTokenEncrypted: token.encrypted,
        clientRequestId: input.clientRequestId,
        registrationSource: input.source,
        status: 'WAITING',
        registeredAt: now,
      },
    });

    // 7) 동의 기록·이력·등록 완료 메시지 작업(Outbox)을 같은 트랜잭션에 기록
    await tx.consentLog.create({
      data: {
        eventId: ev.id,
        queueEntryId: entry.id,
        consentVersion: ev.consent_version,
        consentTextSha256: createHash('sha256')
          .update(ev.consent_text ?? '')
          .digest('hex'),
        registrationSource: input.source,
        agreedAt: now,
      },
    });
    await tx.queueHistory.create({
      data: {
        eventId: ev.id,
        queueEntryId: entry.id,
        action: 'REGISTER',
        toStatus: 'WAITING',
        actorType: input.source === 'ADMIN' ? 'ADMIN' : 'VISITOR',
        adminUserId: input.adminUserId ?? null,
        detail:
          input.source === 'ADMIN'
            ? { source: input.source, consent: 'VERBAL_CONFIRMED_BY_STAFF' }
            : { source: input.source },
      },
    });
    await tx.messageOutbox.create({
      data: {
        eventId: ev.id,
        queueEntryId: entry.id,
        messageType: 'REGISTERED',
        idempotencyKey: `REGISTERED:${entry.id}`,
        trigger: 'AUTO',
        provider: DEFAULT_MESSAGE_PROVIDER,
        expectPhoneHash: phone.hash,
      },
    });

    return this.result(entry.ticketNumber, input.source, token.token);
  }

  private result(
    ticketNumber: number,
    source: RegistrationSource,
    token: string | null,
  ): RegisterResult {
    // 공용 태블릿·관리자 화면에는 개인 조회 토큰을 노출하지 않음
    if (source === 'MOBILE' && token) return { ticketNumber, queueToken: token };
    return { ticketNumber };
  }

  private toIdempotentResult(
    prev: {
      phoneHash: Uint8Array | null;
      ticketNumber: number;
      registrationSource: RegistrationSource;
      publicTokenEncrypted: Uint8Array | null;
    },
    input: RegisterInput,
    phoneHash: Uint8Array,
  ): RegisterResult {
    // 다른 번호로 같은 요청 ID를 재사용한 경우 거부
    if (
      !prev.phoneHash ||
      !Buffer.from(prev.phoneHash).equals(phoneHash) ||
      prev.registrationSource !== input.source
    ) {
      throw new AppError(
        'VALIDATION_ERROR',
        '요청 정보가 올바르지 않습니다. 화면을 새로고침해 주세요.',
      );
    }
    const token = prev.publicTokenEncrypted
      ? decrypt(prev.publicTokenEncrypted, this.keys.tokenEncKey)
      : null;
    return this.result(prev.ticketNumber, prev.registrationSource, token);
  }

  private async findIdempotent(
    publicId: string,
    input: RegisterInput,
    phoneHash: Uint8Array,
  ): Promise<RegisterResult> {
    const prev = await this.db.queueEntry.findFirst({
      where: { event: { publicId }, clientRequestId: input.clientRequestId },
    });
    if (!prev) throw new AppError('INTERNAL_ERROR');
    return this.toIdempotentResult(prev, input, phoneHash);
  }
}
