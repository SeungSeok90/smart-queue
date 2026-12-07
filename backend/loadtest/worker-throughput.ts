/**
 * 시나리오 3: 문자 처리량
 *   발송 워커가 쌓인 발송 작업을 모두 처리(최종 상태)할 때까지 걸리는 시간 측정
 *   반드시 가짜 발송(MOCK) 모드에서 실행하십시오.
 *   DATABASE_URL 이 필요합니다 (상태 집계용 읽기 전용 조회).
 */
import mariadb from 'mariadb';
import { line } from './common.js';

const url = new URL(process.env['DATABASE_URL'] ?? '');
const conn = await mariadb.createConnection({
  host: url.hostname,
  port: Number(url.port || 3306),
  user: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
  database: url.pathname.slice(1),
  allowPublicKeyRetrieval: true,
});
const mode = (await conn.query("SELECT value FROM system_settings WHERE `key`='message.mode'")) as {
  value: string;
}[];
if (mode[0] && JSON.parse(JSON.stringify(mode[0].value)) !== 'MOCK' && mode[0].value !== 'MOCK') {
  console.error('가짜 발송(MOCK) 모드가 아닙니다. 중단합니다.');
  process.exit(1);
}
const count = async () =>
  (await conn.query(
    "SELECT SUM(status IN ('PENDING','PROCESSING')) AS waiting, SUM(status IN ('ACCEPTED','UNKNOWN')) AS checking, SUM(status IN ('SMS_SUCCESS','SMS_FAILED','FAILED','SKIPPED')) AS done, COUNT(*) AS total FROM message_outbox",
  )) as { waiting: number; checking: number; done: number; total: number }[];

const t0 = Date.now();
let firstAllSent = 0;
for (;;) {
  const [c] = await count();
  const waiting = Number(c!.waiting ?? 0);
  const checking = Number(c!.checking ?? 0);
  if (!firstAllSent && waiting === 0) firstAllSent = Date.now() - t0;
  if (waiting === 0 && checking === 0) {
    console.log('=== 시나리오 3: 문자 처리량 (가짜 발송) ===');
    line('발송 작업', `${c!.total}건`);
    line(
      '모두 업체 전달까지',
      `${(firstAllSent / 1000).toFixed(1)}초 (${Math.round(Number(c!.total) / Math.max(firstAllSent / 1000, 0.1))}건/초)`,
    );
    line(
      '모두 최종 결과까지',
      `${((Date.now() - t0) / 1000).toFixed(1)}초 (첫 결과 조회 3초 지연 포함)`,
    );
    break;
  }
  if (Date.now() - t0 > 600_000) {
    console.error('10분 안에 끝나지 않았습니다.', c);
    process.exit(1);
  }
  await new Promise((r) => setTimeout(r, 500));
}
await conn.end();
