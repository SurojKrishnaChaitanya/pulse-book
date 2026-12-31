import { useQuery } from '@tanstack/react-query';
import { adminGetMetricsApi } from '../../api/admin';
import { ErrorState, LoadingState } from '../../components/StateViews';
import { toApiError } from '../../lib/errors';
import { BOOKING_STATUSES } from '../../types/api';

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

export function AdminMetricsPage() {
  const metricsQuery = useQuery({
    queryKey: ['admin-metrics'],
    queryFn: () => adminGetMetricsApi(),
  });

  if (metricsQuery.isLoading) {
    return <LoadingState label="Loading metrics..." />;
  }
  if (metricsQuery.isError || !metricsQuery.data) {
    return (
      <ErrorState
        message={toApiError(metricsQuery.error).message}
        onRetry={() => void metricsQuery.refetch()}
      />
    );
  }

  const m = metricsQuery.data;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Platform metrics</h1>
        <p className="mt-1 text-sm text-slate-600">Live aggregates from MongoDB.</p>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Hold conversion rate</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-emerald-700">
            {pct(m.holdConversionRate)}
          </p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Cancellation rate</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-rose-700">
            {pct(m.cancellationRate)}
          </p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Verified doctors</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-slate-900">{m.verifiedDoctors}</p>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Pending doctors</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-amber-700">{m.pendingDoctors}</p>
        </div>
      </div>

      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="text-base font-semibold text-slate-900">Bookings by status</h2>
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {BOOKING_STATUSES.map((status) => (
            <div key={status} className="rounded-xl border border-slate-100 bg-slate-50 p-3">
              <p className="text-[11px] font-medium text-slate-500">{status.replace('_', ' ')}</p>
              <p className="mt-1 text-xl font-bold tabular-nums text-slate-900">
                {m.bookingsByStatus[status]}
              </p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
