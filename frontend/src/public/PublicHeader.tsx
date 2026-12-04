import type { PublicEvent, PublicStatus } from '@sq/shared';
import { ConnectionBadge } from '../realtime/ConnectionBadge';
import type { ConnState } from '../realtime/useRealtime';

export function PublicHeader({
  event,
  status,
  conn,
  large = false,
}: {
  event: PublicEvent;
  status: PublicStatus | null;
  conn: ConnState;
  large?: boolean;
}) {
  return (
    <header className="w-full">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          {event.logoUrl && (
            <img
              src={event.logoUrl}
              alt=""
              className={`${large ? 'h-16' : 'h-12'} w-auto max-w-32 shrink-0 object-contain`}
            />
          )}
          <div className="min-w-0">
            <p className={`${large ? 'text-xl' : 'text-base'} font-medium text-slate-500`}>
              {event.name}
            </p>
            <h1 className={`${large ? 'text-4xl' : 'text-2xl'} font-bold text-slate-900`}>
              {event.boothName}
            </h1>
          </div>
        </div>
        <ConnectionBadge state={conn} />
      </div>
      <dl className={`mt-4 grid grid-cols-2 gap-3 ${large ? 'text-lg' : 'text-sm'}`}>
        <div className="rounded-xl bg-white px-4 py-3 ring-1 ring-slate-200">
          <dt className="text-slate-500">현재 대기</dt>
          <dd className={`${large ? 'text-4xl' : 'text-2xl'} font-bold tabular-nums text-brand`}>
            {status ? `${status.waitingCount}명` : '–'}
          </dd>
        </div>
        <div className="rounded-xl bg-white px-4 py-3 ring-1 ring-slate-200">
          <dt className="text-slate-500">예상 대기시간</dt>
          <dd className={`${large ? 'text-4xl' : 'text-2xl'} font-bold tabular-nums text-brand`}>
            {status ? `약 ${status.estimatedWaitMinutes}분` : '–'}
          </dd>
          <p className="mt-0.5 text-xs text-slate-400">예상치이며 실제와 다를 수 있습니다</p>
        </div>
      </dl>
    </header>
  );
}
