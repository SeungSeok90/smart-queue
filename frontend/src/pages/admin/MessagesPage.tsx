import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  MESSAGE_STATUS_LABEL,
  MESSAGE_TYPE_LABEL,
  type AdminMessage,
  type AdminMessageDetail,
} from '@sq/shared';
import { api, ApiError } from '../../api/client';
import { useAuth } from '../../auth/AuthContext';
import { btn, Modal } from '../../components/Modal';
import { ConnectionBadge } from '../../realtime/ConnectionBadge';
import { useRealtime } from '../../realtime/useRealtime';
import { MessageBadge } from './dashboard/Badges';
import { formatTime } from './dashboard/format';

/** 사람이 읽을 수 있는 사유 */
export const MESSAGE_CODE_LABEL: Record<string, string> = {
  STALE_CALL: '호출 상태가 바뀌어 보내지 않음',
  PHONE_CHANGED: '전화번호가 바뀌어 보내지 않음',
  NOT_ACTIVE: '대기가 끝나 보내지 않음',
  NOT_CANCELLED: '취소 상태가 아니라 보내지 않음',
  EVENT_NOT_ACTIVE: '운영 중인 행사가 아님',
  PII_PURGED: '개인정보 파기됨',
  TOKEN_MISSING: '대기현황 링크를 만들 수 없음',
  TIMEOUT: '업체 응답 없음 (조회로 확인 중)',
  SEND_ERROR: '요청 오류 (조회로 확인 중)',
  WORKER_INTERRUPTED: '처리 중 중단됨 (조회로 확인 중)',
  PROVIDER_NOT_CONFIGURED: '발송 업체가 설정되지 않음',
  TEST_MODE_BLOCKED: '테스트 모드: 허용 번호 아님',
  LIVE_NOT_ALLOWED: '실제 발송이 허용되지 않음',
  EVENT_LIMIT: '행사 발송 한도 초과',
  MANUAL_CONFIRMED: '담당자가 발송됨으로 확인',
  MANUAL_FAILED: '담당자가 실패로 확인',
  MOCK_FAILED: '수신 실패 (가짜 발송)',
  MOCK_INVALID_NUMBER: '번호 오류로 접수 거부 (가짜 발송)',
};

const STATUS_FILTERS = [
  ['ALL', '전체'],
  ['ALERT', '확인 필요·실패'],
  ['PENDING', '발송 대기'],
  ['ACCEPTED', '접수됨'],
  ['SMS_SUCCESS', '발송 성공'],
  ['SKIPPED', '발송 안 함'],
] as const;

const TYPE_FILTERS = [
  ['ALL', '전체 종류'],
  ['REGISTERED', '등록 안내'],
  ['CALLED', '호출'],
  ['RECALLED', '재호출'],
  ['CANCELLED', '취소 안내'],
] as const;

