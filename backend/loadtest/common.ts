/**
 * 부하 테스트 공용 도구
 * 테스트 전용 행사·번호로만 실행하십시오. (실제 문자 발송 모드에서 실행 금지)
 *
 * 환경변수
 *   LOAD_BASE_URL   대상 주소 (기본 http://127.0.0.1:4000)
 *   LOAD_EVENT_ID   대상 행사 공개 ID (필수)
 *   LOAD_ADMIN_USER / LOAD_ADMIN_PASSWORD  관리자 계정 (호출 시나리오)
 */
export const BASE = (process.env['LOAD_BASE_URL'] ?? 'http://127.0.0.1:4000').replace(/\/$/, '');
export const EVENT_ID = process.env['LOAD_EVENT_ID'] ?? '';
if (!EVENT_ID) {
  console.error('LOAD_EVENT_ID(행사 공개 ID)를 지정하십시오.');
  process.exit(1);
}

export function percentiles(ms: number[]) {
  const s = [...ms].sort((a, b) => a - b);
  const p = (q: number) => (s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))]! : 0);
  return {
    count: s.length,
    p50: Math.round(p(0.5)),
    p95: Math.round(p(0.95)),
    p99: Math.round(p(0.99)),
    max: Math.round(s[s.length - 1] ?? 0),
    avg: Math.round(s.reduce((a, b) => a + b, 0) / (s.length || 1)),
  };
}

/** 부하 테스트용 번호: 010-9 로 시작하는 고정 범위 (실제 번호와 섞이지 않게) */
export function testPhone(i: number, base = 90_000_000): string {
  return `010${String(base + i)
    .padStart(8, '0')
    .slice(-8)}`;
}

export async function register(phone: string, source: 'KIOSK' | 'MOBILE', consentVersion: string) {
  const t0 = performance.now();
  const res = await fetch(`${BASE}/api/public/events/${EVENT_ID}/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      phone,
      consentAgreed: true,
      consentVersion,
      source,
      clientRequestId: crypto.randomUUID(),
    }),
  });
  const body = (await res.json()) as {
    data?: { ticketNumber: number; queueToken?: string };
    error?: { code: string };
  };
  return { ms: performance.now() - t0, status: res.status, body };
}

export async function consentVersion(): Promise<string> {
  const r = await fetch(`${BASE}/api/public/events/${EVENT_ID}`);
  const b = (await r.json()) as { data: { consentVersion: string } };
  return b.data.consentVersion;
}

/** 동시에 limit개씩 실행 */
export async function pool<T>(
  items: number,
  limit: number,
  fn: (i: number) => Promise<T>,
): Promise<T[]> {
  const out: T[] = new Array(items);
  let next = 0;
  await Promise.all(
    Array.from({ length: limit }, async () => {
      while (next < items) {
        const i = next++;
        out[i] = await fn(i);
      }
    }),
  );
  return out;
}

export async function adminSession() {
  const user = process.env['LOAD_ADMIN_USER'];
  const password = process.env['LOAD_ADMIN_PASSWORD'];
  if (!user || !password) throw new Error('LOAD_ADMIN_USER / LOAD_ADMIN_PASSWORD 를 지정하십시오.');
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: user, password }),
  });
  if (!res.ok) throw new Error(`관리자 로그인 실패 (${res.status})`);
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  const csrf = ((await res.json()) as { data: { csrfToken: string } }).data.csrfToken;
  const call = async (method: string, path: string, body?: object) => {
    const t0 = performance.now();
    const r = await fetch(`${BASE}${path}`, {
      method,
      headers: { cookie, 'x-csrf-token': csrf, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return {
      ms: performance.now() - t0,
      status: r.status,
      body: (await r.json()) as { data?: { id: number; ticketNumber: number } },
    };
  };
  return { cookie, call };
}

export function line(title: string, value: unknown) {
  console.log(`${title.padEnd(28)} ${typeof value === 'string' ? value : JSON.stringify(value)}`);
}
