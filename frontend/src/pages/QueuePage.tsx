import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { PERSONAL_EVENT, QUEUE_TOKEN_PATTERN, type MyQueue, type MyQueueLive } from '@sq/shared';
import { api, ApiError } from '../api/client';
import { btn, Modal } from '../components/Modal';
import { ConnectionBadge } from '../realtime/ConnectionBadge';
import { useRealtime } from '../realtime/useRealtime';

const timeFmt = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

type Load =
  | { kind: 'loading' }
  | { kind: 'ready'; data: MyQueue }
  | { kind: 'error'; message: string; fatal: boolean };

/**
 * /queue/:token — 방문자 개인 대기현황
 * - 실시간 알림을 받으면 내 정보를 다시 조회 (여러 방문자가 동시에 요청하지 않도록 약간의 지연 분산)
 * - 실시간 연결이 끊기면 자동 재접속, 오래 끊기면 주기적 조회
 */
export function QueuePage() {
  const { token = '' } = useParams();
  const validToken = QUEUE_TOKEN_PATTERN.test(token);
  const [load, setLoad] = useState<Load>(
    validToken
      ? { kind: 'loading' }
      : { kind: 'error', message: '대기 정보를 찾을 수 없습니다.', fatal: true },
  );
  const [confirm, setConfirm] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchNow = useCallback(async () => {
    if (!validToken) return;
    try {
      const data = await api<MyQueue>(`/api/public/queue/${token}`);
      if (/^#[0-9A-Fa-f]{6}$/.test(data.event.primaryColor)) {
        document.documentElement.style.setProperty('--color-brand', data.event.primaryColor);
      }
      document.title = `대기번호 ${data.entry.ticketNumber} · ${data.event.boothName}`;
      setLoad({ kind: 'ready', data });
    } catch (err) {
      const e = err instanceof ApiError ? err : null;
      const fatal = e?.code === 'NOT_FOUND';
      setLoad((prev) =>
        prev.kind === 'ready' && !fatal
          ? prev // 일시적 오류는 마지막 정보를 유지 (연결 상태 배지로 안내)
          : { kind: 'error', message: e?.message ?? '대기 정보를 불러오지 못했습니다.', fatal },
      );
    }
  }, [token, validToken]);

  /** 알림이 몰릴 때 서버 부하를 줄이기 위해 0.3~1초 사이로 분산해 재조회 */
  const scheduleFetch = useCallback(() => {
    if (timer.current) return;
    timer.current = setTimeout(
      () => {
        timer.current = null;
        void fetchNow();
      },
      300 + Math.random() * 700,
    );
  }, [fetchNow]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const finished =
    load.kind === 'ready' &&
    (load.data.entry.status === 'COMPLETED' || load.data.entry.status === 'CANCELLED');
  const conn = useRealtime(
    validToken && !finished && !(load.kind === 'error' && load.fatal)
      ? { role: 'entry', token }
      : null,
    {
      onEvent: (name, data) => {
        if (name === PERSONAL_EVENT) {
          // 서버가 보내 준 내 정보를 그대로 반영 (다시 조회하지 않음)
          const live = data as MyQueueLive;
          setLoad((prev) =>
            prev.kind === 'ready'
              ? {
                  kind: 'ready',
                  data: {
                    ...prev.data,
                    entry: {
                      ...prev.data.entry,
                      status: live.status,
                      aheadCount: live.aheadCount,
                      estimatedWaitMinutes: live.estimatedWaitMinutes,
                      cancellable: live.cancellable,
                    },
                    now: live.now,
                  },
                }
              : prev,
          );
        } else if (name === 'queue:updated' || name === 'event:status_changed') {
          // 내 대기 건이 바뀜(완료·취소 등) 또는 행사 상태가 바뀜(운영 종료로 일괄 취소, 등록 일시 중지 등)
          // → 최신 정보 조회 (드문 관리자 작업이며, 조회 시점은 분산됨)
          scheduleFetch();
        }
        // 그 밖의 공개 알림(새 등록 등)은 내 순서와 무관하므로 무시
      },
      onResync: () => void fetchNow(),
    },
  );

  async function onCancel() {
    setCancelling(true);
    setCancelError(null);
    try {
      const data = await api<MyQueue>(`/api/public/queue/${token}/cancel`, { method: 'POST' });
      setLoad({ kind: 'ready', data });
      setConfirm(false);
    } catch (err) {
      setCancelError(
        err instanceof ApiError ? err.message : '취소하지 못했습니다. 다시 시도해 주세요.',
      );
      void fetchNow();
    } finally {
      setCancelling(false);
    }
  }

  if (load.kind !== 'ready') {
    return (
      <main className="mx-auto flex min-h-screen max-w-md items-center justify-center px-6 text-center">
        <p className="text-lg text-slate-600" role={load.kind === 'loading' ? 'status' : 'alert'}>
          {load.kind === 'loading' ? (
            '불러오는 중…'
          ) : (
            <>
              <span aria-hidden>⚠ </span>
              {load.message}
              {load.fatal && (
                <span className="mt-2 block text-sm text-slate-500">
                  카카오톡 또는 문자로 받은 링크를 다시 확인해 주세요.
                </span>
              )}
            </>
          )}
        </p>
      </main>
    );
  }

  const { event, entry, now } = load.data;
  const called = entry.status === 'CALLED';

  return (
    <main
      className={`mx-auto flex min-h-screen max-w-md flex-col gap-4 px-4 py-6 ${called ? 'bg-amber-50' : ''}`}
    >
      <header className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          {event.logoUrl && (
            <img
              src={event.logoUrl}
              alt=""
              className="h-10 w-auto max-w-24 shrink-0 object-contain"
            />
          )}
          <div className="min-w-0">
            <p className="text-sm text-slate-500">{event.name}</p>
            <h1 className="text-xl font-bold">{event.boothName}</h1>
          </div>
        </div>
        {!finished && <ConnectionBadge state={conn} />}
      </header>

      <section
        className={`rounded-3xl px-6 py-6 text-center ring-1 ${called ? 'bg-amber-400 text-slate-900 ring-amber-500' : 'bg-white ring-slate-200'}`}
        aria-live="polite"
      >
        <p className="text-base font-medium">나의 대기번호</p>
        <p
          className={`text-8xl font-bold tabular-nums ${called ? '' : finished ? 'text-slate-400' : 'text-brand'}`}
          data-testid="my-ticket"
        >
          {entry.ticketNumber}
        </p>
        <p className="mt-2 text-xl font-bold" data-testid="my-status">
          {STATUS_VIEW[entry.status]}
        </p>
        {called && <p className="mt-2 text-lg font-semibold">지금 부스로 와 주세요!</p>}
        {entry.status === 'CANCELLED' && entry.cancelReason && (
          <p className="mt-1 text-sm text-slate-500">{CANCEL_REASON[entry.cancelReason]}</p>
        )}
      </section>

      {entry.status === 'WAITING' && (
        <dl className="grid grid-cols-2 gap-3">
          <Stat label="내 앞 대기" value={`${entry.aheadCount ?? 0}명`} testId="ahead" />
          <Stat
            label="예상 대기시간"
            value={`약 ${entry.estimatedWaitMinutes ?? 0}분`}
            hint="예상치이며 실제와 다를 수 있습니다"
          />
        </dl>
      )}

      {!finished && (
        <dl className="grid grid-cols-2 gap-3">
          <Stat
            label="현재 호출 번호"
            value={now.callingTicket ? `${now.callingTicket}번` : '–'}
            small
          />
          <Stat
            label="현재 이용 번호"
            value={now.inProgressTicket ? `${now.inProgressTicket}번` : '–'}
            small
          />
        </dl>
      )}

      <p className="text-center text-sm text-slate-500">
        등록 시간 {timeFmt.format(new Date(entry.registeredAt))}
      </p>

      {!finished && event.noticeText && (
        <p className="rounded-xl bg-white px-4 py-3 text-sm text-slate-600 ring-1 ring-slate-200">
          {event.noticeText}
        </p>
      )}

      {entry.cancellable && (
        <button className={`${btn.base} ${btn.outline} mt-2`} onClick={() => setConfirm(true)}>
          대기 취소
        </button>
      )}
      {(entry.status === 'CALLED' || entry.status === 'IN_PROGRESS') && (
        <p className="text-center text-sm text-slate-500">
          취소가 필요하면 부스 담당자에게 말씀해 주세요.
        </p>
      )}
      {cancelError && (
        <p className="rounded-xl bg-red-50 px-4 py-3 text-red-700" role="alert">
          ⚠ {cancelError}
        </p>
      )}

      <p className="mt-auto pt-4 text-center text-xs text-slate-400">
        이 화면의 주소를 다른 사람과 공유하지 마세요.
      </p>

      {confirm && (
        <Modal
          title="대기를 취소할까요?"
          onClose={() => setConfirm(false)}
          footer={
            <>
              <button className={`${btn.base} ${btn.outline}`} onClick={() => setConfirm(false)}>
                계속 대기
              </button>
              <button className={`${btn.base} ${btn.red}`} disabled={cancelling} onClick={onCancel}>
                {cancelling ? '취소 중…' : '대기 취소'}
              </button>
            </>
          }
        >
          취소하면 현재 순서가 사라지며 되돌릴 수 없습니다.
        </Modal>
      )}
    </main>
  );
}

const STATUS_VIEW: Record<MyQueue['entry']['status'], string> = {
  WAITING: '⏳ 대기 중',
  CALLED: '📣 호출되었습니다',
  IN_PROGRESS: '▶ 이용 중',
  COMPLETED: '✔ 이용이 완료되었습니다',
  CANCELLED: '✖ 대기가 취소되었습니다',
};

const CANCEL_REASON: Record<NonNullable<MyQueue['entry']['cancelReason']>, string> = {
  VISITOR: '직접 취소하셨습니다.',
  NO_SHOW: '호출 후 방문하지 않아 취소되었습니다.',
  ADMIN: '담당자가 취소했습니다.',
  EVENT_CLOSED: '행사가 종료되었습니다.',
};

function Stat({
  label,
  value,
  hint,
  small,
  testId,
}: {
  label: string;
  value: string;
  hint?: string;
  small?: boolean;
  testId?: string;
}) {
  return (
    <div className="rounded-xl bg-white px-4 py-3 ring-1 ring-slate-200">
      <dt className="text-sm text-slate-500">{label}</dt>
      <dd
        className={`${small ? 'text-xl' : 'text-2xl'} font-bold tabular-nums`}
        data-testid={testId}
      >
        {value}
      </dd>
      {hint && <p className="mt-0.5 text-xs text-slate-400">{hint}</p>}
    </div>
  );
}
