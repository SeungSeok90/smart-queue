import { useOnline } from '../components/OnlineStatus';
import type { ConnState } from './useRealtime';

const VIEW: Record<ConnState, { text: string; icon: string; cls: string }> = {
  live: { text: '실시간 연결됨', icon: '●', cls: 'bg-emerald-50 text-emerald-700' },
  connecting: { text: '연결 중', icon: '◌', cls: 'bg-slate-100 text-slate-600' },
  reconnecting: { text: '재연결 중', icon: '◌', cls: 'bg-amber-50 text-amber-800' },
  polling: { text: '주기적 갱신 중', icon: '↻', cls: 'bg-amber-50 text-amber-800' },
  failed: { text: '실시간 연결 불가', icon: '○', cls: 'bg-red-50 text-red-700' },
};

/** 네트워크 + 실시간 연결 상태 표시 (색상 + 기호 + 텍스트) */
export function ConnectionBadge({ state }: { state: ConnState }) {
  const online = useOnline();
  const v = online
    ? VIEW[state]
    : { text: '인터넷 연결 끊김', icon: '○', cls: 'bg-red-50 text-red-700' };
  return (
    <span
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${v.cls}`}
      role="status"
      data-testid="connection-badge"
    >
      <span aria-hidden>{v.icon}</span>
      {v.text}
    </span>
  );
}
