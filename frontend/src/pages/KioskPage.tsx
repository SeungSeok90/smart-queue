import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { formatPhoneInput, isValidPhone, PHONE_MAX_DIGITS, type PublicEvent } from '@sq/shared';
import { useOnline } from '../components/OnlineStatus';
import { ConsentBox } from '../public/ConsentBox';
import { PublicHeader } from '../public/PublicHeader';
import { backgroundStyle } from '../public/background';
import { LoadFallback } from '../public/StatusScreens';
import { CLOSED_REASON_TEXT, usePublicEvent } from '../public/usePublicEvent';
import { useRegister } from '../public/useRegister';

const IDLE_RESET_MS = 60_000; // 입력 중 1분간 조작이 없으면 초기화
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'clear', '0', 'back'] as const;

/** /kiosk?e={공개ID} — 현장 공용 태블릿 등록 */
export function KioskPage() {
  const [params] = useSearchParams();
  const publicId = params.get('e');
  const { state, status, refreshStatus, conn } = usePublicEvent(publicId);
  if (state.kind !== 'ready') return <LoadFallback state={state} />;
  return <Kiosk event={state.event} status={status} conn={conn} refreshStatus={refreshStatus} />;
}

function Kiosk({
  event,
  status,
  conn,
  refreshStatus,
}: {
  event: PublicEvent;
  status: ReturnType<typeof usePublicEvent>['status'];
  conn: ReturnType<typeof usePublicEvent>['conn'];
  refreshStatus: () => Promise<void>;
}) {
  const online = useOnline();
  const [digits, setDigits] = useState('');
  const [consent, setConsent] = useState(false);
  const { state: submit, submit: send, reset } = useRegister(event.publicId, 'KIOSK');
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** 이전 방문자 정보를 모두 지우고 첫 화면으로 */
  const resetAll = useCallback(() => {
    setDigits('');
    setConsent(false);
    reset();
  }, [reset]);

  // 입력 중 일정 시간 조작이 없으면 초기화 (개인정보 잔류 방지)
  const touch = useCallback(() => {
    if (idleTimer.current) clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(resetAll, IDLE_RESET_MS);
  }, [resetAll]);
  useEffect(
    () => () => {
      if (idleTimer.current) clearTimeout(idleTimer.current);
    },
    [],
  );

  const busy = submit.kind === 'submitting' || submit.kind === 'checking';
  const done = submit.kind === 'done';

  const press = useCallback(
    (key: (typeof KEYS)[number]) => {
      if (busy || done) return;
      touch();
      if (submit.kind === 'error') reset();
      setDigits((d) => {
        if (key === 'clear') return '';
        if (key === 'back') return d.slice(0, -1);
        return d.length >= PHONE_MAX_DIGITS ? d : d + key;
      });
    },
    [busy, done, submit.kind, reset, touch],
  );

  // PC에서 실물 키보드 입력도 허용
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key as (typeof KEYS)[number]);
      else if (e.key === 'Backspace') press('back');
      else if (e.key === 'Escape') press('clear');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [press]);

  // 등록 완료 시 통계 갱신, 입력 초기화 타이머 해제
  useEffect(() => {
    if (!done) return;
    void refreshStatus();
    if (idleTimer.current) clearTimeout(idleTimer.current);
  }, [done, refreshStatus]);

  const registrationOpen = status?.registrationOpen ?? event.status === 'ACTIVE';
  const valid = isValidPhone(digits);
  const canSubmit = valid && consent && online && registrationOpen && !busy;

  async function onSubmit() {
    if (!canSubmit) return;
    touch();
    await send(digits, event.consentVersion);
  }

  if (done) {
    return (
      <KioskDone
        ticketNumber={submit.result.ticketNumber}
        seconds={Math.max(3, event.kioskResetSeconds)}
        onReset={resetAll}
      />
    );
  }

  return (
    <main
      className="mx-auto flex min-h-screen max-w-3xl flex-col gap-5 px-6 py-6"
      style={backgroundStyle(event.backgroundUrl)}
    >
      <PublicHeader event={event} status={status} conn={conn} large />

      {!online && (
        <p className="rounded-xl bg-red-50 px-4 py-3 text-xl text-red-700" role="alert">
          <span aria-hidden>⚠ </span>인터넷 연결이 끊겼습니다. 연결을 확인하는 중입니다.
        </p>
      )}
      {online && !registrationOpen && status?.closedReason && (
        <p className="rounded-xl bg-amber-50 px-4 py-3 text-xl text-amber-800" role="alert">
          <span aria-hidden>⏸ </span>
          {CLOSED_REASON_TEXT[status.closedReason]}
        </p>
      )}

      <section aria-label="휴대전화 번호 입력" className="flex flex-col gap-4">
        <div
          className={`rounded-2xl bg-white px-6 py-5 text-center text-5xl font-bold tracking-wider tabular-nums ring-2 ${
            digits.length > 0 && digits.length === PHONE_MAX_DIGITS && !valid
              ? 'ring-red-400'
              : 'ring-slate-200'
          }`}
          aria-live="polite"
          data-testid="phone-display"
        >
          {digits ? (
            formatPhoneInput(digits)
          ) : (
            <span className="text-slate-300">010-0000-0000</span>
          )}
        </div>
        {digits.length === PHONE_MAX_DIGITS && !valid && (
          <p className="text-center text-lg text-red-600" role="alert">
            010으로 시작하는 휴대전화 번호를 입력해 주세요.
          </p>
        )}

        <div className="grid grid-cols-3 gap-3">
          {KEYS.map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => press(k)}
              disabled={busy}
              className={`h-20 rounded-2xl text-3xl font-semibold ring-1 ring-slate-200 active:scale-95 disabled:opacity-50 ${
                k === 'clear' || k === 'back' ? 'bg-slate-100 text-xl text-slate-600' : 'bg-white'
              }`}
              aria-label={k === 'clear' ? '전체 삭제' : k === 'back' ? '한 자리 삭제' : k}
            >
              {k === 'clear' ? '전체삭제' : k === 'back' ? '⌫' : k}
            </button>
          ))}
        </div>
      </section>

      <ConsentBox
        text={event.consentText}
        checked={consent}
        onChange={(v) => {
          touch();
          setConsent(v);
        }}
        large
      />

      {submit.kind === 'error' && (
        <p className="rounded-xl bg-red-50 px-4 py-3 text-xl text-red-700" role="alert">
          <span aria-hidden>⚠ </span>
          {submit.code === 'DUPLICATE_ACTIVE'
            ? '이미 대기 중인 번호입니다. 담당자에게 문의해 주세요.'
            : submit.message}
        </p>
      )}

      <button
        type="button"
        onClick={onSubmit}
        disabled={!canSubmit}
        className="h-20 rounded-2xl bg-brand text-3xl font-bold text-white shadow-sm disabled:cursor-not-allowed disabled:opacity-40"
      >
        {submit.kind === 'submitting'
          ? '등록 중…'
          : submit.kind === 'checking'
            ? '등록 결과 확인 중…'
            : '대기 등록'}
      </button>
    </main>
  );
}