export function MessagesPage() {
  const { me } = useAuth();
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? 'ALL';
  const type = params.get('type') ?? 'ALL';
  const [rows, setRows] = useState<AdminMessage[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<AdminMessageDetail | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ status, type });
      setRows(await api<AdminMessage[]>(`/api/admin/messages?${qs.toString()}`));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '발송 내역을 불러오지 못했습니다.');
    }
  }, [status, type]);

  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    const safety = setInterval(() => void load(), 60_000);
    return () => {
      clearTimeout(t);
      clearInterval(safety);
    };
  }, [load]);

  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  const conn = useRealtime(
    { role: 'admin' },
    {
      onEvent: () => {
        if (pending.current) return;
        pending.current = setTimeout(() => {
          pending.current = null;
          void load();
        }, 300);
      },
      onResync: () => void load(),
    },
  );

  const setFilter = (key: 'status' | 'type', value: string) => {
    const next = new URLSearchParams(params);
    next.set(key, value);
    setParams(next, { replace: true });
  };

  async function openDetail(id: number) {
    try {
      setDetail(await api<AdminMessageDetail>(`/api/admin/messages/${id}`));
    } catch (err) {
      setNotice(err instanceof ApiError ? err.message : '상세 내용을 불러오지 못했습니다.');
    }
  }

  async function resolve(result: 'SENT' | 'FAILED') {
    if (!detail) return;
    setBusy(true);
    try {
      await api(`/api/admin/messages/${detail.id}/resolve`, { method: 'POST', body: { result } });
      setNotice(
        `${detail.ticketNumber}번 ${MESSAGE_TYPE_LABEL[detail.type]} 발송을 "${result === 'SENT' ? '발송됨' : '실패'}"으로 처리했습니다.`,
      );
      setDetail(null);
      await load();
    } catch (err) {
      setNotice(err instanceof ApiError ? err.message : '처리하지 못했습니다.');
    } finally {
      setBusy(false);
    }
  }

  const alerts =
    rows?.filter((r) => ['SMS_FAILED', 'FAILED', 'UNKNOWN'].includes(r.status) || r.needsReview)
      .length ?? 0;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-3 text-2xl font-bold">
            메시지 발송 내역 <ConnectionBadge state={conn} />
          </h1>
          <p className="text-sm text-slate-500">문자 전용 · 전화번호는 끝 4자리만 표시합니다.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <select
            aria-label="상태 필터"
            value={status}
            onChange={(e) => setFilter('status', e.target.value)}
            className="rounded-xl border border-slate-300 px-3 py-2.5"
          >
            {STATUS_FILTERS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
          <select
            aria-label="종류 필터"
            value={type}
            onChange={(e) => setFilter('type', e.target.value)}
            className="rounded-xl border border-slate-300 px-3 py-2.5"
          >
            {TYPE_FILTERS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </div>
      </div>

      {error && (
        <p className="rounded-xl bg-red-50 px-4 py-2 text-red-700" role="alert">
          ⚠ {error}
        </p>
      )}
      {notice && (
        <p
          className="rounded-xl bg-emerald-50 px-4 py-2 font-medium text-emerald-800"
          role="status"
        >
          {notice}
        </p>
      )}
      {status !== 'ALERT' && alerts > 0 && (
        <button
          type="button"
          onClick={() => setFilter('status', 'ALERT')}
          className="rounded-xl bg-red-50 px-4 py-3 text-left font-medium text-red-700 ring-1 ring-red-200"
        >
          ⚠ 실패하거나 확인이 필요한 문자가 {alerts}건 있습니다. 눌러서 모아 보기
        </button>
      )}

      <section className="overflow-x-auto rounded-2xl bg-white p-4 ring-1 ring-slate-200">
        <table className="w-full min-w-[860px] text-left">
          <thead className="border-b border-slate-200 text-sm text-slate-500">
            <tr>
              <th className="py-2 pr-3">생성</th>
              <th className="py-2 pr-3">대기번호</th>
              <th className="py-2 pr-3">전화번호</th>
              <th className="py-2 pr-3">종류</th>
              <th className="py-2 pr-3">채널</th>
              <th className="py-2 pr-3">상태</th>
              <th className="py-2 pr-3">사유</th>
              <th className="py-2">상세</th>
            </tr>
          </thead>
          <tbody>
            {rows === null && (
              <tr>
                <td colSpan={8} className="py-8 text-center text-slate-500">
                  불러오는 중…
                </td>
              </tr>
            )}
            {rows?.length === 0 && (
              <tr>
                <td colSpan={8} className="py-8 text-center text-slate-500">
                  표시할 발송 내역이 없습니다.
                </td>
              </tr>
            )}
            {rows?.map((m) => (
              <tr key={m.id} className="border-b border-slate-100" data-testid={`msg-${m.id}`}>
                <td className="py-3 pr-3 tabular-nums">{formatTime(m.createdAt)}</td>
                <td className="py-3 pr-3 text-lg font-bold tabular-nums">{m.ticketNumber}</td>
                <td className="py-3 pr-3 tabular-nums">{m.phoneMasked}</td>
                <td className="py-3 pr-3 text-sm">
                  {MESSAGE_TYPE_LABEL[m.type]}
                  {m.trigger === 'MANUAL' && <span className="ml-1 text-slate-400">(담당자)</span>}
                </td>
                <td className="py-3 pr-3 text-sm">
                  {m.channel === 'LMS' ? '장문' : m.channel === 'SMS' ? '단문' : m.channel}
                </td>
                <td className="py-3 pr-3">
                  <MessageBadge message={{ type: m.type, status: m.status }} />
                  {m.needsReview && (
                    <span className="ml-1 text-sm font-bold text-red-700">· 확인 필요</span>
                  )}
                </td>
                <td className="py-3 pr-3 text-sm text-slate-600">
                  {m.lastErrorCode ? (MESSAGE_CODE_LABEL[m.lastErrorCode] ?? m.lastErrorCode) : '–'}
                </td>
                <td className="py-3">
                  <button
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    onClick={() => openDetail(m.id)}
                  >
                    보기
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {detail && (
        <Modal
          title={`${detail.ticketNumber}번 · ${MESSAGE_TYPE_LABEL[detail.type]}`}
          onClose={() => setDetail(null)}
          footer={
            <>
              <button className={`${btn.base} ${btn.outline}`} onClick={() => setDetail(null)}>
                닫기
              </button>
              {me?.role === 'SUPER_ADMIN' &&
                (detail.status === 'UNKNOWN' || detail.needsReview) && (
                  <>
                    <button
                      className={`${btn.base} ${btn.red}`}
                      disabled={busy}
                      onClick={() => resolve('FAILED')}
                    >
                      실패로 처리
                    </button>
                    <button
                      className={`${btn.base} ${btn.green}`}
                      disabled={busy}
                      onClick={() => resolve('SENT')}
                    >
                      발송됨으로 처리
                    </button>
                  </>
                )}
            </>
          }
        >
          <p className="mb-3 text-sm">
            {detail.phoneMasked} · 현재 상태{' '}
            <b>{MESSAGE_STATUS_LABEL[detail.status] ?? detail.status}</b> · 시도{' '}
            {detail.attemptCount}회
          </p>
          <ol className="max-h-72 overflow-y-auto border-l-2 border-slate-200 pl-4 text-sm">
            {detail.logs.map((l, i) => (
              <li key={i} className="mb-2">
                <span className="tabular-nums text-slate-500">{formatTime(l.at)}</span>{' '}
                <b>{LOG_KIND[l.kind] ?? l.kind}</b>
                {l.status && ` → ${MESSAGE_STATUS_LABEL[l.status] ?? l.status}`}
                {l.code && <span className="text-slate-500"> ({l.code})</span>}
              </li>
            ))}
            {detail.logs.length === 0 && (
              <li className="text-slate-500">아직 처리 기록이 없습니다.</li>
            )}
          </ol>
          {(detail.status === 'UNKNOWN' || detail.needsReview) && (
            <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
              업체 응답이 없어 실제 발송 여부를 알 수 없습니다. 중복 발송을 막기 위해 자동으로 다시
              보내지 않습니다.
              {me?.role === 'SUPER_ADMIN'
                ? ' 업체 관리 화면 등으로 확인한 뒤 처리해 주세요. 다시 보내야 하면 대시보드의 재호출을 사용합니다.'
                : ' 최고관리자에게 확인을 요청해 주세요.'}
            </p>
          )}
        </Modal>
      )}
    </div>
  );
}

const LOG_KIND: Record<string, string> = {
  REQUEST: '업체에 발송 요청',
  RESPONSE: '업체 응답',
  POLL: '결과 조회',
  WEBHOOK: '결과 수신(웹훅)',
  INTERNAL: '시스템 처리',
};
