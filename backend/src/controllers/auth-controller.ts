import type { Request, Response } from 'express';
import { loginRequestSchema, type AdminMe } from '@sq/shared';
import { AppError } from '../lib/errors.js';
import { hashIp, randomToken } from '../lib/crypto.js';
import { sendOk } from '../lib/http.js';
import type { AuditLogRepository } from '../repositories/audit-log-repository.js';
import type { AuthService } from '../services/auth-service.js';

function promisify(fn: (cb: (err?: unknown) => void) => void): Promise<void> {
  return new Promise((resolve, reject) => fn((err) => (err ? reject(err) : resolve())));
}

export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly audit: AuditLogRepository,
    private readonly ipHashSecret: string,
    private readonly cookieName: string,
  ) {}

  login = async (req: Request, res: Response): Promise<void> => {
    const parsed = loginRequestSchema.safeParse(req.body);
    if (!parsed.success)
      throw new AppError('VALIDATION_ERROR', '아이디와 비밀번호를 입력해 주세요.');

    const ipHash = hashIp(req.ip, this.ipHashSecret);
    const admin = await this.auth.login(parsed.data.username, parsed.data.password, ipHash);

    // 세션 고정 공격 방지: 로그인 성공 시 세션 ID를 새로 발급
    await promisify((cb) => req.session.regenerate(cb));
    req.session.adminUserId = admin.id;
    req.session.csrfToken = randomToken(32);
    req.session.authenticatedAt = Date.now();
    req.session.ipHash = ipHash;
    req.session.userAgent = req.get('user-agent') ?? null;
    await promisify((cb) => req.session.save(cb));

    const me: AdminMe = { ...admin, csrfToken: req.session.csrfToken };
    sendOk(res, me);
  };

  logout = async (req: Request, res: Response): Promise<void> => {
    const adminUserId = req.admin?.id ?? null;
    await this.audit.write({
      adminUserId,
      action: 'LOGOUT',
      ipHash: hashIp(req.ip, this.ipHashSecret),
    });
    await promisify((cb) => req.session.destroy(cb));
    res.clearCookie(this.cookieName, { path: '/' });
    sendOk(res, {});
  };

  me = (req: Request, res: Response): void => {
    if (!req.admin || !req.session.csrfToken) throw new AppError('UNAUTHENTICATED');
    const me: AdminMe = { ...req.admin, csrfToken: req.session.csrfToken };
    sendOk(res, me);
  };
}
