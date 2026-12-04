import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { AdminUserView } from '@sq/shared';
import { api, ApiError } from '../../../api/client';
import { useAuth } from '../../../auth/AuthContext';
import { btn, Modal } from '../../../components/Modal';
import { Field, formatKst, input, Section, type Notice } from './common';

const ROLE = { SUPER_ADMIN: '최고관리자', OPERATOR: '운영 담당자' } as const;

export function AccountsTab({ notify }: { notify: (n: Notice) => void }) {
  const { me } = useAuth();
  const [users, setUsers] = useState<AdminUserView[]>([]);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    username: '',
    displayName: '',
    role: 'OPERATOR' as 'OPERATOR' | 'SUPER_ADMIN',
    password: '',
  });
  const [pwTarget, setPwTarget] = useState<AdminUserView | null>(null);
  const [newPw, setNewPw] = useState('');

  const load = useCallback(async () => {
    try {
      setUsers(await api<AdminUserView[]>('/api/admin/settings/users'));
    } catch (err) {
      notify({
        tone: 'error',
        text: err instanceof ApiError ? err.message : '계정 목록을 불러오지 못했습니다.',
      });
    }
  }, [notify]);
  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  async function run(fn: () => Promise<unknown>, ok: string) {
    setBusy(true);
    try {
      await fn();
      notify({ tone: 'ok', text: ok });
      await load();
      return true;
    } catch (err) {
      notify({
        tone: 'error',
        text: err instanceof ApiError ? err.message : '처리하지 못했습니다.',
      });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function create(e: FormEvent) {
    e.preventDefault();
    const ok = await run(
      () => api('/api/admin/settings/users', { method: 'POST', body: form }),
      `${form.username} 계정을 만들었습니다.`,
    );
    if (ok) setForm({ username: '', displayName: '', role: 'OPERATOR', password: '' });
  }

  return (
    <div className="flex flex-col gap-4">
      <Section title="관리자 계정">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left">
            <thead className="border-b border-slate-200 text-sm text-slate-500">
              <tr>
                <th className="py-2 pr-3">아이디</th>
                <th className="py-2 pr-3">이름</th>
                <th className="py-2 pr-3">권한</th>
                <th className="py-2 pr-3">상태</th>
                <th className="py-2 pr-3">마지막 로그인</th>
                <th className="py-2">관리</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => {
                const self = u.id === me?.id;
                return (
                  <tr key={u.id} className="border-b border-slate-100">
                    <td className="py-3 pr-3 font-medium">
                      {u.username}
                      {self && <span className="ml-1 text-xs text-slate-400">(나)</span>}
                    </td>
                    <td className="py-3 pr-3">{u.displayName}</td>
                    <td className="py-3 pr-3">
                      <select
                        aria-label={`${u.username} 권한`}
                        className="rounded-lg border border-slate-300 px-2 py-1.5"
                        value={u.role}
                        disabled={busy || self}
                        onChange={(e) =>
                          void run(
                            () =>
                              api(`/api/admin/settings/users/${u.id}`, {
                                method: 'PATCH',
                                body: { role: e.target.value },
                              }),
                            '권한을 바꿨습니다.',
                          )
                        }
                      >
                        <option value="OPERATOR">{ROLE.OPERATOR}</option>
                        <option value="SUPER_ADMIN">{ROLE.SUPER_ADMIN}</option>
                      </select>
                    </td>
                    <td className="py-3 pr-3 text-sm">
                      {!u.isActive ? (
                        <span className="text-slate-500">○ 비활성</span>
                      ) : u.lockedUntil ? (
                        <span className="text-amber-700">⏸ 잠김</span>
                      ) : (
                        <span className="text-emerald-700">● 사용 중</span>
                      )}
                    </td>
                    <td className="py-3 pr-3 text-sm tabular-nums">{formatKst(u.lastLoginAt)}</td>
                    <td className="py-3">
                      <div className="flex gap-2">
                        <button
                          className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                          disabled={busy}
                          onClick={() => setPwTarget(u)}
                        >
                          비밀번호 재설정
                        </button>
                        {!self && (
                          <button
                            className={`rounded-lg border px-3 py-1.5 text-sm ${u.isActive ? 'border-red-300 text-red-700' : 'border-slate-300'}`}
                            disabled={busy}
                            onClick={() =>
                              void run(
                                () =>
                                  api(`/api/admin/settings/users/${u.id}`, {
                                    method: 'PATCH',
                                    body: { isActive: !u.isActive },
                                  }),
                                u.isActive
                                  ? '비활성화했습니다. 해당 계정의 로그인이 끊겼습니다.'
                                  : '다시 사용하도록 했습니다.',
                              )
                            }
                          >
                            {u.isActive ? '비활성화' : '다시 사용'}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Section>

      <Section
        title="계정 추가"
        desc="비밀번호: 10자 이상, 영문과 숫자 포함. 처음 로그인 후 바꾸도록 안내해 주세요."
      >
        <form onSubmit={create} className="grid gap-3 md:grid-cols-5 md:items-end">
          <Field id="nu-id" label="아이디">
            <input
              id="nu-id"
              className={input}
              value={form.username}
              autoComplete="off"
              onChange={(e) => setForm({ ...form, username: e.target.value })}
              required
            />
          </Field>
          <Field id="nu-name" label="이름">
            <input
              id="nu-name"
              className={input}
              value={form.displayName}
              onChange={(e) => setForm({ ...form, displayName: e.target.value })}
            />
          </Field>
          <Field id="nu-role" label="권한">
            <select
              id="nu-role"
              className={input}
              value={form.role}
              onChange={(e) =>
                setForm({ ...form, role: e.target.value as 'OPERATOR' | 'SUPER_ADMIN' })
              }
            >
              <option value="OPERATOR">{ROLE.OPERATOR}</option>
              <option value="SUPER_ADMIN">{ROLE.SUPER_ADMIN}</option>
            </select>
          </Field>
          <Field id="nu-pw" label="초기 비밀번호">
            <input
              id="nu-pw"
              type="password"
              autoComplete="new-password"
              className={input}
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
              required
            />
          </Field>
          <button type="submit" className={`${btn.base} ${btn.primary}`} disabled={busy}>
            추가
          </button>
        </form>
      </Section>

      {pwTarget && (
        <Modal
          title={`${pwTarget.username} 비밀번호 재설정`}
          onClose={() => setPwTarget(null)}
          footer={
            <>
              <button className={`${btn.base} ${btn.outline}`} onClick={() => setPwTarget(null)}>
                닫기
              </button>
              <button
                className={`${btn.base} ${btn.primary}`}
                disabled={busy || newPw.length < 10}
                onClick={async () => {
                  const ok = await run(
                    () =>
                      api(`/api/admin/settings/users/${pwTarget.id}/password`, {
                        method: 'POST',
                        body: { password: newPw },
                      }),
                    '비밀번호를 바꿨습니다. 해당 계정의 기존 로그인은 끊겼습니다.',
                  );
                  setNewPw('');
                  if (ok) setPwTarget(null);
                }}
              >
                변경
              </button>
            </>
          }
        >
          <p className="mb-3 text-sm">기존 로그인은 모두 끊기고 잠금도 풀립니다.</p>
          <input
            aria-label="새 비밀번호"
            type="password"
            autoComplete="new-password"
            className={input}
            value={newPw}
            onChange={(e) => setNewPw(e.target.value)}
            placeholder="10자 이상, 영문+숫자"
          />
        </Modal>
      )}
    </div>
  );
}
