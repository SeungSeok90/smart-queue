import { z } from 'zod';

export const ADMIN_ROLES = ['SUPER_ADMIN', 'OPERATOR'] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

export const loginRequestSchema = z.object({
  username: z.string().trim().min(1).max(50),
  password: z.string().min(1).max(200),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export interface AdminMe {
  id: number;
  username: string;
  displayName: string;
  role: AdminRole;
  csrfToken: string;
}

/** 관리자 비밀번호 정책 (계정 생성·변경 시) */
export const adminPasswordSchema = z
  .string()
  .min(10, '비밀번호는 10자 이상이어야 합니다.')
  .max(200)
  .refine((v) => /[A-Za-z]/.test(v) && /\d/.test(v), '영문과 숫자를 모두 포함해야 합니다.');

export const adminUsernameSchema = z
  .string()
  .trim()
  .min(3)
  .max(50)
  .regex(/^[a-zA-Z0-9._-]+$/, '아이디는 영문, 숫자, . _ - 만 사용할 수 있습니다.');
