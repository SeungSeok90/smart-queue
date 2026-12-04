import type { ReactNode } from 'react';

/** 한국 시간 기준 datetime-local 값 ↔ ISO */
export function isoToLocal(iso: string): string {
  return new Date(new Date(iso).getTime() + 9 * 3_600_000).toISOString().slice(0, 16);
}
export function localToIso(v: string): string {
  const [d, t] = v.split('T') as [string, string];
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  const [h, mi] = t.split(':').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1, day, h - 9, mi)).toISOString();
}

const kst = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  month: 'long',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
export const formatKst = (iso: string | null) => (iso ? kst.format(new Date(iso)) : '–');

export function Section({
  title,
  desc,
  children,
}: {
  title: string;
  desc?: string;
  children: ReactNode;
}) {
  return (
    <section className="rounded-2xl bg-white p-5 ring-1 ring-slate-200">
      <h2 className="text-lg font-bold">{title}</h2>
      {desc && <p className="mb-3 text-sm text-slate-500">{desc}</p>}
      <div className={desc ? '' : 'mt-3'}>{children}</div>
    </section>
  );
}

export function Field({
  label,
  hint,
  children,
  id,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
  id: string;
}) {
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1 block text-sm font-medium text-slate-700">
        {label}
      </label>
      {children}
      {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

export const input =
  'w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-base focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/30 disabled:bg-slate-100';

export function Toggle({
  id,
  label,
  checked,
  onChange,
  disabled,
}: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label htmlFor={id} className="flex cursor-pointer items-center gap-3 py-1">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="h-5 w-5 accent-brand"
      />
      <span>{label}</span>
    </label>
  );
}

export type Notice = { tone: 'ok' | 'error'; text: string } | null;

export function NoticeBar({ notice }: { notice: Notice }) {
  if (!notice) return null;
  return (
    <p
      className={`rounded-xl px-4 py-2 font-medium ${notice.tone === 'ok' ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-700'}`}
      role={notice.tone === 'ok' ? 'status' : 'alert'}
    >
      {notice.tone === 'ok' ? '✔ ' : '⚠ '}
      {notice.text}
    </p>
  );
}

export const STATUS_VIEW = {
  DRAFT: { label: '준비 중', cls: 'bg-slate-100 text-slate-700', icon: '○' },
  ACTIVE: { label: '운영 중', cls: 'bg-emerald-100 text-emerald-800', icon: '●' },
  CLOSED: { label: '종료', cls: 'bg-slate-200 text-slate-600', icon: '■' },
} as const;
