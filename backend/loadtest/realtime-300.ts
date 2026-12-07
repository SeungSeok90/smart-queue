/**
 * 시나리오 2: 동시 접속
 *   LOAD_VISITORS(기본 300)명이 개인 대기현황에 실시간 연결한 상태에서
 *   관리자가 LOAD_ROUNDS(기본 10)번 호출 → 방문 확인 → 완료를 반복
 *   확인: 연결 성공 수, 호출 후 모든 방문자에게 개인 알림이 도착하는 시간, 앞 대기 인원 정확성
 */
import { io, type Socket } from 'socket.io-client';
import {
  adminSession,
  BASE,
  consentVersion,
  line,
  percentiles,
  pool,
  register,
  testPhone,
} from './common.js';

const N = Number(process.env['LOAD_VISITORS'] ?? 300);
const ROUNDS = Number(process.env['LOAD_ROUNDS'] ?? 10);
const BASE_NO = Number(process.env['LOAD_PHONE_BASE'] ?? 91_000_000);

const cv = await consentVersion();
const regs = await pool(N, 50, (i) => register(testPhone(i, BASE_NO), 'MOBILE', cv));
// 동시에 등록하면 요청 순서와 대기 순서가 다를 수 있으므로 실제 대기번호 순으로 정렬
const tokens = regs
  .filter((r) => r.body.data?.queueToken)
  .sort((a, b) => a.body.data!.ticketNumber - b.body.data!.ticketNumber)
  .map((r) => r.body.data!.queueToken!);
if (tokens.length !== N) {
  console.error(`등록 실패: ${N - tokens.length}건`, regs.find((r) => r.status !== 201)?.body);
  process.exit(1);
}

type Live = { status: string; aheadCount: number | null };
const latest: (Live | null)[] = new Array(N).fill(null);
const t0c = performance.now();
const sockets: Socket[] = await Promise.all(
  tokens.map(
    (token, i) =>
      new Promise<Socket>((resolve, reject) => {
        const s = io(BASE, {
          auth: { role: 'entry', token },
          transports: ['websocket'],
          reconnection: false,
          forceNew: true,
        });
        s.on('queue:me', (d: Live) => {
          latest[i] = d;
        });
        s.on('connect', () => resolve(s));
        s.on('connect_error', reject);
      }),
  ),
);
const connectSec = (performance.now() - t0c) / 1000;

const admin = await adminSession();
const fanout: number[] = [];
const apiMs: number[] = [];
let wrong = 0;
for (let r = 0; r < ROUNDS; r++) {
  const t = performance.now();
  const called = await admin.call('POST', '/api/admin/queue/call-next');
  apiMs.push(called.ms);
  if (called.status !== 200) throw new Error(`호출 실패 ${called.status}`);
  // 아직 대기 중인 모든 방문자 + 호출된 1명의 화면 정보가 실제 상태와 일치할 때까지 대기
  //  (r번째는 CALLED, 그 뒤 k번째는 앞 대기 k-r-1명)
  const expectIdx = Array.from({ length: N - r }, (_, k) => k + r);
  const correct = (i: number) => {
    const d = latest[i];
    return i === r ? d?.status === 'CALLED' : d?.status === 'WAITING' && d.aheadCount === i - r - 1;
  };
  const deadline = Date.now() + 10_000;
  while (!expectIdx.every(correct) && Date.now() < deadline)
    await new Promise((res) => setTimeout(res, 2));
  fanout.push(performance.now() - t);
  wrong += expectIdx.filter((i) => !correct(i)).length;
  apiMs.push((await admin.call('POST', `/api/admin/queue/${called.body.data!.id}/start`)).ms);
  apiMs.push((await admin.call('POST', `/api/admin/queue/${called.body.data!.id}/complete`)).ms);
}

console.log('=== 시나리오 2: 동시 접속 ===');
line(
  '실시간 연결',
  `${sockets.filter((s) => s.connected).length}/${N} (${connectSec.toFixed(1)}초)`,
);
line('관리자 API 응답(ms)', percentiles(apiMs));
line('호출→전원 화면 정확(ms)', percentiles(fanout));
line('10초 후에도 틀린 화면', `${wrong}건 (${ROUNDS}회 × 대기자)`);
sockets.forEach((s) => s.disconnect());
process.exit(wrong === 0 ? 0 : 1);
