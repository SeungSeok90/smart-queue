const timeFmt = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/** 한국 시간 HH:mm */
export function formatTime(iso: string | null): string {
  return iso ? timeFmt.format(new Date(iso)) : '–';
}

/** 경과 시간 m분 s초 */
export function formatElapsed(fromIso: string | null, nowMs: number): string {
  if (!fromIso) return '–';
  const sec = Math.max(0, Math.floor((nowMs - new Date(fromIso).getTime()) / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}분 ${String(s).padStart(2, '0')}초` : `${s}초`;
}
