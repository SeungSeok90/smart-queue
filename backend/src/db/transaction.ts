import type { Db } from './prisma.js';

type Tx = Parameters<Parameters<Db['$transaction']>[0]>[0];
export type { Tx };

/** 데드락·잠금 대기 초과 등 재시도하면 성공할 수 있는 오류인지 */
function isRetryable(err: unknown): boolean {
  const e = err as { code?: string; message?: string; meta?: { code?: string } };
  if (e?.code === 'P2034') return true;
  const msg = `${e?.message ?? ''} ${e?.meta?.code ?? ''}`;
  return /\b(1213|1205)\b|Deadlock|Lock wait timeout/i.test(msg);
}

/**
 * 대화형 트랜잭션 실행 (데드락 시 최대 3회 재시도)
 * 트랜잭션 안에서는 외부 API를 호출하지 마십시오.
 */
export async function runInTransaction<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let attempt = 0;
  for (;;) {
    try {
      return await db.$transaction(fn, { timeout: 5_000, maxWait: 5_000 });
    } catch (err) {
      attempt += 1;
      if (attempt >= 3 || !isRetryable(err)) throw err;
      await new Promise((r) => setTimeout(r, 20 * attempt + Math.random() * 30));
    }
  }
}

/** Prisma UNIQUE 제약 위반 여부 (인덱스 이름 지정 가능) */
export function isUniqueViolation(err: unknown, indexName?: string): boolean {
  const e = err as { code?: string; message?: string; meta?: unknown };
  const isDup =
    e?.code === 'P2002' ||
    /Duplicate entry|1062/.test(`${e?.message ?? ''} ${JSON.stringify(e?.meta ?? '')}`);
  if (!isDup) return false;
  if (!indexName) return true;
  return `${e?.message ?? ''} ${JSON.stringify(e?.meta ?? '')}`.includes(indexName);
}
