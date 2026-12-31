import type { BookingStatus, VerificationStatus } from '../types/api';

const STATUS_STYLES: Record<BookingStatus | VerificationStatus, string> = {
  HELD: 'bg-amber-100 text-amber-900 border-amber-200',
  CONFIRMED: 'bg-emerald-100 text-emerald-900 border-emerald-200',
  COMPLETED: 'bg-blue-100 text-blue-900 border-blue-200',
  CANCELLED: 'bg-slate-200 text-slate-800 border-slate-300',
  EXPIRED: 'bg-rose-100 text-rose-900 border-rose-200',
  NO_SHOW: 'bg-orange-100 text-orange-900 border-orange-200',
  PENDING: 'bg-amber-100 text-amber-900 border-amber-200',
  VERIFIED: 'bg-emerald-100 text-emerald-900 border-emerald-200',
  REJECTED: 'bg-rose-100 text-rose-900 border-rose-200',
  SUSPENDED: 'bg-slate-200 text-slate-800 border-slate-300',
};

export function StatusBadge({ status }: { status: BookingStatus | VerificationStatus }) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${STATUS_STYLES[status]}`}
    >
      {status.replace('_', ' ')}
    </span>
  );
}
