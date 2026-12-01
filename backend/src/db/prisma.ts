import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient } from '../generated/prisma/client.js';

export type Db = PrismaClient;

/** MySQL 연결 (Prisma 7 + mariadb 드라이버 어댑터) */
export function createPrisma(databaseUrl: string, connectionLimit: number): Db {
  const url = new URL(databaseUrl);
  const adapter = new PrismaMariaDb({
    host: url.hostname,
    port: url.port ? Number(url.port) : 3306,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: url.pathname.replace(/^\//, ''),
    connectionLimit,
    // MySQL 8 기본 인증(caching_sha2_password)에서 TLS 없이 접속하는 내부망 환경용
    allowPublicKeyRetrieval: true,
  });
  return new PrismaClient({ adapter });
}
