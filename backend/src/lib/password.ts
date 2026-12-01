import argon2 from 'argon2';

/** Argon2id (OWASP 권장 최소값: 19MiB, 반복 2, 병렬 1) */
const OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

export function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, OPTIONS);
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

let dummyHash: Promise<string> | undefined;

/**
 * 존재하지 않는 계정으로 로그인할 때도 비슷한 시간이 걸리도록
 * 더미 해시를 검증합니다. (계정 존재 여부 추측 방지)
 */
export async function verifyDummy(password: string): Promise<void> {
  dummyHash ??= hashPassword('dummy-password-for-timing-1234');
  await verifyPassword(await dummyHash, password);
}