/** 등록 완료 화면: 설정된 시간만큼 보여준 뒤 첫 화면으로 돌아갑니다. */
function KioskDone({
  ticketNumber,
  seconds,
  onReset,
}: {
  ticketNumber: number;
  seconds: number;
  onReset: () => void;
}) {
  const [left, setLeft] = useState(seconds);
  useEffect(() => {
    const tick = setInterval(() => setLeft((c) => Math.max(0, c - 1)), 1000);
    const timer = setTimeout(onReset, seconds * 1000);
    return () => {
      clearInterval(tick);
      clearTimeout(timer);
    };
  }, [seconds, onReset]);

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-6 px-8 text-center">
      <p className="text-3xl font-semibold text-emerald-700">
        <span aria-hidden>✔ </span>대기 등록이 완료되었습니다
      </p>
      <div className="rounded-3xl bg-white px-16 py-10 shadow-sm ring-1 ring-slate-200">
        <p className="text-2xl text-slate-500">대기번호</p>
        <p className="text-9xl font-bold tabular-nums text-brand" data-testid="ticket-number">
          {ticketNumber}
        </p>
      </div>
      <p className="text-2xl text-slate-600">순서가 되면 카카오톡 또는 문자로 알려드립니다.</p>
      <p className="text-lg text-slate-400" aria-live="polite">
        {left}초 후 처음 화면으로 돌아갑니다
      </p>
      <button
        type="button"
        onClick={onReset}
        className="rounded-xl border border-slate-300 px-8 py-4 text-xl text-slate-600"
      >
        처음 화면으로
      </button>
    </main>
  );
}
