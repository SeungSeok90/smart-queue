import { useId, useState } from 'react';

export function ConsentBox({
  text,
  checked,
  onChange,
  large = false,
}: {
  text: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  large?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="rounded-xl bg-white p-4 ring-1 ring-slate-200">
      <div className="flex items-center justify-between gap-3">
        <label
          htmlFor={id}
          className={`flex flex-1 cursor-pointer items-center gap-3 ${large ? 'text-xl' : 'text-base'}`}
        >
          <input
            id={id}
            type="checkbox"
            checked={checked}
            onChange={(e) => onChange(e.target.checked)}
            className={`${large ? 'h-8 w-8' : 'h-6 w-6'} shrink-0 accent-brand`}
          />
          <span>
            <strong className="text-red-600">[필수]</strong> 개인정보 수집·이용에 동의합니다
          </span>
        </label>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className={`shrink-0 rounded-lg px-3 py-2 text-slate-600 underline ${large ? 'text-lg' : 'text-sm'}`}
          aria-expanded={open}
        >
          {open ? '닫기' : '내용 보기'}
        </button>
      </div>
      {open && (
        <p
          className={`mt-3 whitespace-pre-line rounded-lg bg-slate-50 p-3 text-slate-600 ${large ? 'text-base' : 'text-sm'}`}
        >
          {text || '동의서 내용이 등록되지 않았습니다. 담당자에게 문의해 주세요.'}
        </p>
      )}
    </div>
  );
}
