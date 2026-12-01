import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { AdminMe } from '@sq/shared';
import { api, ApiError, setCsrfToken } from '../api/client';

type Status = 'loading' | 'authenticated' | 'anonymous';

interface AuthState {
  status: Status;
  me: AdminMe | null;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [me, setMe] = useState<AdminMe | null>(null);

  const apply = useCallback((value: AdminMe | null) => {
    setMe(value);
    setCsrfToken(value?.csrfToken ?? null);
    setStatus(value ? 'authenticated' : 'anonymous');
  }, []);

  useEffect(() => {
    api<AdminMe>('/api/auth/me')
      .then(apply)
      .catch(() => apply(null));
  }, [apply]);

  const login = useCallback(
    async (username: string, password: string) => {
      apply(
        await api<AdminMe>('/api/auth/login', { method: 'POST', body: { username, password } }),
      );
    },
    [apply],
  );

  const logout = useCallback(async () => {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch (err) {
      // 이미 만료된 세션이면 그대로 로그아웃 처리
      if (!(err instanceof ApiError) || err.status !== 401) throw err;
    }
    apply(null);
  }, [apply]);

  const value = useMemo(() => ({ status, me, login, logout }), [status, me, login, logout]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('AuthProvider가 필요합니다.');
  return ctx;
}
