/**
 * 행사 생성 명령어 (행사 설정 화면이 만들어지는 Phase 7 전까지 사용)
 *
 *   npm run event:create -- --name "연말 행사 2026" --booth "타로 체험부스" \
 *     --starts "2026-12-10 09:00" --ends "2026-12-10 18:00" --activate
 *
 * 시각은 한국 시간(Asia/Seoul) 기준 "YYYY-MM-DD HH:mm" 형식입니다.
 * --activate 를 주면 바로 운영 중(ACTIVE) 상태가 됩니다. (동시에 1개만 가능)
 */
import '../src/config/load-dotenv.js';
import { parseArgs } from 'node:util';
import { createPrisma } from '../src/db/prisma.js';
import { isUniqueViolation } from '../src/db/transaction.js';
import { generatePublicId } from '../src/lib/pii-crypto.js';

const PLACEHOLDER_CONSENT = [
  '[개인정보 수집·이용 동의 — 운영자 확정 전 임시 문구]',
  '수집 항목: 휴대전화 번호',
  '수집 목적: 체험부스 대기 순서 안내 및 호출 메시지 발송',
  '보유 기간: 행사 종료 후 OO일 이내 파기',
  '동의를 거부할 수 있으며, 거부 시 대기 등록이 제한됩니다.',
].join('\n');

/** "YYYY-MM-DD HH:mm" (한국 시간) → Date */
export function parseKst(value: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/.exec(value.trim());
  if (!m) throw new Error(`시각 형식이 올바르지 않습니다: "${value}" (예: 2026-12-10 09:00)`);
  const [, y, mo, d, h, mi] = m.map(Number) as [number, number, number, number, number, number];
  const date = new Date(Date.UTC(y, mo - 1, d, h - 9, mi));
  // 13월, 2월 30일처럼 넘어가는 값 차단
  const kst = new Date(date.getTime() + 9 * 3_600_000);
  const same =
    kst.getUTCFullYear() === y &&
    kst.getUTCMonth() === mo - 1 &&
    kst.getUTCDate() === d &&
    kst.getUTCHours() === h &&
    kst.getUTCMinutes() === mi;
  if (!same) throw new Error(`존재하지 않는 시각입니다: "${value}"`);
  return date;
}

function intArg(
  value: string | undefined,
  name: string,
  min: number,
  max: number,
  def: number,
): number {
  if (value === undefined) return def;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max)
    throw new Error(`--${name} 은 ${min}~${max} 사이 정수여야 합니다.`);
  return n;
}

async function main(): Promise<void> {
  const { values: v } = parseArgs({
    options: {
      name: { type: 'string' },
      booth: { type: 'string' },
      starts: { type: 'string' },
      ends: { type: 'string' },
      activate: { type: 'boolean', default: false },
      'average-minutes': { type: 'string' },
      'max-waiting': { type: 'string' },
      'ticket-start': { type: 'string' },
      'consent-version': { type: 'string', default: 'draft-v1' },
      notice: { type: 'string', default: '' },
      color: { type: 'string', default: '#1D4ED8' },
    },
  });

  const name = v.name?.trim();
  const booth = v.booth?.trim();
  if (!name || name.length > 100) throw new Error('--name (행사명, 100자 이하)이 필요합니다.');
  if (!booth || booth.length > 100)
    throw new Error('--booth (체험부스명, 100자 이하)이 필요합니다.');
  if (!v.starts || !v.ends)
    throw new Error('--starts 와 --ends 가 필요합니다. (예: "2026-12-10 09:00")');
  const startsAt = parseKst(v.starts);
  const endsAt = parseKst(v.ends);
  if (endsAt <= startsAt) throw new Error('--ends 는 --starts 이후여야 합니다.');
  if (!/^#[0-9A-Fa-f]{6}$/.test(v.color)) throw new Error('--color 는 #RRGGBB 형식이어야 합니다.');
  const ticketStart = intArg(v['ticket-start'], 'ticket-start', 1, 99_999, 1);

  const url = process.env['DATABASE_URL'];
  if (!url) throw new Error('DATABASE_URL 환경변수가 없습니다.');
  const db = createPrisma(url, 1);
  try {
    const event = await db.event.create({
      data: {
        publicId: generatePublicId(),
        name,
        boothName: booth,
        startsAt,
        endsAt,
        status: v.activate ? 'ACTIVE' : 'DRAFT',
        activeMarker: v.activate ? 1 : null,
        ticketStartNumber: ticketStart,
        nextTicketNumber: ticketStart,
        averageServiceMinutes: intArg(v['average-minutes'], 'average-minutes', 1, 120, 5),
        maxWaitingCount: intArg(v['max-waiting'], 'max-waiting', 1, 10_000, 300),
        consentVersion: v['consent-version'].slice(0, 20),
        consentText: PLACEHOLDER_CONSENT,
        noticeText: v.notice.slice(0, 500),
        primaryColor: v.color.toUpperCase(),
      },
    });
    await db.auditLog.create({
      data: {
        adminUserId: null,
        action: 'EVENT_CREATED',
        targetType: 'event',
        targetId: String(event.id),
        detail: { via: 'cli', activated: v.activate },
      },
    });

    const base = (process.env['PUBLIC_BASE_URL'] ?? 'http://localhost:5173').replace(/\/$/, '');
    console.log(`행사를 만들었습니다: ${name} / ${booth} (${event.status})`);
    console.log(`  공개 ID       : ${event.publicId}`);
    console.log(`  태블릿 등록   : ${base}/kiosk?e=${event.publicId}`);
    console.log(`  모바일 등록   : ${base}/register?e=${event.publicId}`);
    if (!v.activate)
      console.log('  ※ 아직 운영 중이 아닙니다. --activate 로 만들어야 등록을 받을 수 있습니다.');
  } catch (err) {
    if (isUniqueViolation(err, 'active_marker')) {
      throw new Error('이미 운영 중인 행사가 있습니다. 동시에 운영할 수 있는 행사는 1개입니다.', {
        cause: err,
      });
    }
    throw err;
  } finally {
    await db.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error('오류:', err instanceof Error ? err.message : err);
  process.exit(1);
});
