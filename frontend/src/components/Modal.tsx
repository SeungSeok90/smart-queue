import { useEffect, useId, useRef, type ReactNode } from 'react';

/** 확인창·입력창 공용 모달 (Esc로 닫기) */
export function Modal({
  title,
  onClose,
  children,
  footer,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer: ReactNode;
}) {
  const titleId = useId();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    ref.current?.querySelector<HTMLElement>('input, select, textarea, button')?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 px-4"
      onClick={onClose}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id={titleId} className="mb-4 text-xl font-bold">
          {title}
        </h2>
        <div className="mb-6 text-slate-700">{children}</div>
        <div className="flex justify-end gap-2">{footer}</div>
      </div>
    </div>
  );
}

export const btn = {
  base: 'rounded-xl px-5 py-3 text-base font-semibold disabled:cursor-not-allowed disabled:opacity-40',
  primary: 'bg-brand text-white',
  green: 'bg-emerald-600 text-white',
  amber: 'bg-amber-500 text-white',
  gray: 'bg-slate-600 text-white',
  red: 'bg-red-600 text-white',
  outline: 'border border-slate-300 bg-white text-slate-700',
};
