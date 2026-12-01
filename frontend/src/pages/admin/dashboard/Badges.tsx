import {
  MESSAGE_STATUS_LABEL,
  MESSAGE_TYPE_LABEL,
  QUEUE_STATUS_LABEL,
  type AdminEntry,
  type QueueStatus,
} from '@sq/shared';

const STATUS_STYLE: Record<QueueStatus, { cls: string; icon: string }> = {
  WAITING: { cls: 'bg-slate-100 text-slate-700', icon: '⏳' },
  CALLED: { cls: 'bg-amber-100 text-amber-800', icon: '📣' },
  IN_PROGRESS: { cls: 'bg-blue-100 text-blue-800', icon: '▶' },
  COMPLETED: { cls: 'bg-emerald-100 text-emerald-800', icon: '✔' },
  CANCELLED: { cls: 'bg-red-100 text-red-700', icon: '✖' },
};

export function StatusBadge({ status }: { status: QueueStatus }) {
  const s = STATUS_STYLE[status];
  return (
    <span
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-sm font-medium ${s.cls}`}
    >
      <span aria-hidden>{s.icon}</span>
      {QUEUE_STATUS_LABEL[status]}
    </span>
  );
}

const FAILED = new Set(['SMS_FAILED', 'FAILED', 'UNKNOWN', 'ALIMTALK_FAILED']);
const OK = new Set(['ALIMTALK_SUCCESS', 'SMS_SUCCESS']);

export function MessageBadge({ message }: { message: AdminEntry['lastMessage'] }) {
  if (!message) return <span className="text-slate-400">–</span>;
  const cls = FAILED.has(message.status)
    ? 'text-red-700'
    : OK.has(message.status)
      ? 'text-emerald-700'
      : 'text-slate-600';
  const icon = FAILED.has(message.status) ? '⚠' : OK.has(message.status) ? '✔' : '…';
  return (
    <span className={`whitespace-nowrap text-sm ${cls}`}>
      <span aria-hidden>{icon} </span>
      {MESSAGE_TYPE_LABEL[message.type]} · {MESSAGE_STATUS_LABEL[message.status] ?? message.status}
    </span>
  );
}
