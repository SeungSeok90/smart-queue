import { useState, type ChangeEvent, type FormEvent } from 'react';
import type { AdminEventDetail, EventSettings } from '@sq/shared';
import { api, apiRaw, ApiError } from '../../../api/client';
import { btn, Modal } from '../../../components/Modal';
import { Field, input, isoToLocal, localToIso, Section, Toggle, type Notice } from './common';

type Form = Omit<EventSettings, 'startsAt' | 'endsAt'> & { startsAt: string; endsAt: string };

function toForm(e: AdminEventDetail): Form {
  return {
    name: e.name,
    boothName: e.boothName,
    startsAt: isoToLocal(e.startsAt),
    endsAt: isoToLocal(e.endsAt),
    noticeText: e.noticeText,
    primaryColor: e.primaryColor,
    averageServiceMinutes: e.averageServiceMinutes,
    maxWaitingCount: e.maxWaitingCount,
    ticketStartNumber: e.ticketStartNumber,
    allowReregisterAfterComplete: e.allowReregisterAfterComplete,
    allowReregisterAfterCancel: e.allowReregisterAfterCancel,
    kioskResetSeconds: e.kioskResetSeconds,
    sendCancelMessage: e.sendCancelMessage,
    maxMessagesPerEvent: e.maxMessagesPerEvent,
    maxRecallsPerEntry: e.maxRecallsPerEntry,
    retentionDays: e.retentionDays,
    consentVersion: e.consentVersion,
    consentText: e.consentText,
  };
}

