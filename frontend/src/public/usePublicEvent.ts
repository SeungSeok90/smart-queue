import { useCallback, useEffect, useState } from 'react';
import type { PublicEvent, PublicRealtimePayload, PublicStatus } from '@sq/shared';
import { api, ApiError } from '../api/client';
import { useRealtime } from '../realtime/useRealtime';

/** 실시간 연결 보조용 안전 갱신 주기 */
const SAFETY_REFRESH_MS = 60_000;

export type LoadState =
  | { kind: 'loading' }
  | { kind: 'not-found' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; event: PublicEvent };

/** URL의 ?e= 값으로 행사 정보와 공개 통계를 불러옵니다. */
export function usePublicEvent(publicId: string | null) {
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [status, setStatus] = useState<PublicStatus | null>(null);

  const refreshStatus = useCallback(async () => {
    if (!publicId) return;
    try {
      setStatus(
        await api<PublicStatus>(`/api/public/events/${encodeURIComponent(publicId)}/status`),
      );
    } catch {
      // 통계 조회 실패는 화면에 이전 값을 유지 (연결 상태 배지로 안내)
    }
  }, [publicId]);

  useEffect(() => {
    if (!publicId) return;
    let cancelled = false;
    api<PublicEvent>(`/api/public/events/${encodeURIComponent(publicId)}`)
      .then((event) => {
        if (cancelled) return;
        // 행사 메인 컬러 적용 (서버에서 #RRGGBB 형식만 저장)
        if (/^#[0-9A-Fa-f]{6}$/.test(event.primaryColor)) {
          document.documentElement.style.setProperty('--color-brand', event.primaryColor);
        }
        document.title = `${event.name} · ${event.boothName}`;
        setState({ kind: 'ready', event });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.code === 'NOT_FOUND') setState({ kind: 'not-found' });
        else
          setState({
            kind: 'error',
            message: err instanceof ApiError ? err.message : '행사 정보를 불러오지 못했습니다.',
          });
      });
    const loadStatus = () =>
      api<PublicStatus>(`/api/public/events/${encodeURIComponent(publicId)}/status`)
        .then((s) => {
          if (!cancelled) setStatus(s);
        })
        .catch(() => undefined);
    const timer = setInterval(() => void loadStatus(), SAFETY_REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [publicId]);

  // 실시간: 서버가 보내는 공개 통계를 그대로 반영, 연결·재연결 시 재조회
  const conn = useRealtime(
    publicId && state.kind === 'ready' ? { role: 'public', publicId } : null,
    {
      onEvent: (_name, data) => {
        const payload = data as PublicRealtimePayload | undefined;
        if (payload?.status) setStatus(payload.status);
      },
      onResync: () => void refreshStatus(),
    },
  );

  // ?e= 값이 없으면 조회하지 않고 바로 "찾을 수 없음"
  return {
    state: publicId ? state : ({ kind: 'not-found' } as LoadState),
    status,
    refreshStatus,
    conn,
  };
}

export const CLOSED_REASON_TEXT: Record<NonNullable<PublicStatus['closedReason']>, string> = {
  CLOSED: '현재 등록을 받지 않는 행사입니다.',
  NOT_STARTED: '아직 대기 등록 시간이 아닙니다.',
  ENDED: '대기 등록이 마감되었습니다.',
  PAUSED: '현재 신규 대기 등록이 일시 중지되었습니다.',
  FULL: '대기 인원이 가득 찼습니다. 잠시 후 다시 시도해 주세요.',
};
