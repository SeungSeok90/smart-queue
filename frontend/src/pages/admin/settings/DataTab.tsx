import { useState } from 'react';
import type { AdminEventDetail } from '@sq/shared';
import { apiRaw, api, ApiError } from '../../../api/client';
import { btn, Modal } from '../../../components/Modal';
import { formatKst, input, Section, type Notice } from './common';

type Danger = { kind: 'purge' | 'reset' } | { kind: 'unmasked'; type: 'queue' | 'messages' } | null;

async function download(body: object): Promise<void> {
  const res = await apiRaw('/api/admin/settings/export', {
    method: 'POST',
    body: JSON.stringify(body),
    contentType: 'application/json',
    timeoutMs: 60_000,
  });
  const name =
    /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ??
    'smart-queue.xlsx';
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function DataTab({
  event,
  onRefresh,
  notify,
}: {
  event: AdminEventDetail;
  onRefresh: () => void;
  notify: (n: Notice) => void;
}) {
  const [danger, setDanger] = useState<Danger>(null);
  const [busy, setBusy] = useState(false);
  const [confirmName, setConfirmName] = useState('');
  const [password, setPassword] = useState('');
  const [reason, setReason] = useState('');
  const closed = event.status === 'CLOSED';

  const close = () => {
    setDanger(null);
    setConfirmName('');
    setPassword('');
    setReason('');
  };

  async function run(fn: () => Promise<unknown>, ok: string) {
    setBusy(true);
    try {
      await fn();
      notify({ tone: 'ok', text: ok });
      return true;
    } catch (err) {
      notify({
        tone: 'error',
        text: err instanceof ApiError ? err.message : '처리하지 못했습니다.',
      });
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <Section
        title="엑셀 다운로드"
        desc="전화번호는 기본으로 끝 4자리만 표시됩니다. 다운로드할 때마다 기록이 남습니다."
      >
        <div className="flex flex-wrap gap-2">
          {(['queue', 'messages'] as const).map((type) => (
            <button
              key={type}
              className={`${btn.base} ${btn.outline}`}
              disabled={busy}
              onClick={() =>
                void run(() => download({ eventId: event.id, type }), '파일을 내려받았습니다.')
              }
            >
              {type === 'queue' ? '대기열 내려받기' : '메시지 내역 내려받기'}
            </button>
          ))}
          <button
            className={`${btn.base} ${btn.outline} border-red-300 text-red-700`}
            disabled={busy || !!event.purgedAt}
            onClick={() => setDanger({ kind: 'unmasked', type: 'queue' })}
          >
            전체 번호 포함 (사유 필요)
          </button>
        </div>
      </Section>

      <Section
        title="개인정보 보관"
        desc={`보유기간: 행사 종료 후 ${event.retentionDays}일 (행사 탭에서 변경). 기간이 지나면 1시간 안에 전화번호가 자동 삭제됩니다.`}
      >
        <dl className="grid gap-2 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-slate-500">행사 종료</dt>
            <dd className="font-medium">{formatKst(event.closedAt)}</dd>
          </div>
          <div>
            <dt className="text-slate-500">자동 삭제 예정</dt>
            <dd className="font-medium">
              {event.purgedAt
                ? '–'
                : event.closedAt
                  ? formatKst(
                      new Date(
                        new Date(event.closedAt).getTime() + event.retentionDays * 86_400_000,
                      ).toISOString(),
                    )
                  : '행사 종료 후 계산'}
            </dd>
          </div>
          <div>
            <dt className="text-slate-500">개인정보 삭제</dt>
            <dd className="font-medium">
              {event.purgedAt ? `✔ ${formatKst(event.purgedAt)} 삭제됨` : '보관 중'}
            </dd>
          </div>
        </dl>
      </Section>

      <Section
        title="위험 작업"
        desc="종료된 행사에서만 할 수 있으며, 되돌릴 수 없습니다. 행사명과 비밀번호를 다시 입력해야 합니다."
      >
        {!closed && (
          <p className="mb-3 text-sm text-amber-800">
            ⏸ 운영 중이거나 준비 중인 행사에서는 실행할 수 없습니다.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <button
            className={`${btn.base} ${btn.red}`}
            disabled={!closed || busy || !!event.purgedAt}
            onClick={() => setDanger({ kind: 'purge' })}
          >
            개인정보 지금 삭제
          </button>
          <button
            className={`${btn.base} ${btn.outline} border-red-300 text-red-700`}
            disabled={!closed || busy}
            onClick={() => setDanger({ kind: 'reset' })}
          >
            운영 데이터 초기화
          </button>
        </div>
      </Section>

      {danger && (
        <Modal
          title={
            danger.kind === 'purge'
              ? '개인정보를 지금 삭제할까요?'
              : danger.kind === 'reset'
                ? '운영 데이터를 초기화할까요?'
                : '전체 번호가 포함된 파일을 내려받을까요?'
          }
          onClose={close}
          footer={
            <>
              <button className={`${btn.base} ${btn.outline}`} onClick={close}>
                닫기
              </button>
              <button
                className={`${btn.base} ${btn.red}`}
                disabled={
                  busy ||
                  !password ||
                  (danger.kind === 'unmasked'
                    ? reason.trim().length < 2
                    : confirmName.trim() !== event.name)
                }
                onClick={async () => {
                  const ok =
                    danger.kind === 'unmasked'
                      ? await run(
                          () =>
                            download({
                              eventId: event.id,
                              type: danger.type,
                              unmasked: true,
                              reason,
                              password,
                            }),
                          '전체 번호 파일을 내려받았습니다. 사용 후 바로 삭제해 주세요.',
                        )
                      : await run(
                          () =>
                            api(
                              `/api/admin/settings/events/${event.id}/${danger.kind === 'purge' ? 'purge-pii' : 'reset'}`,
                              { method: 'POST', body: { confirmName, password } },
                            ),
                          danger.kind === 'purge'
                            ? '개인정보를 삭제했습니다.'
                            : '운영 데이터를 초기화했습니다.',
                        );
                  if (ok) {
                    close();
                    onRefresh();
                  } else setPassword('');
                }}
              >
                {danger.kind === 'purge' ? '삭제' : danger.kind === 'reset' ? '초기화' : '내려받기'}
              </button>
            </>
          }
        >
          {danger.kind === 'unmasked' ? (
            <>
              <p className="mb-3">
                개인정보가 그대로 담긴 파일입니다. 사유와 함께 기록이 남습니다.
              </p>
              <select
                aria-label="파일 종류"
                className={`${input} mb-3`}
                value={danger.type}
                onChange={(e) =>
                  setDanger({ kind: 'unmasked', type: e.target.value as 'queue' | 'messages' })
                }
              >
                <option value="queue">대기열</option>
                <option value="messages">메시지 내역</option>
              </select>
              <input
                aria-label="다운로드 사유"
                className={`${input} mb-3`}
                placeholder="사유 (예: 경품 발송 대상 확인)"
                maxLength={200}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </>
          ) : (
            <>
              <p className="mb-3">
                {danger.kind === 'purge'
                  ? '이 행사의 전화번호와 대기현황 링크 정보가 영구 삭제됩니다. 대기번호·시각 등 통계용 기록은 남습니다.'
                  : '이 행사의 대기·메시지·동의 기록이 모두 삭제되고 대기번호가 처음부터 시작됩니다.'}
              </p>
              <label htmlFor="dz-name" className="mb-1 block text-sm font-medium">
                행사명 입력: <b>{event.name}</b>
              </label>
              <input
                id="dz-name"
                className={`${input} mb-3`}
                value={confirmName}
                onChange={(e) => setConfirmName(e.target.value)}
              />
            </>
          )}
          <label htmlFor="dz-pw" className="mb-1 block text-sm font-medium">
            본인 비밀번호
          </label>
          <input
            id="dz-pw"
            type="password"
            autoComplete="current-password"
            className={input}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Modal>
      )}
    </div>
  );
}
