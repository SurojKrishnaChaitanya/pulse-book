import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { cancelBookingApi, listBookingsApi } from '../../api/bookings';
import { EmptyState, ErrorState, LoadingState } from '../../components/StateViews';
import { StatusBadge } from '../../components/StatusBadge';
import { toApiError } from '../../lib/errors';
import { formatInTimezone } from '../../lib/time';

export function AdminBookingsPage() {
  const queryClient = useQueryClient();
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const bookingsQuery = useQuery({
    queryKey: ['bookings', 'admin'],
    queryFn: () => listBookingsApi({ limit: 50 }),
  });

  const cancelMutation = useMutation({
    mutationFn: ({ bookingId, reason }: { bookingId: string; reason: string }) =>
      cancelBookingApi({ bookingId, reason }),
    onSuccess: () => {
      setErrorMsg(null);
      void queryClient.invalidateQueries({ queryKey: ['bookings'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-metrics'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-audit-logs'] });
    },
    onError: (err) => setErrorMsg(toApiError(err).message),
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">All bookings</h1>
        <p className="mt-1 text-sm text-slate-600">
          Admins can override-cancel any confirmed booking by providing a reason.
        </p>
      </div>

      {errorMsg ? (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {errorMsg}
        </div>
      ) : null}

      {bookingsQuery.isLoading ? <LoadingState label="Loading bookings..." /> : null}
      {bookingsQuery.isError ? (
        <ErrorState
          message={toApiError(bookingsQuery.error).message}
          onRetry={() => void bookingsQuery.refetch()}
        />
      ) : null}
      {bookingsQuery.data && bookingsQuery.data.data.length === 0 ? (
        <EmptyState title="No bookings yet" description="Bookings will appear here once created." />
      ) : null}

      <div className="space-y-3">
        {bookingsQuery.data?.data.map((booking) => (
          <article key={booking.id} className="rounded-2xl border border-slate-200 bg-white p-4">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={booking.status} />
              <span className="text-sm font-semibold text-slate-900">
                {formatInTimezone(booking.startTime, 'UTC')}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-500">
              Booking: {booking.id} · Doctor: {booking.doctorId} · Patient: {booking.patientId}
            </p>
            {booking.cancellationReason ? (
              <p className="mt-1 text-xs text-slate-600">Reason: {booking.cancellationReason}</p>
            ) : null}

            {booking.status === 'HELD' || booking.status === 'CONFIRMED' ? (
              <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                <input
                  type="text"
                  aria-label="Cancellation reason"
                  placeholder="Cancellation reason (required for CONFIRMED)"
                  value={reasons[booking.id] ?? ''}
                  onChange={(e) =>
                    setReasons((prev) => ({ ...prev, [booking.id]: e.target.value }))
                  }
                  className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                />
                <button
                  type="button"
                  onClick={() =>
                    cancelMutation.mutate({
                      bookingId: booking.id,
                      reason: reasons[booking.id] ?? '',
                    })
                  }
                  className="rounded-lg bg-red-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-800"
                >
                  Cancel booking
                </button>
              </div>
            ) : null}
          </article>
        ))}
      </div>
    </div>
  );
}