export function EventTab({
  event,
  onChanged,
  notify,
}: {
  event: AdminEventDetail;
  onChanged: (e: AdminEventDetail) => void;
  notify: (n: Notice) => void;
}) {
  const [form, setForm] = useState<Form>(() => toForm(event));
  const [busy, setBusy] = useState(false);
  const [closing, setClosing] = useState(false);
  const [password, setPassword] = useState('');
  const closed = event.status === 'CLOSED';
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));
  const num = (k: keyof Form) => (e: ChangeEvent<HTMLInputElement>) =>
    set(k, Number(e.target.value) as never);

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

  async function save(e: FormEvent) {
    e.preventDefault();
    const body: Partial<EventSettings> = {
      ...form,
      startsAt: localToIso(form.startsAt),
      endsAt: localToIso(form.endsAt),
    };
    if (event.ticketStartLocked) delete body.ticketStartNumber;
    // 문자 관련 값은 문자 탭에서 따로 저장
    delete body.sendCancelMessage;
    delete body.maxMessagesPerEvent;
    delete body.maxRecallsPerEntry;
    const r = await run(
      () =>
        api<AdminEventDetail>(`/api/admin/settings/events/${event.id}`, { method: 'PATCH', body }),
      '저장했습니다.',
    );
    if (r) {
      onChanged(r);
      setForm(toForm(r));
    }
  }

  async function upload(kind: 'logo' | 'background', file: File | undefined) {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024)
      return notify({ tone: 'error', text: '이미지는 2MB 이하만 올릴 수 있습니다.' });
    const r = await run(
      async () => {
        const res = await apiRaw(`/api/admin/settings/events/${event.id}/assets/${kind}`, {
          method: 'PUT',
          body: file,
          contentType: file.type || 'application/octet-stream',
        });
        return ((await res.json()) as { data: AdminEventDetail }).data;
      },
      kind === 'logo' ? '로고를 올렸습니다.' : '배경 이미지를 올렸습니다.',
    );
    if (r) onChanged(r);
  }

  async function removeImage(kind: 'logo' | 'background') {
    const r = await run(
      () =>
        api<AdminEventDetail>(`/api/admin/settings/events/${event.id}/assets/${kind}`, {
          method: 'DELETE',
        }),
      '이미지를 지웠습니다.',
    );
    if (r) onChanged(r);
  }

  return (
    <form onSubmit={save} className="flex flex-col gap-4">
      {closed && (
        <p className="rounded-xl bg-slate-100 px-4 py-3 text-slate-700">
          ■ 종료된 행사는 수정할 수 없습니다. 데이터 탭에서 내려받기·개인정보 삭제를 할 수 있습니다.
        </p>
      )}
      <fieldset disabled={closed || busy} className="flex flex-col gap-4">
        <Section title="기본 정보">
          <div className="grid gap-4 md:grid-cols-2">
            <Field id="ev-name" label="행사명">
              <input
                id="ev-name"
                className={input}
                value={form.name}
                maxLength={100}
                onChange={(e) => set('name', e.target.value)}
                required
              />
            </Field>
            <Field
              id="ev-booth"
              label="체험부스명"
              hint="문자에도 들어갑니다. 짧을수록 단문(SMS)으로 보내기 쉽습니다."
            >
              <input
                id="ev-booth"
                className={input}
                value={form.boothName}
                maxLength={100}
                onChange={(e) => set('boothName', e.target.value)}
                required
              />
            </Field>
            <Field id="ev-start" label="운영 시작 (한국 시간)">
              <input
                id="ev-start"
                type="datetime-local"
                className={input}
                value={form.startsAt}
                onChange={(e) => set('startsAt', e.target.value)}
                required
              />
            </Field>
            <Field
              id="ev-end"
              label="운영 종료 (한국 시간)"
              hint="이 시각이 지나면 신규 등록이 자동으로 막힙니다."
            >
              <input
                id="ev-end"
                type="datetime-local"
                className={input}
                value={form.endsAt}
                onChange={(e) => set('endsAt', e.target.value)}
                required
              />
            </Field>
          </div>
        </Section>

        <Section title="화면 디자인" desc="태블릿·모바일·대기현황 화면에 적용됩니다.">
          <div className="grid gap-4 md:grid-cols-2">
            <Field id="ev-color" label="메인 컬러">
              <div className="flex gap-2">
                <input
                  id="ev-color"
                  type="color"
                  className="h-11 w-16 rounded-lg border border-slate-300"
                  value={form.primaryColor}
                  onChange={(e) => set('primaryColor', e.target.value.toUpperCase())}
                />
                <input
                  aria-label="컬러 코드"
                  className={input}
                  value={form.primaryColor}
                  maxLength={7}
                  onChange={(e) => set('primaryColor', e.target.value)}
                  pattern="#[0-9A-Fa-f]{6}"
                />
              </div>
            </Field>
            <Field id="ev-notice" label="방문 안내 문구">
              <input
                id="ev-notice"
                className={input}
                value={form.noticeText}
                maxLength={500}
                placeholder="예: 호출 후 5분 이내에 부스로 와 주세요."
                onChange={(e) => set('noticeText', e.target.value)}
              />
            </Field>
            {(['logo', 'background'] as const).map((kind) => {
              const url = kind === 'logo' ? event.logoUrl : event.backgroundUrl;
              return (
                <Field
                  key={kind}
                  id={`ev-${kind}`}
                  label={kind === 'logo' ? '행사 로고' : '배경 이미지'}
                  hint="PNG·JPG·WebP, 2MB 이하"
                >
                  <div className="flex items-center gap-3">
                    <div className="flex h-16 w-24 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-slate-100 ring-1 ring-slate-200">
                      {url ? (
                        <img src={url} alt="" className="max-h-full max-w-full object-contain" />
                      ) : (
                        <span className="text-xs text-slate-400">없음</span>
                      )}
                    </div>
                    <input
                      id={`ev-${kind}`}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="min-w-0 text-sm"
                      onChange={(e) => void upload(kind, e.target.files?.[0])}
                    />
                    {url && (
                      <button
                        type="button"
                        className="shrink-0 text-sm text-red-700 underline"
                        onClick={() => void removeImage(kind)}
                      >
                        지우기
                      </button>
                    )}
                  </div>
                </Field>
              );
            })}
          </div>
        </Section>

        <Section title="대기열">
          <div className="grid gap-4 md:grid-cols-3">
            <Field id="ev-avg" label="평균 이용시간 (분)" hint="예상 대기시간 계산에 사용">
              <input
                id="ev-avg"
                type="number"
                min={1}
                max={120}
                className={input}
                value={form.averageServiceMinutes}
                onChange={num('averageServiceMinutes')}
              />
            </Field>
            <Field id="ev-max" label="최대 대기 인원" hint="대기 중 인원 기준">
              <input
                id="ev-max"
                type="number"
                min={1}
                max={10000}
                className={input}
                value={form.maxWaitingCount}
                onChange={num('maxWaitingCount')}
              />
            </Field>
            <Field
              id="ev-start-no"
              label="대기번호 시작값"
              hint={
                event.ticketStartLocked
                  ? '첫 등록 이후에는 바꿀 수 없습니다.'
                  : '첫 등록 전까지만 바꿀 수 있습니다.'
              }
            >
              <input
                id="ev-start-no"
                type="number"
                min={1}
                className={input}
                value={form.ticketStartNumber}
                disabled={event.ticketStartLocked}
                onChange={num('ticketStartNumber')}
              />
            </Field>
            <Field id="ev-kiosk" label="태블릿 완료 화면 유지 (초)">
              <input
                id="ev-kiosk"
                type="number"
                min={3}
                max={60}
                className={input}
                value={form.kioskResetSeconds}
                onChange={num('kioskResetSeconds')}
              />
            </Field>
            <div className="md:col-span-2">
              <Toggle
                id="ev-rereg-c"
                label="이용 완료 후 같은 번호로 다시 등록 허용"
                checked={form.allowReregisterAfterComplete}
                onChange={(v) => set('allowReregisterAfterComplete', v)}
              />
              <Toggle
                id="ev-rereg-x"
                label="취소 후 같은 번호로 다시 등록 허용"
                checked={form.allowReregisterAfterCancel}
                onChange={(v) => set('allowReregisterAfterCancel', v)}
              />
            </div>
          </div>
        </Section>

        <Section
          title="개인정보"
          desc="동의 문구와 보유기간은 운영자가 확정해야 합니다. 문구를 바꾸면 버전도 바꿔 주세요."
        >
          <div className="grid gap-4 md:grid-cols-[1fr_3fr]">
            <div className="flex flex-col gap-4">
              <Field id="ev-cv" label="동의서 버전">
                <input
                  id="ev-cv"
                  className={input}
                  value={form.consentVersion}
                  maxLength={20}
                  onChange={(e) => set('consentVersion', e.target.value)}
                />
              </Field>
              <Field
                id="ev-ret"
                label="보유기간 (행사 종료 후 일)"
                hint="지나면 전화번호를 자동 삭제"
              >
                <input
                  id="ev-ret"
                  type="number"
                  min={1}
                  max={365}
                  className={input}
                  value={form.retentionDays}
                  onChange={num('retentionDays')}
                />
              </Field>
            </div>
            <Field id="ev-ct" label="개인정보 수집·이용 동의 문구">
              <textarea
                id="ev-ct"
                rows={7}
                className={input}
                value={form.consentText}
                maxLength={5000}
                onChange={(e) => set('consentText', e.target.value)}
              />
            </Field>
          </div>
        </Section>
      </fieldset>

      <div className="flex flex-wrap items-center justify-end gap-2">
        {event.status === 'DRAFT' && (
          <button
            type="button"
            className={`${btn.base} ${btn.green}`}
            disabled={busy}
            onClick={async () => {
              const r = await run(
                () =>
                  api<AdminEventDetail>(`/api/admin/settings/events/${event.id}/activate`, {
                    method: 'POST',
                  }),
                '운영을 시작했습니다. 이제 등록을 받을 수 있습니다.',
              );
              if (r) onChanged(r);
            }}
          >
            ● 운영 시작
          </button>
        )}
        {event.status === 'ACTIVE' && (
          <button
            type="button"
            className={`${btn.base} ${btn.red}`}
            disabled={busy}
            onClick={() => setClosing(true)}
          >
            ■ 운영 종료
          </button>
        )}
        {!closed && (
          <button type="submit" className={`${btn.base} ${btn.primary} min-w-32`} disabled={busy}>
            {busy ? '저장 중…' : '저장'}
          </button>
        )}
      </div>

      {closing && (
        <Modal
          title="운영을 종료할까요?"
          onClose={() => setClosing(false)}
          footer={
            <>
              <button
                type="button"
                className={`${btn.base} ${btn.outline}`}
                onClick={() => setClosing(false)}
              >
                닫기
              </button>
              <button
                type="button"
                className={`${btn.base} ${btn.red}`}
                disabled={busy || !password}
                onClick={async () => {
                  const r = await run(
                    () =>
                      api<AdminEventDetail>(`/api/admin/settings/events/${event.id}/close`, {
                        method: 'POST',
                        body: { password },
                      }),
                    '운영을 종료했습니다.',
                  );
                  setPassword('');
                  if (r) {
                    setClosing(false);
                    onChanged(r);
                  }
                }}
              >
                운영 종료
              </button>
            </>
          }
        >
          <p className="mb-3">
            신규 등록이 막히고, 남은 대기자는 모두 <b>"행사 종료"로 취소</b>됩니다. 취소 문자는
            보내지 않습니다. 되돌릴 수 없습니다.
          </p>
          <label htmlFor="close-pw" className="mb-1 block text-sm font-medium">
            본인 비밀번호 확인
          </label>
          <input
            id="close-pw"
            type="password"
            autoComplete="current-password"
            className={input}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Modal>
      )}
    </form>
  );
}
