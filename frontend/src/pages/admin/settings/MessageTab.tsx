import { useEffect, useState } from 'react';
import {
  channelFor,
  renderText,
  smsBytes,
  SMS_MAX_BYTES,
  type AdminEventDetail,
  type MessageSettingsView,
  type MessageTexts,
} from '@sq/shared';
import { api, ApiError } from '../../../api/client';
import { btn, Modal } from '../../../components/Modal';
import { Field, input, Section, Toggle, type Notice } from './common';

const SAMPLE_TOKEN = 'Ab3dE9kQ2xLmP7rT5vW1yZ';
const LABEL: Record<keyof MessageTexts, string> = {
  REGISTERED: '등록 완료 문자',
  CALLED: '호출 문자 (재호출도 같은 문구)',
  CANCELLED: '취소 안내 문자',
};
const MODE_LABEL = {
  MOCK: { title: '가짜 발송', desc: '실제 문자를 보내지 않고 결과만 기록 (개발·리허설용)' },
  TEST: {
    title: '테스트 번호에만 발송',
    desc: '아래 테스트 번호로만 실제 발송, 나머지는 보내지 않음',
  },
  LIVE: { title: '실제 발송', desc: '모든 방문자에게 실제 문자 발송 (요금 발생)' },
} as const;
const SCENARIO_LABEL: Record<string, string> = {
  SUCCESS: '항상 성공',
  FAIL: '수신 실패',
  REJECTED: '접수 거부',
  TIMEOUT: '응답 없음 (업체는 접수)',
  TIMEOUT_LOST: '응답 없음 (업체 기록 없음)',
  DELAYED: '결과 지연',
  WEBHOOK_DUP: '결과 알림 중복',
  WEBHOOK_REORDER: '결과 알림 순서 뒤바뀜',
};

