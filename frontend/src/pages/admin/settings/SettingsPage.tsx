import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { AdminEventDetail, AdminEventSummary } from '@sq/shared';
import { api, ApiError } from '../../../api/client';
import { btn, Modal } from '../../../components/Modal';
import { AccountsTab } from './AccountsTab';
import { input, isoToLocal, localToIso, NoticeBar, STATUS_VIEW, type Notice } from './common';
import { DataTab } from './DataTab';
import { EventTab } from './EventTab';
import { MessageTab } from './MessageTab';
import { QrTab } from './QrTab';

const TABS = [
  ['event', '행사'],
  ['message', '문자'],
  ['qr', 'QR코드'],
  ['data', '데이터'],
  ['accounts', '계정'],
] as const;
type Tab = (typeof TABS)[number][0];

/** /admin/settings — 최고관리자 전용 */
export function SettingsPage() {
  const [params, setParams] = useSearchParams();
  const tab = (TABS.find(([k]) => k === params.get('tab'))?.[0] ?? 'event') as Tab;
  const [events, setEvents] = useState<AdminEventSummary[] | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [detail, setDetail] = useState<AdminEventDetail | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [creating, setCreating] = useState(false);

  const notify = useCallback((n: Notice) => setNotice(n), []);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  const loadEvents = useCallback(async (pick?: number) => {
    try {
      const list = await api<AdminEventSummary[]>('/api/admin/settings/events');
      setEvents(list);
      setSelected((cur) => pick ?? cur ?? list[0]?.id ?? null);
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : '행사 목록을 불러오지 못했습니다.',
      });
    }
  }, []);
  useEffect(() => {
    const t = setTimeout(() => void loadEvents(), 0);
    return () => clearTimeout(t);
  }, [loadEvents]);

  const loadDetail = useCallback(async (id: number) => {
    try {
      setDetail(await api<AdminEventDetail>(`/api/admin/settings/events/${id}`));
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : '행사 정보를 불러오지 못했습니다.',
      });
    }
  }, []);
  useEffect(() => {
    if (selected === null) return;
    const t = setTimeout(() => void loadDetail(selected), 0);
    return () => clearTimeout(t);
  }, [selected, loadDetail]);

  const onChanged = (e: AdminEventDetail) => {
    setDetail(e);
    void loadEvents(e.id);
  };
  const setTab = (t: Tab) => {
    const next = new URLSearchParams(params);
    next.set('tab', t);
    setParams(next, { replace: true });
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">설정</h1>
          <p className="text-sm text-slate-500">
            최고관리자만 볼 수 있습니다. 모든 변경은 기록됩니다.
          </p>
        </div>
        {tab !== 'accounts' && (
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="행사 선택"
              className="max-w-80 rounded-xl border border-slate-300 bg-white px-3 py-2.5"
              value={selected ?? ''}
              onChange={(e) => setSelected(Number(e.target.value))}
            >
              {events?.map((e) => (
                <option key={e.id} value={e.id}>
                  {STATUS_VIEW[e.status].icon} {e.name} · {e.boothName} (
                  {STATUS_VIEW[e.status].label})
                </option>
              ))}
            </select>
            <button className={`${btn.base} ${btn.outline}`} onClick={() => setCreating(true)}>
              + 새 행사
            </button>
          </div>
        )}
      </div>

      <nav className="flex gap-1 overflow-x-auto border-b border-slate-200" aria-label="설정 탭">
        {TABS.map(([k, label]) => (
          <button
            key={k}
            onClick={() => setTab(k)}
            className={`shrink-0 border-b-2 px-4 py-2.5 font-medium ${tab === k ? 'border-brand text-brand' : 'border-transparent text-slate-500 hover:text-slate-800'}`}
            aria-current={tab === k ? 'page' : undefined}
          >
            {label}
          </button>
        ))}
      </nav>

      <NoticeBar notice={notice} />

      {tab === 'accounts' ? (
        <AccountsTab notify={notify} />
      ) : events?.length === 0 ? (
        <p className="rounded-2xl bg-white p-8 text-center text-slate-600 ring-1 ring-slate-200">
          아직 행사가 없습니다. "+ 새 행사"로 만들어 주세요.
        </p>
      ) : !detail || detail.id !== selected ? (
        <p className="text-slate-500">불러오는 중…</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span
              className={`rounded-full px-3 py-1 font-medium ${STATUS_VIEW[detail.status].cls}`}
            >
              {STATUS_VIEW[detail.status].icon} {STATUS_VIEW[detail.status].label}
            </span>
            <span className="text-slate-500">
              등록 {detail.entryCount}건 · 공개 ID {detail.publicId}
            </span>
          </div>
          {tab === 'event' && (
            <EventTab
              key={`${detail.id}-${detail.status}`}
              event={detail}
              onChanged={onChanged}
              notify={notify}
            />
          )}
          {tab === 'message' && (
            <MessageTab key={detail.id} event={detail} onChanged={onChanged} notify={notify} />
          )}
          {tab === 'qr' && <QrTab event={detail} />}
          {tab === 'data' && (
            <DataTab event={detail} onRefresh={() => void loadDetail(detail.id)} notify={notify} />
          )}
        </>
      )}

      {creating && (
        <CreateEventDialog
          onClose={() => setCreating(false)}
          onCreated={(e) => {
            setCreating(false);
            setDetail(e);
            void loadEvents(e.id);
            setTab('event');
            setNotice({
              tone: 'ok',
              text: `"${e.name}" 행사를 만들었습니다. 설정을 확인한 뒤 "운영 시작"을 눌러 주세요.`,
            });
          }}
        />
      )}
    </div>
  );
}

function CreateEventDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (e: AdminEventDetail) => void;
}) {
  const now = new Date();
  const [form, setForm] = useState({
    name: '',
    boothName: '',
    startsAt: isoToLocal(now.toISOString()).slice(0, 11) + '09:00',
    endsAt: isoToLocal(now.toISOString()).slice(0, 11) + '18:00',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal
      title="새 행사"
      onClose={onClose}
      footer={
        <>
          <button className={`${btn.base} ${btn.outline}`} onClick={onClose}>
            닫기
          </button>
          <button
            className={`${btn.base} ${btn.primary}`}
            disabled={busy || !form.name.trim() || !form.boothName.trim()}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                onCreated(
                  await api<AdminEventDetail>('/api/admin/settings/events', {
                    method: 'POST',
                    body: {
                      ...form,
                      startsAt: localToIso(form.startsAt),
                      endsAt: localToIso(form.endsAt),
                    },
                  }),
                );
              } catch (err) {
                setError(err instanceof ApiError ? err.message : '만들지 못했습니다.');
              } finally {
                setBusy(false);
              }
            }}
          >
            만들기
          </button>
        </>
      }
    >
      <div className="grid gap-3">
        <input
          aria-label="행사명"
          className={input}
          placeholder="행사명 (예: 2027 신년 행사)"
          value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
        />
        <input
          aria-label="체험부스명"
          className={input}
          placeholder="체험부스명 (예: 타로부스)"
          value={form.boothName}
          onChange={(e) => setForm({ ...form, boothName: e.target.value })}
        />
        <div className="grid grid-cols-2 gap-2">
          <input
            aria-label="운영 시작"
            type="datetime-local"
            className={input}
            value={form.startsAt}
            onChange={(e) => setForm({ ...form, startsAt: e.target.value })}
          />
          <input
            aria-label="운영 종료"
            type="datetime-local"
            className={input}
            value={form.endsAt}
            onChange={(e) => setForm({ ...form, endsAt: e.target.value })}
          />
        </div>
        <p className="text-sm text-slate-500">
          준비 중 상태로 만들어집니다. 나머지 설정은 만든 뒤에 할 수 있습니다.
        </p>
        {error && (
          <p className="text-sm text-red-700" role="alert">
            ⚠ {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
