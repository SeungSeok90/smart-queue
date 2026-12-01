import { useLocation } from 'react-router-dom';

/**
 * /queue/:token — 개인 대기 현황
 * Phase 3: 등록 직후 대기번호만 표시합니다.
 * Phase 5에서 토큰으로 실시간 대기 현황(앞 인원, 예상 시간, 취소 등)을 조회하도록 구현합니다.
 */
export function QueuePage() {
  const location = useLocation();
  const ticketNumber = (location.state as { ticketNumber?: number } | null)?.ticketNumber;

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-5 px-4 text-center">
      {ticketNumber ? (
        <>
          <p className="text-xl font-semibold text-emerald-700">
            <span aria-hidden>✔ </span>대기 등록이 완료되었습니다
          </p>
          <div className="w-full rounded-3xl bg-white px-8 py-8 ring-1 ring-slate-200">
            <p className="text-lg text-slate-500">나의 대기번호</p>
            <p className="text-8xl font-bold tabular-nums text-brand">{ticketNumber}</p>
          </div>
          <p className="text-slate-600">순서가 되면 카카오톡 또는 문자로 알려드립니다.</p>
        </>
      ) : (
        <p className="text-slate-600">대기 현황 화면은 준비 중입니다.</p>
      )}
      <p className="text-sm text-slate-400">이 화면의 주소를 다른 사람과 공유하지 마세요.</p>
    </main>
  );
}