export function MessageTab({
  event,
  onChanged,
  notify,
}: {
  event: AdminEventDetail;
  onChanged: (e: AdminEventDetail) => void;
  notify: (n: Notice) => void;
}) {
  const [texts, setTexts] = useState<MessageTexts | null>(null);
  const [settings, setSettings] = useState<MessageSettingsView | null>(null);
  const [policy, setPolicy] = useState({
    sendCancelMessage: event.sendCancelMessage,
    maxMessagesPerEvent: event.maxMessagesPerEvent,
    maxRecallsPerEntry: event.maxRecallsPerEntry,
  });
  const [recipients, setRecipients] = useState('');
  const [busy, setBusy] = useState(false);
  const [liveConfirm, setLiveConfirm] = useState(false);
  const [password, setPassword] = useState('');
  const closed = event.status === 'CLOSED';

  useEffect(() => {
    let off = false;
    Promise.all([
      api<MessageTexts>(`/api/admin/settings/events/${event.id}/message-texts`),
      api<MessageSettingsView>('/api/admin/settings/message-settings'),
    ])
      .then(([t, s]) => {
        if (off) return;
        setTexts(t);
        setSettings(s);
      })
      .catch((err: unknown) =>
        notify({
          tone: 'error',
          text: err instanceof ApiError ? err.message : '문자 설정을 불러오지 못했습니다.',
        }),
      );
    return () => {
      off = true;
    };
  }, [event.id, notify]);

  async function run<T>(fn: () => Promise<T>, ok: string): Promise<T | null> {
    setBusy(true);
    try {
      const r = await fn();
      notify({ tone: 'ok', text: ok });
      return r;
    } catch (err) {
      notify({
        tone: 'error',
        text: err instanceof ApiError ? err.message : '처리하지 못했습니다.',
      });
      return null;
    } finally {
      setBusy(false);
    }
  }

  if (!texts || !settings) return <p className="text-slate-500">불러오는 중…</p>;

  const link = `${settings.publicBaseUrl.replace(/\/$/, '')}/q/${SAMPLE_TOKEN}`;
  const preview = (k: keyof MessageTexts) =>
    renderText(texts[k], {
      booth: event.boothName,
      event: event.name,
      ticket: 127,
      link: k === 'CANCELLED' ? null : link,
    });
  const missingLink = (['REGISTERED', 'CALLED'] as const).filter(
    (k) => !texts[k].includes('{link}'),
  );

  async function changeMode(mode: 'MOCK' | 'TEST' | 'LIVE', pw?: string) {
    const r = await run(
      () =>
        api<MessageSettingsView>('/api/admin/settings/message-settings', {
          method: 'PATCH',
          body: { mode, password: pw },
        }),
      `발송 모드를 "${MODE_LABEL[mode].title}"(으)로 바꿨습니다.`,
    );
    if (r) setSettings(r);
  }

  return (
    <div className="flex flex-col gap-4">
      <Section
        title="문자 문구"
        desc="변수: {booth} 부스명 · {ticket} 대기번호 · {link} 대기현황 링크 · {event} 행사명. 미리보기는 대기번호 127번, 실제 링크 길이로 계산합니다."
      >
        <div className="flex flex-col gap-5">
          {(Object.keys(LABEL) as (keyof MessageTexts)[]).map((k) => {
            const p = preview(k);
            const bytes = smsBytes(p);
            const ch = channelFor(p);
            return (
              <div key={k} className="grid gap-3 md:grid-cols-2">
                <Field id={`txt-${k}`} label={LABEL[k]}>
                  <textarea
                    id={`txt-${k}`}
                    rows={3}
                    className={input}
                    value={texts[k]}
                    disabled={closed}
                    maxLength={1000}
                    onChange={(e) => setTexts({ ...texts, [k]: e.target.value })}
                  />
                </Field>
                <div className="min-w-0">
                  <p className="mb-1 text-sm font-medium text-slate-700">미리보기</p>
                  <div
                    className="rounded-2xl rounded-bl-sm bg-slate-100 px-3 py-2 text-sm break-all"
                    data-testid={`preview-${k}`}
                  >
                    {p}
                  </div>
                  <div className="mt-2 flex items-center gap-2 text-sm">
                    <span
                      className={`rounded-full px-2 py-0.5 font-bold ${ch === 'SMS' ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-700'}`}
                      data-testid={`channel-${k}`}
                    >
                      {ch === 'SMS' ? '단문 SMS' : '장문 LMS'}
                    </span>
                    <span className="tabular-nums">
                      {bytes} / {SMS_MAX_BYTES}바이트
                    </span>
                    {ch === 'LMS' && (
                      <span className="text-red-700">
                        요금이 더 비쌉니다. 문구나 부스명을 줄여 보세요.
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
          {missingLink.length > 0 && (
            <p className="rounded-xl bg-red-50 px-4 py-2 text-red-700" role="alert">
              ⚠ 등록 완료·호출 문자에는 대기현황 링크 {'{link}'}가 들어가야 합니다.
            </p>
          )}
          {!closed && (
            <div className="flex justify-end">
              <button
                className={`${btn.base} ${btn.primary}`}
                disabled={busy || missingLink.length > 0}
                onClick={async () => {
                  const r = await run(
                    () =>
                      api<MessageTexts>(`/api/admin/settings/events/${event.id}/message-texts`, {
                        method: 'PUT',
                        body: texts,
                      }),
                    '문자 문구를 저장했습니다.',
                  );
                  if (r) setTexts(r);
                }}
              >
                문구 저장
              </button>
            </div>
          )}
        </div>
      </Section>

      <Section title="발송 정책" desc="이 행사에만 적용됩니다.">
        <div className="grid gap-4 md:grid-cols-3">
          <div className="md:col-span-3">
            <Toggle
              id="pol-cancel"
              label="취소 시 취소 안내 문자 보내기 (링크 없음)"
              checked={policy.sendCancelMessage}
              disabled={closed}
              onChange={(v) => setPolicy({ ...policy, sendCancelMessage: v })}
            />
          </div>
          <Field id="pol-max" label="행사 최대 발송 건수" hint="넘으면 더 보내지 않음 (비용 보호)">
            <input
              id="pol-max"
              type="number"
              min={0}
              className={input}
              disabled={closed}
              value={policy.maxMessagesPerEvent}
              onChange={(e) =>
                setPolicy({ ...policy, maxMessagesPerEvent: Number(e.target.value) })
              }
            />
          </Field>
          <Field id="pol-recall" label="1명당 재호출 횟수 제한">
            <input
              id="pol-recall"
              type="number"
              min={0}
              max={10}
              className={input}
              disabled={closed}
              value={policy.maxRecallsPerEntry}
              onChange={(e) => setPolicy({ ...policy, maxRecallsPerEntry: Number(e.target.value) })}
            />
          </Field>
          {!closed && (
            <div className="flex items-end justify-end">
              <button
                className={`${btn.base} ${btn.primary}`}
                disabled={busy}
                onClick={async () => {
                  const r = await run(
                    () =>
                      api<AdminEventDetail>(`/api/admin/settings/events/${event.id}`, {
                        method: 'PATCH',
                        body: policy,
                      }),
                    '발송 정책을 저장했습니다.',
                  );
                  if (r) onChanged(r);
                }}
              >
                정책 저장
              </button>
            </div>
          )}
        </div>
      </Section>

      <Section title="발송 모드" desc="모든 행사에 공통으로 적용됩니다.">
        <div className="grid gap-3 md:grid-cols-3">
          {(['MOCK', 'TEST', 'LIVE'] as const).map((m) => {
            const active = settings.mode === m;
            const disabled = busy || active || (m === 'LIVE' && !settings.liveAllowed);
            return (
              <button
                key={m}
                type="button"
                disabled={disabled}
                onClick={() => (m === 'LIVE' ? setLiveConfirm(true) : void changeMode(m))}
                className={`rounded-2xl p-4 text-left ring-2 disabled:cursor-not-allowed ${active ? 'bg-brand text-white ring-brand' : 'bg-white ring-slate-200 disabled:opacity-50'}`}
                aria-pressed={active}
              >
                <b className="block">
                  {active ? '● ' : '○ '}
                  {MODE_LABEL[m].title}
                </b>
                <span className={`text-sm ${active ? 'text-white/90' : 'text-slate-500'}`}>
                  {MODE_LABEL[m].desc}
                </span>
                {m === 'LIVE' && !settings.liveAllowed && (
                  <span className="mt-1 block text-xs text-red-700">
                    서버 설정(MESSAGE_LIVE_ALLOWED)에서 허용되지 않음
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <p className="mt-3 text-sm text-slate-600">
          발송 업체:{' '}
          <b>{settings.provider ?? (settings.mode === 'MOCK' ? '가짜 발송' : '미설정')}</b>
          {settings.mode !== 'MOCK' && !settings.provider && (
            <span className="text-red-700">
              {' '}
              · 업체가 정해지지 않아 테스트·실제 모드에서는 문자가 "발송 불가"로 기록됩니다.
            </span>
          )}
          <span className="text-slate-400">
            {' '}
            (사용 가능: {settings.availableProviders.join(', ')}, 실제 업체는 확정 후 추가)
          </span>
        </p>

        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <Field
            id="test-nums"
            label="테스트 수신 번호 (한 줄에 하나, 최대 20개)"
            hint={`현재: ${settings.testRecipientsMasked.join(', ') || '없음'} · 번호는 해시로만 저장됩니다.`}
          >
            <textarea
              id="test-nums"
              rows={3}
              className={input}
              value={recipients}
              placeholder="010-0000-0000"
              onChange={(e) => setRecipients(e.target.value)}
            />
            <button
              className={`${btn.base} ${btn.outline} mt-2`}
              disabled={busy || !recipients.trim()}
              onClick={async () => {
                const list = recipients
                  .split(/[\n,]/)
                  .map((s) => s.trim())
                  .filter(Boolean);
                const r = await run(
                  () =>
                    api<MessageSettingsView>('/api/admin/settings/message-settings', {
                      method: 'PATCH',
                      body: { testRecipients: list },
                    }),
                  '테스트 번호를 저장했습니다.',
                );
                if (r) {
                  setSettings(r);
                  setRecipients('');
                }
              }}
            >
              테스트 번호 저장 (기존 목록 교체)
            </button>
          </Field>
          {settings.mode === 'MOCK' && (
            <Field
              id="mock-sc"
              label="가짜 발송 결과 (리허설용)"
              hint="실제 문자는 나가지 않습니다."
            >
              <select
                id="mock-sc"
                className={input}
                value={settings.mockScenario}
                disabled={busy}
                onChange={async (e) => {
                  const r = await run(
                    () =>
                      api<MessageSettingsView>('/api/admin/settings/message-settings', {
                        method: 'PATCH',
                        body: { mockScenario: e.target.value },
                      }),
                    '가짜 발송 결과를 바꿨습니다.',
                  );
                  if (r) setSettings(r);
                }}
              >
                {settings.mockScenarios.map((s) => (
                  <option key={s} value={s}>
                    {SCENARIO_LABEL[s] ?? s}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </div>
      </Section>

      {liveConfirm && (
        <Modal
          title="실제 발송으로 바꿀까요?"
          onClose={() => setLiveConfirm(false)}
          footer={
            <>
              <button
                className={`${btn.base} ${btn.outline}`}
                onClick={() => setLiveConfirm(false)}
              >
                닫기
              </button>
              <button
                className={`${btn.base} ${btn.red}`}
                disabled={busy || !password}
                onClick={async () => {
                  await changeMode('LIVE', password);
                  setPassword('');
                  setLiveConfirm(false);
                }}
              >
                실제 발송 시작
              </button>
            </>
          }
        >
          <p className="mb-3">
            이후 등록·호출하는 모든 방문자에게 실제 문자가 발송되고 요금이 발생합니다.
          </p>
          <label htmlFor="live-pw" className="mb-1 block text-sm font-medium">
            본인 비밀번호 확인
          </label>
          <input
            id="live-pw"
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
