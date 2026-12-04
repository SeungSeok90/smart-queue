import ExcelJS from 'exceljs';
import {
  maskPhoneLast4,
  MESSAGE_STATUS_LABEL,
  MESSAGE_TYPE_LABEL,
  QUEUE_STATUS_LABEL,
  REGISTRATION_SOURCE_LABEL,
} from '@sq/shared';
import type { Db } from '../db/prisma.js';
import { AppError } from '../lib/errors.js';
import { decrypt, type PiiKeys } from '../lib/pii-crypto.js';
import { confirmPassword } from './admin-guard.js';
import type { ActionContext } from './queue-service.js';

const fmt = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});
const kst = (d: Date | null) => (d ? fmt.format(d) : '');

/** 엑셀 수식 주입 방지 (=, +, -, @ 로 시작하는 문자열) */
const safe = (v: string) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

const CANCEL_REASON: Record<string, string> = {
  VISITOR: '방문자 취소',
  NO_SHOW: '미방문',
  ADMIN: '담당자 취소',
  EVENT_CLOSED: '행사 종료',
};

/**
 * 운영 데이터 엑셀 내보내기 (최고관리자)
 * 기본은 마스킹 번호. 전체 번호는 사유 + 비밀번호 재확인 + 감사 로그.
 */
export class ExportService {
  constructor(
    private readonly db: Db,
    private readonly keys: PiiKeys,
  ) {}

  async build(
    req: {
      eventId: number;
      type: 'queue' | 'messages';
      unmasked: boolean;
      reason?: string;
      password?: string;
    },
    ctx: ActionContext,
  ): Promise<{ filename: string; buffer: Buffer }> {
    const ev = await this.db.event.findUnique({ where: { id: req.eventId } });
    if (!ev) throw new AppError('NOT_FOUND', '행사를 찾을 수 없습니다.');
    if (req.unmasked) {
      if (!req.reason || req.reason.length < 2)
        throw new AppError('VALIDATION_ERROR', '전체 번호 다운로드 사유를 입력해 주세요.');
      await confirmPassword(this.db, ctx.adminUserId, req.password, ctx.ipHash, 'EXPORT_UNMASKED');
      if (ev.purgedAt) throw new AppError('INVALID_TRANSITION', '개인정보가 파기된 행사입니다.');
    }
    const phoneOf = (e: { phoneEncrypted: Uint8Array | null; phoneLast4: string | null }) => {
      if (req.unmasked && e.phoneEncrypted) {
        const p = decrypt(e.phoneEncrypted, this.keys.phoneEncKey);
        return `${p.slice(0, 3)}-${p.slice(3, 7)}-${p.slice(7)}`;
      }
      return e.phoneLast4 ? maskPhoneLast4(e.phoneLast4) : '(파기됨)';
    };

    const wb = new ExcelJS.Workbook();
    wb.creator = 'Smart Queue';
    wb.created = new Date();
    const ws = wb.addWorksheet(req.type === 'queue' ? '대기열' : '메시지');

    if (req.type === 'queue') {
      ws.columns = [
        { header: '대기번호', key: 'ticket', width: 10 },
        { header: '전화번호', key: 'phone', width: 16 },
        { header: '등록 경로', key: 'source', width: 10 },
        { header: '상태', key: 'status', width: 10 },
        { header: '호출 횟수', key: 'calls', width: 10 },
        { header: '등록', key: 'registered', width: 22 },
        { header: '첫 호출', key: 'called', width: 22 },
        { header: '이용 시작', key: 'started', width: 22 },
        { header: '이용 완료', key: 'completed', width: 22 },
        { header: '취소', key: 'cancelled', width: 22 },
        { header: '취소 사유', key: 'reason', width: 12 },
      ];
      const rows = await this.db.queueEntry.findMany({
        where: { eventId: ev.id },
        orderBy: { ticketNumber: 'asc' },
      });
      for (const e of rows) {
        ws.addRow({
          ticket: e.ticketNumber,
          phone: phoneOf(e),
          source: REGISTRATION_SOURCE_LABEL[e.registrationSource],
          status: QUEUE_STATUS_LABEL[e.status],
          calls: e.callCount,
          registered: kst(e.registeredAt),
          called: kst(e.calledAt),
          started: kst(e.startedAt),
          completed: kst(e.completedAt),
          cancelled: kst(e.cancelledAt),
          reason: e.cancelReason ? CANCEL_REASON[e.cancelReason] : '',
        });
      }
    } else {
      ws.columns = [
        { header: '생성', key: 'created', width: 22 },
        { header: '대기번호', key: 'ticket', width: 10 },
        { header: '전화번호', key: 'phone', width: 16 },
        { header: '종류', key: 'type', width: 10 },
        { header: '채널', key: 'channel', width: 8 },
        { header: '상태', key: 'status', width: 12 },
        { header: '사유 코드', key: 'code', width: 22 },
        { header: '완료', key: 'finalized', width: 22 },
      ];
      const rows = await this.db.messageOutbox.findMany({
        where: { eventId: ev.id },
        include: {
          queueEntry: { select: { ticketNumber: true, phoneEncrypted: true, phoneLast4: true } },
        },
        orderBy: { id: 'asc' },
      });
      for (const m of rows) {
        ws.addRow({
          created: kst(m.createdAt),
          ticket: m.queueEntry.ticketNumber,
          phone: phoneOf(m.queueEntry),
          type: MESSAGE_TYPE_LABEL[m.messageType],
          channel: m.channel,
          status: MESSAGE_STATUS_LABEL[m.status] ?? m.status,
          code: safe(m.lastErrorCode ?? ''),
          finalized: kst(m.finalizedAt),
        });
      }
    }
    ws.getRow(1).font = { bold: true };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    if (!req.unmasked) ws.addRow([]).getCell(1).value = '※ 전화번호는 끝 4자리만 표시됩니다.';

    await this.db.auditLog.create({
      data: {
        adminUserId: ctx.adminUserId,
        action: req.unmasked ? 'EXPORT_UNMASKED' : 'EXPORT',
        targetType: 'event',
        targetId: String(ev.id),
        detail: { type: req.type, reason: req.unmasked ? req.reason : null },
        ipHash: ctx.ipHash,
      },
    });
    const date = new Date().toISOString().slice(0, 10).replaceAll('-', '');
    return {
      filename: `smart-queue-${ev.publicId.slice(0, 6)}-${req.type}${req.unmasked ? '-full' : ''}-${date}.xlsx`,
      buffer: Buffer.from(await wb.xlsx.writeBuffer()),
    };
  }
}
