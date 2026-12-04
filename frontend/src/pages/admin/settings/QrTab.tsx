import type { AdminEventDetail } from '@sq/shared';
import { Section } from './common';

export function QrTab({ event }: { event: AdminEventDetail }) {
  const items = [
    {
      key: 'register',
      title: '모바일 등록 QR',
      desc: '현장에 게시해 방문자가 휴대폰으로 스캔',
      url: event.registerUrl,
    },
    {
      key: 'kiosk',
      title: '태블릿 등록 주소',
      desc: '현장 태블릿에서 열어 둘 주소 (QR로 열면 편리)',
      url: event.kioskUrl,
    },
  ] as const;
  return (
    <div className="flex flex-col gap-4">
      {event.status !== 'ACTIVE' && (
        <p className="rounded-xl bg-amber-50 px-4 py-3 text-amber-900">
          {event.status === 'DRAFT'
            ? '⏸ 아직 운영 전입니다. 행사 탭에서 "운영 시작"을 눌러야 이 QR로 등록할 수 있습니다.'
            : '■ 종료된 행사입니다. 이 QR로는 등록되지 않으며, 새 행사에도 연결되지 않습니다.'}
        </p>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        {items.map((it) => (
          <Section key={it.key} title={it.title} desc={it.desc}>
            <div className="flex flex-col items-center gap-3">
              <img
                src={`/api/admin/settings/events/${event.id}/qr.png?target=${it.key}`}
                alt={`${it.title} 이미지`}
                className="aspect-square w-full max-w-64 rounded-xl ring-1 ring-slate-200"
              />
              <code
                className="w-full rounded-lg bg-slate-100 px-3 py-2 text-center text-sm break-all"
                data-testid={`url-${it.key}`}
              >
                {it.url}
              </code>
              <a
                href={`/api/admin/settings/events/${event.id}/qr.png?target=${it.key}&download=1`}
                download
                className="rounded-xl bg-brand px-5 py-3 font-semibold text-white"
              >
                PNG 다운로드
              </a>
            </div>
          </Section>
        ))}
      </div>
      <p className="text-sm text-slate-500">
        QR에는 이 행사만의 공개 ID가 들어 있습니다. 행사를 새로 만들면 QR도 새로 출력해야 합니다.
      </p>
    </div>
  );
}
