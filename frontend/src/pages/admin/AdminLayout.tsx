import { useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from '../../auth/AuthContext';
import { OnlineBadge } from '../../components/OnlineStatus';

const ROLE_LABEL = { SUPER_ADMIN: '최고관리자', OPERATOR: '운영 담당자' } as const;

export function AdminLayout() {
  const { me, logout } = useAuth();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);

  async function onLogout() {
    setBusy(true);
    try {
      await logout();
      navigate('/admin/login', { replace: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen">
      <header className="flex items-center justify-between border-b border-slate-200 bg-white px-6 py-3">
        <div className="flex items-center gap-3">
          <span className="text-lg font-bold">Smart Queue</span>
          <OnlineBadge />
          <nav className="ml-4 flex gap-1" aria-label="관리자 메뉴">
            {(
              [
                ['/admin/dashboard', '운영 대시보드'],
                ['/admin/messages', '메시지 내역'],
                ...(me?.role === 'SUPER_ADMIN' ? ([['/admin/settings', '설정']] as const) : []),
              ] as const
            ).map(([to, label]) => (
              <NavLink
                key={to}
                to={to}
                className={({ isActive }) =>
                  `rounded-lg px-3 py-2 text-sm font-medium ${isActive ? 'bg-brand text-white' : 'text-slate-600 hover:bg-slate-100'}`
                }
              >
                {label}
              </NavLink>
            ))}
          </nav>
        </div>
        <div className="flex items-center gap-3 text-sm">
          {me && (
            <span className="text-slate-600">
              {me.displayName} · {ROLE_LABEL[me.role]}
            </span>
          )}
          <button
            type="button"
            onClick={onLogout}
            disabled={busy}
            className="rounded-lg border border-slate-300 px-3 py-2 font-medium hover:bg-slate-50 disabled:opacity-50"
          >
            로그아웃
          </button>
        </div>
      </header>
      <main className="mx-auto max-w-7xl p-4 md:p-6">
        <Outlet />
      </main>
    </div>
  );
}
