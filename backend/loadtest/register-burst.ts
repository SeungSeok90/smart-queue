/**
 * 시나리오 1: 등록 폭주
 *   LOAD_COUNT(기본 1000)건을 LOAD_CONCURRENCY(기본 100)개씩 동시에 등록
 *   확인: 응답 시간, 오류, 대기번호 중복·누락 0건
 */
import { consentVersion, line, percentiles, pool, register, testPhone } from './common.js';

const N = Number(process.env['LOAD_COUNT'] ?? 1000);
const C = Number(process.env['LOAD_CONCURRENCY'] ?? 100);
const BASE_NO = Number(process.env['LOAD_PHONE_BASE'] ?? 90_000_000);

const cv = await consentVersion();
const t0 = performance.now();
const results = await pool(N, C, (i) =>
  register(testPhone(i, BASE_NO), i % 3 === 0 ? 'KIOSK' : 'MOBILE', cv),
);
const seconds = (performance.now() - t0) / 1000;

const statuses: Record<string, number> = {};
for (const r of results) {
  const k = r.status === 201 ? '201' : `${r.status} ${r.body.error?.code ?? ''}`;
  statuses[k] = (statuses[k] ?? 0) + 1;
}
const tickets = results
  .filter((r) => r.status === 201)
  .map((r) => r.body.data!.ticketNumber)
  .sort((a, b) => a - b);
const unique = new Set(tickets).size;
const contiguous = tickets.every((t, i) => i === 0 || t === tickets[i - 1]! + 1);

console.log('=== 시나리오 1: 등록 폭주 ===');
line('요청', `${N}건, 동시 ${C}`);
line('소요 시간', `${seconds.toFixed(1)}초 (${Math.round(N / seconds)}건/초)`);
line('응답 코드', statuses);
line('응답 시간(ms)', percentiles(results.map((r) => r.ms)));
line(
  '대기번호',
  `${tickets[0]} ~ ${tickets[tickets.length - 1]}, 중복 ${tickets.length - unique}건, 연속 ${contiguous ? '예' : '아니오'}`,
);
process.exit(statuses['201'] === N && unique === N && contiguous ? 0 : 1);
