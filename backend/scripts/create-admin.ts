/**
 * 관리자 계정 생성 명령어
 *
 *   npm run admin:create -- --username admin --name "운영 책임자" --role SUPER_ADMIN
 *
 * 비밀번호는 화면에 표시되지 않는 입력으로 두 번 받습니다.
 * 자동화가 필요한 경우 --password-stdin 옵션으로 표준입력에서 한 줄을 읽습니다.
 * (고정된 초기 비밀번호는 소스코드에 두지 않습니다.)
 */
import '../src/config/load-dotenv.js';
import { parseArgs } from 'node:util';
import { ADMIN_ROLES, adminPasswordSchema, adminUsernameSchema, type AdminRole } from '@sq/shared';
import { createPrisma } from '../src/db/prisma.js';
import { hashPassword } from '../src/lib/password.js';

function readHidden(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    if (!stdin.isTTY) {
      reject(new Error('터미널에서 실행하거나 --password-stdin 옵션을 사용하십시오.'));
      return;
    }
    process.stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const onData = (ch: string) => {
      if (ch === '\r' || ch === '\n' || ch === '\u0004') {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.off('data', onData);
        process.stdout.write('\n');
        resolve(value);
      } else if (ch === '\u0003') {
        process.stdout.write('\n');
        process.exit(130);
      } else if (ch === '\u007f' || ch === '\b') {
        value = value.slice(0, -1);
      } else {
        value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

async function readLineFromStdin(): Promise<string> {
  let data = '';
  for await (const chunk of process.stdin) data += String(chunk);
  return data.split(/\r?\n/)[0] ?? '';
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      username: { type: 'string' },
      name: { type: 'string' },
      role: { type: 'string', default: 'OPERATOR' },
      'password-stdin': { type: 'boolean', default: false },
    },
  });

  const username = adminUsernameSchema.parse(values.username ?? '');
  const displayName = (values.name ?? username).trim().slice(0, 50);
  const role = values.role as AdminRole;
  if (!ADMIN_ROLES.includes(role)) {
    throw new Error(`--role 은 ${ADMIN_ROLES.join(' 또는 ')} 이어야 합니다.`);
  }

  let password: string;
  if (values['password-stdin']) {
    password = await readLineFromStdin();
  } else {
    password = await readHidden('비밀번호: ');
    const confirm = await readHidden('비밀번호 확인: ');
    if (password !== confirm) throw new Error('비밀번호가 일치하지 않습니다.');
  }
  const pw = adminPasswordSchema.safeParse(password);
  if (!pw.success) throw new Error(pw.error.issues.map((i) => i.message).join(' '));

  const url = process.env['DATABASE_URL'];
  if (!url) throw new Error('DATABASE_URL 환경변수가 없습니다.');
  const db = createPrisma(url, 1);
  try {
    const exists = await db.adminUser.findUnique({ where: { username } });
    if (exists) throw new Error(`이미 존재하는 아이디입니다: ${username}`);
    const user = await db.adminUser.create({
      data: { username, displayName, role, passwordHash: await hashPassword(pw.data) },
    });
    await db.auditLog.create({
      data: {
        adminUserId: null,
        action: 'ADMIN_CREATED',
        targetType: 'admin_user',
        targetId: String(user.id),
        detail: { role, via: 'cli' },
      },
    });
    console.log(`관리자 계정을 만들었습니다: ${username} (${role})`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((err: unknown) => {
  if (err && typeof err === 'object' && 'issues' in err) {
    console.error(
      '입력 오류:',
      (err as { issues: { message: string }[] }).issues.map((i) => i.message).join(' '),
    );
  } else {
    console.error('오류:', err instanceof Error ? err.message : err);
  }
  process.exit(1);
});
