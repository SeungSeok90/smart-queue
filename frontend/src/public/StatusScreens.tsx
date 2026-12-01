import type { LoadState } from './usePublicEvent';

/** 행사 정보를 불러오는 중이거나 찾을 수 없을 때 */
export function LoadFallback({ state }: { state: Exclude<LoadState, { kind: 'ready' }> }) {
  const text =
    state.kind === 'loading'
      ? '불러오는 중…'
      : state.kind === 'not-found'
        ? '행사 정보를 찾을 수 없습니다. QR코드를 다시 스캔하거나 담당자에게 문의해 주세요.'
        : state.message;
  return (
    <main className="flex min-h-screen items-center justify-center px-6 text-center">
      <p className="text-lg text-slate-600" role={state.kind === 'loading' ? 'status' : 'alert'}>
        {state.kind !== 'loading' && <span aria-hidden>⚠ </span>}
        {text}
      </p>
    </main>
  );
}
