import { useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';

export type ConnState = 'connecting' | 'live' | 'reconnecting' | 'polling' | 'failed';

export type RealtimeAuth =
  { role: 'admin' } | { role: 'public'; publicId: string } | { role: 'entry'; token: string };

interface Handlers {
  /** 서버 알림 수신 (알림은 변경 신호일 뿐, 데이터는 REST로 다시 조회) */
  onEvent: (name: string, data: unknown) => void;
  /** 최신 상태 재조회 (연결·재연결 직후, 주기적 조회 모드) */
  onResync: () => void;
}

const FALLBACK_AFTER_MS = 30_000; // 이 시간 동안 연결되지 않으면 주기적 조회로 전환
const POLL_MS = 10_000;
/** 다시 연결해도 소용없는 오류 (권한 없음·토큰 오류 등) */
const FATAL = new Set(['NOT_FOUND', 'UNAUTHENTICATED', 'BAD_REQUEST']);

/**
 * Socket.IO 실시간 연결
 * - 자동 재접속, 재접속 시 REST로 최신 상태 재조회
 * - 연결이 오래 끊기면 주기적 REST 조회로 전환
 */
export function useRealtime(auth: RealtimeAuth | null, handlers: Handlers): ConnState {
  const [state, setState] = useState<ConnState>('connecting');
  const ref = useRef(handlers);
  useEffect(() => {
    ref.current = handlers;
  });
  const key = auth ? JSON.stringify(auth) : null;

  useEffect(() => {
    if (!key) return;
    const socket: Socket = io({
      auth: JSON.parse(key) as RealtimeAuth,
      reconnectionDelay: 1_000,
      reconnectionDelayMax: 10_000,
      timeout: 10_000,
    });
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;

    const startFallbackTimer = () => {
      if (fallbackTimer || pollTimer) return;
      fallbackTimer = setTimeout(() => {
        fallbackTimer = null;
        setState('polling');
        ref.current.onResync();
        pollTimer = setInterval(() => ref.current.onResync(), POLL_MS);
      }, FALLBACK_AFTER_MS);
    };
    const stopTimers = () => {
      if (fallbackTimer) clearTimeout(fallbackTimer);
      if (pollTimer) clearInterval(pollTimer);
      fallbackTimer = null;
      pollTimer = null;
    };

    startFallbackTimer();
    socket.on('connect', () => {
      stopTimers();
      setState('live');
      ref.current.onResync();
    });
    socket.on('disconnect', () => {
      setState((s) => (s === 'polling' ? s : 'reconnecting'));
      startFallbackTimer();
    });
    socket.on('connect_error', (err) => {
      if (FATAL.has(err.message)) {
        stopTimers();
        socket.disconnect();
        setState('failed');
        return;
      }
      setState((s) => (s === 'polling' ? s : 'reconnecting'));
      startFallbackTimer();
    });
    socket.onAny((name: string, data: unknown) => ref.current.onEvent(name, data));

    return () => {
      stopTimers();
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [key]);

  return state;
}
