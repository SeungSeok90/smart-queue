/**
 * 보안 점검 (외부에서 보이는 동작만 확인, 데이터를 만들지 않음)
 *   LOAD_BASE_URL  점검 대상 (기본 http://127.0.0.1:4000)
 *   LOAD_EVENT_ID  운영 중 행사 공개 ID
 *   LOAD_RATE=1    요청 한도 점검 포함 (잘못된 요청을 반복 전송 → 대상 IP가 잠시 차단됨)
 */
import { BASE, EVENT_ID } from './common.js';

type Result = { name: string; ok: boolean; detail: string };
const results: Result[] = [];
const check = (name: string, ok: boolean, detail = '') => results.push({ name, ok, detail });

async function req(path: string, init: RequestInit = {}) {
  const r = await fetch(`${BASE}${path}`, { redirect: 'manual', ...init });
  let body = '';
  try {
    body = await r.text();
  } catch {
    /* 없음 */
  }
  return { status: r.status, headers: r.headers, body };
}

// 1. 보안 헤더
{
  const r = await req('/api/health');
  const h = r.headers;
  check('X-Powered-By 숨김', !h.get('x-powered-by'), h.get('x-powered-by') ?? '');
  check('X-Content-Type-Options: nosniff', h.get('x-content-type-options') === 'nosniff');
  check('Referrer-Policy: no-referrer', h.get('referrer-policy') === 'no-referrer');
  check(
    'CSP frame-ancestors none',
    /frame-ancestors 'none'/.test(h.get('content-security-policy') ?? ''),
  );
  check('API 캐시 금지 no-store', h.get('cache-control') === 'no-store');
}

// 2. CORS: 다른 사이트에 허용 헤더를 주지 않음
{
  const r = await req(`/api/public/events/${EVENT_ID}`, {
    headers: { Origin: 'https://evil.example' },
  });
  check(
    'CORS 허용 헤더 없음',
    !r.headers.get('access-control-allow-origin'),
    r.headers.get('access-control-allow-origin') ?? '',
  );
}

// 3. 인증·권한
{
  check('비로그인 관리자 API 401', (await req('/api/admin/dashboard')).status === 401);
  check('비로그인 설정 API 401', (await req('/api/admin/settings/events')).status === 401);
  check('비로그인 발송 내역 401', (await req('/api/admin/messages')).status === 401);
  const internal = await req('/internal/notify', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"outboxId":1}',
  });
  check('내부 알림 비밀값 없으면 403', internal.status === 403);
}

// 4. SQL 주입 시도
{
  const login = await req('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: "' OR '1'='1' -- ", password: "' OR '1'='1" }),
  });
  check('로그인 SQL 주입 → 401', login.status === 401, String(login.status));
  const ev = await req(`/api/public/events/${encodeURIComponent("x' OR 1=1 --")}`);
  check('행사 ID SQL 주입 → 404', ev.status === 404, String(ev.status));
  const tok = await req(`/api/public/queue/${encodeURIComponent("' OR 1=1 #")}`);
  check('조회 토큰 SQL 주입 → 404', tok.status === 404, String(tok.status));
  check(
    '오류 응답에 SQL·스택 정보 없음',
    !/sql|prisma|stack|at \w+ \(/i.test(login.body + ev.body + tok.body),
  );
}

// 5. 경로 조작·업로드 파일
{
  check('이미지 경로 조작 → 404', (await req('/api/public/assets/..%2F..%2F.env')).status === 404);
  check('임의 파일명 → 404', (await req('/api/public/assets/evil.svg')).status === 404);
}

// 6. 잘못된 요청 본문
{
  const r = await req('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{bad',
  });
  check(
    '잘못된 JSON → 400, 내부 정보 없음',
    r.status === 400 && !/SyntaxError|stack/.test(r.body),
    String(r.status),
  );
  const big = await req(`/api/public/events/${EVENT_ID}/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ phone: 'x'.repeat(200_000) }),
  });
  check('큰 요청 본문(200KB) 거부', big.status === 400 || big.status === 413, String(big.status));
}

// 7. 요청 한도 (선택)
if (process.env['LOAD_RATE'] === '1') {
  let firstLimited = 0;
  for (let i = 1; i <= 400; i++) {
    const r = await req(`/api/public/events/${EVENT_ID}/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"phone":"bad"}',
    });
    if (r.status === 429) {
      firstLimited = i;
      break;
    }
  }
  check('등록 IP 요청 한도 동작 (429)', firstLimited > 0, `${firstLimited}번째 요청에서 차단`);
  let miss = 0;
  for (let i = 1; i <= 60; i++) {
    const r = await req(`/api/public/queue/${'Z'.repeat(21)}${String.fromCharCode(65 + (i % 26))}`);
    if (r.status === 429) {
      miss = i;
      break;
    }
  }
  check('조회 토큰 무작위 대입 차단 (429)', miss > 0, `${miss}번째 요청에서 차단`);
}

console.log('=== 보안 점검 ===');
for (const r of results)
  console.log(`${r.ok ? '✔' : '✖'} ${r.name}${r.detail ? `  (${r.detail})` : ''}`);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} 통과`);
process.exit(failed ? 1 : 0);
