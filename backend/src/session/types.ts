import type { AdminRole } from '@sq/shared';

declare module 'express-session' {
  interface SessionData {
    adminUserId: number;
    csrfToken: string;
    /** 로그인 시각(ms). 비밀번호 변경 이전 세션 무효화에 사용 */
    authenticatedAt: number;
    ipHash: string | null;
    userAgent: string | null;
  }
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      admin?: {
        id: number;
        username: string;
        displayName: string;
        role: AdminRole;
      };
    }
  }
}

export {};
