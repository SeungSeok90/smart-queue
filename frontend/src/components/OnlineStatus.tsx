import { useEffect, useState } from 'react';

/** 브라우저 네트워크 연결 상태 */
export function useOnline(): boolean {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}

/** 연결 상태 표시 (색상 + 텍스트 + 기호) */
export function OnlineBadge() {
  const online = useOnline();
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${
        online ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'
      }`}
      role="status"
    >
      <span aria-hidden>{online ? '●' : '○'}</span>
      {online ? '연결됨' : '연결 끊김'}
    </span>
  );
}
