import { useCallback, useEffect, useRef, useState } from 'react';
import {
  formatPhoneInput,
  isValidPhone,
  normalizePhone,
  REGISTRATION_SOURCE_LABEL,
  type AdminEntry,
  type Dashboard,
} from '@sq/shared';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../../api/client';
import { btn, Modal } from '../../components/Modal';
import { uuidV4 } from '../../public/uuid';
import { MessageBadge, StatusBadge } from './dashboard/Badges';
import { formatElapsed, formatTime } from './dashboard/format';
import { ConnectionBadge } from '../../realtime/ConnectionBadge';
import { useRealtime } from '../../realtime/useRealtime';

/** 실시간 연결 보조용 안전 갱신 주기 */
const SAFETY_REFRESH_MS = 60_000;

type Filter = 'ACTIVE' | 'ALL' | 'COMPLETED' | 'CANCELLED';
type Dialog =
  | { kind: 'cancel'; entry: AdminEntry }
  | { kind: 'move'; entry: AdminEntry }
  | { kind: 'recall'; entry: AdminEntry }
  | { kind: 'phone'; entry: AdminEntry }
  | { kind: 'manual' }
  | { kind: 'pause' }
  | null;
type Notice = { tone: 'ok' | 'error'; text: string } | null;

export function DashboardPage() {
  const [dash, setDash] = useState<Dashboard | null>(null);
  const [list, setList] = useState<AdminEntry[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('ACTIVE');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [now, setNow] = useState(() => Date.now());
  const clockOffset = useRef(0); // 서버 시각 - 브라우저 시각

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ status: filter });
      if (search.trim()) qs.set('q', search.trim());
      const [d, l] = await Promise.all([
        api<Dashboard>('/api/admin/dashboard'),
        api<AdminEntry[]>(`/api/admin/queue?${qs.toString()}`),
      ]);
      clockOffset.current = new Date(d.serverTime).getTime() - Date.now();
      setDash(d);
      setList(l);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : '데이터를 불러오지 못했습니다.');
    }
  }, [filter, search]);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const timer = setInterval(() => void load(), SAFETY_REFRESH_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [load]);

  // 실시간: 변경 알림을 받으면 최신 데이터 재조회 (여러 알림이 몰리면 한 번만)
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const conn = useRealtime(
    { role: 'admin' },
    {
      onEvent: () => {
        if (pending.current) return;
        pending.current = setTimeout(() => {
          pending.current = null;
          void load();
        }, 200);
      },
      onResync: () => void load(),
    },
  );

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now() + clockOffset.current), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  /** 서버 요청 실행 → 결과 안내 → 화면 갱신 */
  const run = useCallback(
    async (fn: () => Promise<unknown>, okText: string) => {
      if (busy) return false;
      setBusy(true);
      let result: Notice;
      try {
        await fn();
        result = { tone: 'ok', text: okText };
      } catch (err) {
        result = {
          tone: 'error',
          text: err instanceof ApiError ? err.message : '처리하지 못했습니다.',
        };
      }
      // 최신 상태를 먼저 불러온 뒤 결과를 안내 (화면과 안내가 어긋나지 않도록)
      await load();
      setBusy(false);
      setNotice(result);
      return result.tone === 'ok';
    },
    [busy, load],
  );

  const act = (entry: AdminEntry, action: string, okText: string, body: object = {}) =>
    run(
      () =>
        api(`/api/admin/queue/${entry.id}/${action}`, {
          method: 'POST',
          body: { expectedVersion: entry.version, ...body },
        }),
      okText,
    );

  if (!dash) {
    return (
      <p className="text-slate-600" role={loadError ? 'alert' : 'status'}>
        {loadError ?? '불러오는 중…'}
      </p>
    );
  }

  const current = dash.current;
  const s = dash.stats;

  return (
    <div className="flex flex-col gap-5">
      {/* 행사 · 등록 상태 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm text-slate-500">{dash.event.name}</p>
          <h1 className="flex items-center gap-3 text-2xl font-bold">
            {dash.event.boothName} <ConnectionBadge state={conn} />
          </h1>
        </div>
        <div className="flex items-center gap-3">
          <span
            className={`rounded-full px-3 py-1.5 text-sm font-medium ${
              dash.event.registrationEnabled
                ? 'bg-emerald-50 text-emerald-700'
                : 'bg-amber-50 text-amber-800'
            }`}
            role="status"
          >
            {dash.event.registrationEnabled ? '● 신규 등록 받는 중' : '⏸ 신규 등록 일시 중지'}
          </span>
          {dash.event.registrationEnabled ? (
            <button
              className={`${btn.base} ${btn.outline}`}
              onClick={() => setDialog({ kind: 'pause' })}
              disabled={busy}
            >
              신규 등록 일시 중지
            </button>
          ) : (
            <button
              className={`${btn.base} ${btn.primary}`}
              disabled={busy}
              onClick={() =>
                run(
                  () =>
                    api('/api/admin/events/current/registration', {
                      method: 'PATCH',
                      body: { enabled: true },
                    }),
                  '신규 등록을 재개했습니다.',
                )
              }
            >
              신규 등록 재개
            </button>
          )}
        </div>
      </div>

      {loadError && (
        <p className="rounded-xl bg-red-50 px-4 py-2 text-red-700" role="alert">
          ⚠ {loadError} (마지막으로 불러온 정보를 표시 중)
        </p>
      )}
      {notice && (
        <p
          className={`rounded-xl px-4 py-2 font-medium ${
            notice.tone === 'ok' ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-700'
          }`}
          role={notice.tone === 'ok' ? 'status' : 'alert'}
        >
          {notice.tone === 'ok' ? '✔ ' : '⚠ '}
          {notice.text}
        </p>
      )}

      {dash.messageAlerts > 0 && (
        <Link
          to="/admin/messages?status=ALERT"
          className="rounded-xl bg-red-50 px-4 py-3 font-medium text-red-700 ring-1 ring-red-200"
          role="alert"
        >
          ⚠ 실패하거나 확인이 필요한 문자가 {dash.messageAlerts}건 있습니다. 방문자에게 직접 안내가
          필요할 수 있습니다. 메시지 내역 보기 →
        </Link>
      )}

      {/* 통계 */}
      <dl className="grid grid-cols-4 gap-3 lg:grid-cols-8">
        {(
          [
            ['전체 등록', s.total],
            ['대기', s.waiting],
            ['호출 중', s.called],
            ['이용 중', s.inProgress],
            ['이용 완료', s.completed],
            ['취소', s.cancelled],
            ['평균 대기', s.avgWaitMinutes === null ? '–' : `${s.avgWaitMinutes}분`],
            ['평균 이용', s.avgServiceMinutes === null ? '–' : `${s.avgServiceMinutes}분`],
          ] as const
        ).map(([label, value]) => (
          <div key={label} className="rounded-xl bg-white px-4 py-3 ring-1 ring-slate-200">
            <dt className="text-sm text-slate-500">{label}</dt>
            <dd className="text-2xl font-bold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>

      {/* 현재 호출·이용 + 다음 호출 */}
      <div className="grid gap-4 lg:grid-cols-3">
        <section
          className="rounded-2xl bg-white p-5 ring-1 ring-slate-200 lg:col-span-2"
          aria-label="현재 호출·이용 중"
          data-testid="current-panel"
        >
          {current ? (
            <CurrentPanel
              entry={current}
              now={now}
              busy={busy}
              maxRecalls={dash.event.maxRecallsPerEntry}
              onStart={() =>
                act(current, 'start', `${current.ticketNumber}번 방문을 확인했습니다.`)
              }
              onComplete={() =>
                act(current, 'complete', `${current.ticketNumber}번 이용을 완료했습니다.`)
              }
              onRecall={() => setDialog({ kind: 'recall', entry: current })}
              onMove={() => setDialog({ kind: 'move', entry: current })}
              onCancel={() => setDialog({ kind: 'cancel', entry: current })}
            />
          ) : (
            <p className="py-6 text-center text-lg text-slate-500">
              현재 호출 중이거나 이용 중인 방문자가 없습니다.
            </p>
          )}
        </section>
        <div className="flex flex-col gap-2">
          <button
            className="h-full min-h-28 rounded-2xl bg-brand text-2xl font-bold text-white shadow-sm disabled:cursor-not-allowed disabled:opacity-40"
            disabled={busy || !!current || s.waiting === 0}
            onClick={() =>
              run(
                () => api('/api/admin/queue/call-next', { method: 'POST' }),
                '다음 대기자를 호출했습니다.',
              )
            }
          >
            📣 다음 대기자 호출
          </button>
          <p className="text-center text-sm text-slate-500">
            {current
              ? '현재 방문자 처리 후 호출할 수 있습니다.'
              : s.waiting === 0
                ? '대기 중인 방문자가 없습니다.'
                : `대기 ${s.waiting}명`}
          </p>
        </div>
      </div>

      {/* 대기열 목록 */}
      <section className="rounded-2xl bg-white p-5 ring-1 ring-slate-200" aria-label="대기열">
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <h2 className="mr-auto text-lg font-bold">대기열</h2>
          <input
            type="search"
            inputMode="numeric"
            placeholder="대기번호 / 번호 끝 4자리 / 전체 번호"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-72 rounded-xl border border-slate-300 px-3 py-2.5"
            aria-label="검색"
          />
          <select
            value={filter}
            onChange={(e) => setFilter(e.target.value as Filter)}
            className="rounded-xl border border-slate-300 px-3 py-2.5"
            aria-label="상태 필터"
          >
            <option value="ACTIVE">대기·호출·이용 중</option>
            <option value="ALL">전체</option>
            <option value="COMPLETED">이용 완료</option>
            <option value="CANCELLED">취소</option>
          </select>
          <button
            className={`${btn.base} ${btn.outline}`}
            onClick={() => setDialog({ kind: 'manual' })}
          >
            + 수동 등록
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-left">
            <thead className="border-b border-slate-200 text-sm text-slate-500">
              <tr>
                <th className="py-2 pr-3">순서</th>
                <th className="py-2 pr-3">대기번호</th>
                <th className="py-2 pr-3">전화번호</th>
                <th className="py-2 pr-3">출처</th>
                <th className="py-2 pr-3">등록</th>
                <th className="py-2 pr-3">상태</th>
                <th className="py-2 pr-3">호출</th>
                <th className="py-2 pr-3">마지막 호출</th>
                <th className="py-2 pr-3">메시지</th>
                <th className="py-2">관리</th>
              </tr>
            </thead>
            <tbody>
              {list.length === 0 && (
                <tr>
                  <td colSpan={10} className="py-8 text-center text-slate-500">
                    표시할 대기 정보가 없습니다.
                  </td>
                </tr>
              )}
              {list.map((e) => {
                const active =
                  e.status === 'WAITING' || e.status === 'CALLED' || e.status === 'IN_PROGRESS';
                return (
                  <tr
                    key={e.id}
                    className="border-b border-slate-100"
                    data-testid={`row-${e.ticketNumber}`}
                  >
                    <td className="py-3 pr-3 tabular-nums text-slate-500">{e.order ?? '–'}</td>
                    <td className="py-3 pr-3 text-xl font-bold tabular-nums">{e.ticketNumber}</td>
                    <td className="py-3 pr-3 tabular-nums">{e.phoneMasked}</td>
                    <td className="py-3 pr-3 text-sm">{REGISTRATION_SOURCE_LABEL[e.source]}</td>
                    <td className="py-3 pr-3 tabular-nums">{formatTime(e.registeredAt)}</td>
                    <td className="py-3 pr-3">
                      <StatusBadge status={e.status} />
                    </td>
                    <td className="py-3 pr-3 tabular-nums">{e.callCount}</td>
                    <td className="py-3 pr-3 tabular-nums">{formatTime(e.lastCalledAt)}</td>
                    <td className="py-3 pr-3">
                      <MessageBadge message={e.lastMessage} />
                    </td>
                    <td className="py-3">
                      {active && (
                        <div className="flex gap-2">
                          <button
                            className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                            onClick={() => setDialog({ kind: 'phone', entry: e })}
                          >
                            번호 수정
                          </button>
                          <button
                            className="rounded-lg border border-red-300 px-3 py-2 text-sm text-red-700"
                            onClick={() => setDialog({ kind: 'cancel', entry: e })}
                          >
                            취소
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {dialog?.kind === 'cancel' && (
        <CancelDialog
          entry={dialog.entry}
          busy={busy}
          onClose={() => setDialog(null)}
          onConfirm={async (reason, note) => {
            if (
              await act(dialog.entry, 'cancel', `${dialog.entry.ticketNumber}번을 취소했습니다.`, {
                reason,
                note,
              })
            )
              setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'move' && (
        <Modal
          title={`${dialog.entry.ticketNumber}번을 대기열 맨 뒤로 이동할까요?`}
          onClose={() => setDialog(null)}
          footer={
            <>
              <button className={`${btn.base} ${btn.outline}`} onClick={() => setDialog(null)}>
                닫기
              </button>
              <button
                className={`${btn.base} ${btn.gray}`}
                disabled={busy}
                onClick={async () => {
                  if (
                    await act(
                      dialog.entry,
                      'move-to-end',
                      `${dialog.entry.ticketNumber}번을 맨 뒤로 이동했습니다.`,
                    )
                  )
                    setDialog(null);
                }}
              >
                맨 뒤로 이동
              </button>
            </>
          }
        >
          대기번호는 그대로 유지되고, 실제 대기 순서만 맨 뒤로 바뀝니다.
        </Modal>
      )}
      {dialog?.kind === 'recall' && (
        <Modal
          title={`${dialog.entry.ticketNumber}번을 다시 호출할까요?`}
          onClose={() => setDialog(null)}
          footer={
            <>
              <button className={`${btn.base} ${btn.outline}`} onClick={() => setDialog(null)}>
                닫기
              </button>
              <button
                className={`${btn.base} ${btn.amber}`}
                disabled={busy}
                onClick={async () => {
                  if (
                    await act(
                      dialog.entry,
                      'recall',
                      `${dialog.entry.ticketNumber}번을 재호출했습니다.`,
                    )
                  )
                    setDialog(null);
                }}
              >
                재호출
              </button>
            </>
          }
        >
          호출 메시지를 다시 보냅니다. (현재 {dialog.entry.callCount}회 호출됨)
        </Modal>
      )}
      {dialog?.kind === 'phone' && (
        <PhoneDialog
          entry={dialog.entry}
          busy={busy}
          onClose={() => setDialog(null)}
          onConfirm={async (phone) => {
            const ok = await run(
              () =>
                api(`/api/admin/queue/${dialog.entry.id}/phone`, {
                  method: 'PATCH',
                  body: { phone, expectedVersion: dialog.entry.version },
                }),
              `${dialog.entry.ticketNumber}번 전화번호를 수정했습니다.`,
            );
            if (ok) setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'manual' && (
        <ManualDialog
          busy={busy}
          onClose={() => setDialog(null)}
          onConfirm={async (phone, clientRequestId) => {
            let ticket = 0;
            const ok = await run(async () => {
              const r = await api<{ ticketNumber: number }>('/api/admin/queue', {
                method: 'POST',
                body: { phone, consentConfirmed: true, clientRequestId },
              });
              ticket = r.ticketNumber;
            }, '수동 등록을 완료했습니다.');
            if (ok) {
              setNotice({ tone: 'ok', text: `수동 등록 완료: 대기번호 ${ticket}번` });
              setDialog(null);
            }
          }}
        />
      )}
      {dialog?.kind === 'pause' && (
        <Modal
          title="신규 등록을 일시 중지할까요?"
          onClose={() => setDialog(null)}
          footer={
            <>
              <button className={`${btn.base} ${btn.outline}`} onClick={() => setDialog(null)}>
                닫기
              </button>
              <button
                className={`${btn.base} ${btn.amber}`}
                disabled={busy}
                onClick={async () => {
                  const ok = await run(
                    () =>
                      api('/api/admin/events/current/registration', {
                        method: 'PATCH',
                        body: { enabled: false },
                      }),
                    '신규 등록을 일시 중지했습니다.',
                  );
                  if (ok) setDialog(null);
                }}
              >
                일시 중지
              </button>
            </>
          }
        >
          태블릿·QR 등록이 중지됩니다. 이미 대기 중인 방문자와 수동 등록에는 영향이 없습니다.
        </Modal>
      )}
    </div>
  );
}

function CurrentPanel({
  entry,
  now,
  busy,
  maxRecalls,
  onStart,
  onComplete,
  onRecall,
  onMove,
  onCancel,
}: {
  entry: AdminEntry;
  now: number;
  busy: boolean;
  maxRecalls: number;
  onStart: () => void;
  onComplete: () => void;
  onRecall: () => void;
  onMove: () => void;
  onCancel: () => void;
}) {
  const called = entry.status === 'CALLED';
  const recallsLeft = maxRecalls - (entry.callCount - 1);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-4">
        <StatusBadge status={entry.status} />
        <span className="text-5xl font-bold tabular-nums" data-testid="current-ticket">
          {entry.ticketNumber}
          <span className="ml-1 text-2xl font-medium text-slate-500">번</span>
        </span>
        <span className="text-lg tabular-nums text-slate-600">{entry.phoneMasked}</span>
      </div>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm md:grid-cols-3">
        <Info label="등록" value={formatTime(entry.registeredAt)} />
        <Info
          label="마지막 호출"
          value={`${formatTime(entry.lastCalledAt)} (${entry.callCount}회)`}
        />
        {called ? (
          <Info label="호출 후 경과" value={formatElapsed(entry.lastCalledAt, now)} strong />
        ) : (
          <>
            <Info label="이용 시작" value={formatTime(entry.startedAt)} />
            <Info label="이용 경과" value={formatElapsed(entry.startedAt, now)} strong />
          </>
        )}
        <div className="col-span-full">
          <dt className="inline text-slate-500">메시지 </dt>
          <dd className="inline">
            <MessageBadge message={entry.lastMessage} />
          </dd>
        </div>
      </dl>
      <div className="flex flex-wrap gap-2">
        {called ? (
          <>
            <button
              className={`${btn.base} ${btn.green} min-w-32`}
              disabled={busy}
              onClick={onStart}
            >
              ✔ 방문 확인
            </button>
            <button
              className={`${btn.base} ${btn.amber}`}
              disabled={busy || recallsLeft <= 0}
              onClick={onRecall}
              title={recallsLeft <= 0 ? '재호출 가능 횟수를 모두 사용했습니다.' : undefined}
            >
              📣 재호출 {recallsLeft > 0 ? `(${recallsLeft}회 남음)` : '(한도 도달)'}
            </button>
            <button className={`${btn.base} ${btn.gray}`} disabled={busy} onClick={onMove}>
              ↓ 맨 뒤로 이동
            </button>
          </>
        ) : (
          <button
            className={`${btn.base} ${btn.primary} min-w-32`}
            disabled={busy}
            onClick={onComplete}
          >
            ✔ 이용 완료
          </button>
        )}
        <button className={`${btn.base} ${btn.red}`} disabled={busy} onClick={onCancel}>
          ✖ 취소
        </button>
      </div>
    </div>
  );
}

function Info({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div>
      <dt className="inline text-slate-500">{label} </dt>
      <dd className={`inline tabular-nums ${strong ? 'font-bold text-slate-900' : ''}`}>{value}</dd>
    </div>
  );
}

function CancelDialog({
  entry,
  busy,
  onClose,
  onConfirm,
}: {
  entry: AdminEntry;
  busy: boolean;
  onClose: () => void;
  onConfirm: (reason: 'NO_SHOW' | 'ADMIN', note: string) => void;
}) {
  const [reason, setReason] = useState<'NO_SHOW' | 'ADMIN'>(
    entry.status === 'CALLED' ? 'NO_SHOW' : 'ADMIN',
  );
  const [note, setNote] = useState('');
  return (
    <Modal
      title={`${entry.ticketNumber}번 대기를 취소할까요?`}
      onClose={onClose}
      footer={
        <>
          <button className={`${btn.base} ${btn.outline}`} onClick={onClose}>
            닫기
          </button>
          <button
            className={`${btn.base} ${btn.red}`}
            disabled={busy}
            onClick={() => onConfirm(reason, note.trim())}
          >
            대기 취소
          </button>
        </>
      }
    >
      <p className="mb-3">취소 후에는 되돌릴 수 없습니다. 다시 이용하려면 새로 등록해야 합니다.</p>
      <label className="mb-1 block text-sm font-medium" htmlFor="cancel-reason">
        취소 사유
      </label>
      <select
        id="cancel-reason"
        value={reason}
        onChange={(e) => setReason(e.target.value as 'NO_SHOW' | 'ADMIN')}
        className="mb-3 w-full rounded-xl border border-slate-300 px-3 py-2.5"
      >
        <option value="NO_SHOW">미방문</option>
        <option value="ADMIN">방문자 요청·기타</option>
      </select>
      <input
        value={note}
        onChange={(e) => setNote(e.target.value.slice(0, 200))}
        placeholder="메모 (선택, 개인정보 입력 금지)"
        className="w-full rounded-xl border border-slate-300 px-3 py-2.5"
        aria-label="취소 메모"
      />
    </Modal>
  );
}

function PhoneInput({
  value,
  onChange,
  id,
}: {
  value: string;
  onChange: (v: string) => void;
  id: string;
}) {
  return (
    <input
      id={id}
      type="tel"
      inputMode="numeric"
      autoComplete="off"
      placeholder="010-0000-0000"
      value={formatPhoneInput(value)}
      onChange={(e) => onChange(normalizePhone(e.target.value).slice(0, 11))}
      className="w-full rounded-xl border border-slate-300 px-3 py-3 text-xl tabular-nums"
    />
  );
}

function PhoneDialog({
  entry,
  busy,
  onClose,
  onConfirm,
}: {
  entry: AdminEntry;
  busy: boolean;
  onClose: () => void;
  onConfirm: (phone: string) => void;
}) {
  const [phone, setPhone] = useState('');
  return (
    <Modal
      title={`${entry.ticketNumber}번 전화번호 수정`}
      onClose={onClose}
      footer={
        <>
          <button className={`${btn.base} ${btn.outline}`} onClick={onClose}>
            닫기
          </button>
          <button
            className={`${btn.base} ${btn.primary}`}
            disabled={busy || !isValidPhone(phone)}
            onClick={() => onConfirm(phone)}
          >
            수정
          </button>
        </>
      }
    >
      <p className="mb-3 text-sm text-slate-500">현재 번호: {entry.phoneMasked}</p>
      <label htmlFor="new-phone" className="mb-1 block text-sm font-medium">
        새 전화번호
      </label>
      <PhoneInput id="new-phone" value={phone} onChange={setPhone} />
    </Modal>
  );
}

function ManualDialog({
  busy,
  onClose,
  onConfirm,
}: {
  busy: boolean;
  onClose: () => void;
  onConfirm: (phone: string, clientRequestId: string) => void;
}) {
  const [phone, setPhone] = useState('');
  const [consent, setConsent] = useState(false);
  // 같은 입력으로 다시 눌러도 1건만 등록되도록 창을 열 때 요청 ID 생성
  const [requestId] = useState(uuidV4);
  return (
    <Modal
      title="수동 등록"
      onClose={onClose}
      footer={
        <>
          <button className={`${btn.base} ${btn.outline}`} onClick={onClose}>
            닫기
          </button>
          <button
            className={`${btn.base} ${btn.primary}`}
            disabled={busy || !isValidPhone(phone) || !consent}
            onClick={() => onConfirm(phone, requestId)}
          >
            등록
          </button>
        </>
      }
    >
      <label htmlFor="manual-phone" className="mb-1 block text-sm font-medium">
        방문자 휴대전화 번호
      </label>
      <PhoneInput id="manual-phone" value={phone} onChange={setPhone} />
      <label className="mt-4 flex items-start gap-2">
        <input
          type="checkbox"
          checked={consent}
          onChange={(e) => setConsent(e.target.checked)}
          className="mt-1 h-5 w-5 accent-brand"
        />
        <span>방문자에게 개인정보 수집·이용 동의를 구두로 받았습니다.</span>
      </label>
      <p className="mt-2 text-sm text-slate-500">
        신규 등록 일시 중지·정원 초과 중에도 등록됩니다.
      </p>
    </Modal>
  );
}
