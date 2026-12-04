import { useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { formatPhoneInput, isValidPhone, normalizePhone, type PublicEvent } from '@sq/shared';
import { useOnline } from '../components/OnlineStatus';
import { ConsentBox } from '../public/ConsentBox';
import { PublicHeader } from '../public/PublicHeader';
import { backgroundStyle } from '../public/background';
import { LoadFallback } from '../public/StatusScreens';
import { CLOSED_REASON_TEXT, usePublicEvent } from '../public/usePublicEvent';
import { useRegister } from '../public/useRegister';

/** /register?e={공개ID} — QR코드로 접속하는 모바일 등록 */
export function RegisterPage() {
  const [params] = useSearchParams();
  const { state, status, conn } = usePublicEvent(params.get('e'));
  if (state.kind !== 'ready') return <LoadFallback state={state} />;
  return <MobileRegister event={state.event} status={status} conn={conn} />;
}

function MobileRegister({
  event,
  status,
  conn,
}: {
  event: PublicEvent;
  status: ReturnType<typeof usePublicEvent>['status'];
  conn: ReturnType<typeof usePublicEvent>['conn'];
}) {
  const online = useOnline();
  const navigate = useNavigate();
  const [phone, setPhone] = useState('');
  const [touched, setTouched] = useState(false);
  const [consent, setConsent] = useState(false);
  const { state: submit, submit: send, reset } = useRegister(event.publicId, 'MOBILE');

  const digits = normalizePhone(phone);
  const valid = isValidPhone(digits);
  const busy = submit.kind === 'submitting' || submit.kind === 'checking';
  const registrationOpen = status?.registrationOpen ?? event.status === 'ACTIVE';
  const canSubmit = valid && consent && online && registrationOpen && !busy;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (!canSubmit) return;
    const result = await send(digits, event.consentVersion);
    if (result?.queueToken) {
      // 뒤로 가기로 등록 화면에 돌아오지 않도록 replace
      navigate(`/q/${result.queueToken}`, {
        replace: true,
        state: { ticketNumber: result.ticketNumber },
      });
    }
  }

  return (
    <main
      className="mx-auto flex min-h-screen max-w-md flex-col gap-4 px-4 py-6"
      style={backgroundStyle(event.backgroundUrl)}
    >
      <PublicHeader event={event} status={status} conn={conn} />

      {!online && (
        <p className="rounded-xl bg-red-50 px-4 py-3 text-red-700" role="alert">
          <span aria-hidden>⚠ </span>인터넷 연결이 끊겼습니다. 연결 후 다시 시도해 주세요.
        </p>
      )}
      {online && !registrationOpen && status?.closedReason && (
        <p className="rounded-xl bg-amber-50 px-4 py-3 text-amber-800" role="alert">
          <span aria-hidden>⏸ </span>
          {CLOSED_REASON_TEXT[status.closedReason]}
        </p>
      )}
      {event.noticeText && (
        <p className="rounded-xl bg-white px-4 py-3 text-sm text-slate-600 ring-1 ring-slate-200">
          {event.noticeText}
        </p>
      )}

      <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
        <div>
          <label htmlFor="phone" className="mb-1 block font-medium text-slate-700">
            휴대전화 번호
          </label>
          <input
            id="phone"
            type="tel"
            inputMode="numeric"
            autoComplete="tel-national"
            placeholder="010-0000-0000"
            value={formatPhoneInput(phone)}
            onChange={(e) => {
              if (submit.kind === 'error') reset();
              setPhone(normalizePhone(e.target.value).slice(0, 11));
            }}
            onBlur={() => setTouched(true)}
            className="w-full rounded-xl border border-slate-300 bg-white px-4 py-4 text-2xl tracking-wide tabular-nums focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/30"
            aria-invalid={touched && !valid}
          />
          {touched && digits.length > 0 && !valid && (
            <p className="mt-1 text-sm text-red-600" role="alert">
              010으로 시작하는 휴대전화 번호 11자리를 입력해 주세요.
            </p>
          )}
        </div>

        <ConsentBox text={event.consentText} checked={consent} onChange={setConsent} />

        {submit.kind === 'error' && (
          <p className="rounded-xl bg-red-50 px-4 py-3 text-red-700" role="alert">
            <span aria-hidden>⚠ </span>
            {submit.code === 'DUPLICATE_ACTIVE'
              ? '이미 대기 중인 번호입니다. 카카오톡 또는 문자로 받은 링크에서 대기 현황을 확인해 주세요.'
              : submit.message}
          </p>
        )}

        <button
          type="submit"
          disabled={!canSubmit}
          className="h-16 rounded-xl bg-brand text-xl font-bold text-white disabled:cursor-not-allowed disabled:opacity-40"
        >
          {submit.kind === 'submitting'
            ? '등록 중…'
            : submit.kind === 'checking'
              ? '등록 결과 확인 중…'
              : '대기 등록'}
        </button>
      </form>
    </main>
  );
}
