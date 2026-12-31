import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  cancelBookingApi,
  completeBookingApi,
  listBookingsApi,
  markNoShowApi,
} from '../../api/bookings';
import { getMyDoctorProfileApi } from '../../api/doctors';
import { EmptyState, ErrorState, LoadingState } from '../../components/StateViews';
import { StatusBadge } from '../../components/StatusBadge';
import { toApiError } from '../../lib/errors';
import { formatInTimezone } from '../../lib/time';

export function DoctorSchedulePage() {
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);

  const profileQuery = useQuery({
    queryKey: ['doctor-me-profile'],
    queryFn: getMyDoctorProfileApi,
  });

  const bookingsQuery = useQuery({
    queryKey: ['bookings', 'doctor'],
    queryFn: () => listBookingsApi({ limit: 50 }),
  });

  const onSuccess = () => {
    setActionError(null);
    void queryClient.invalidateQueries({ queryKey: ['bookings'] });
  };
  const onError = (err: unknown) => setActionError(toApiError(err).message);

  const cancelMutation = useMutation({
    mutationFn: (bookingId: string) =>
      cancelBookingApi({ bookingId, reason: 'Cancelled by doctor' }),
    onSuccess,
    onError,
  });
  const completeMutation = useMutation({ mutationFn: completeBookingApi, onSuccess, onError });
  const noShowMutation = useMutation({ mutationFn: markNoShowApi, onSuccess, onError });

  const tz = profileQuery.data?.timezone ?? 'UTC';

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Doctor schedule</h1>
        <p className="mt-1 text-sm text-slate-600">
          Times shown in your clinic timezone (<strong>{tz}</strong>).
        </p>
      </div>

      {actionError ? (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {actionError}
        </div>
      ) : null}

      {bookingsQuery.isLoading ? <LoadingState label="Loading schedule..." /> : null}
      {bookingsQuery.isError ? (
        <ErrorState
          message={toApiError(bookingsQuery.error).message}
          onRetry={() => void bookingsQuery.refetch()}
        />
      ) : null}

      {bookingsQuery.data && bookingsQuery.data.data.length === 0 ? (
        <EmptyState
          title="No appointments scheduled"
          description="Bookings from patients will appear here."
        />
      ) : null}

      <div className="space-y-3">
        {bookingsQuery.data?.data.map((booking) => (
          <article
            key={booking.id}
            className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between"
          >
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge status={booking.status} />
                <span className="text-sm font-semibold text-slate-900">
                  {formatInTimezone(booking.startTime, tz)}
                </span>
              </div>
              {booking.visitReason ? (
                <p className="mt-1 text-sm text-slate-700">Visit reason: {booking.visitReason}</p>
              ) : null}
              <p className="mt-0.5 text-xs text-slate-500">Booking ID: {booking.id}</p>
            </div>

            <div className="flex flex-wrap gap-2">
              {booking.status === 'CONFIRMED' ? (
                <>
                  <button
                    type="button"
                    onClick={() => completeMutation.mutate(booking.id)}
                    className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
                  >
                    Mark completed
                  </button>
                  <button
                    type="button"
                    onClick={() => noShowMutation.mutate(booking.id)}
                    className="rounded-lg border border-orange-300 px-3 py-1.5 text-xs font-medium text-orange-800 hover:bg-orange-50"
                  >
                    No-show
                  </button>
                </>
              ) : null}
              {booking.status === 'HELD' || booking.status === 'CONFIRMED' ? (
                <button
                  type="button"
                  onClick={() => cancelMutation.mutate(booking.id)}
                  className="rounded-lg border border-red-300 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50"
                >
                  Cancel
                </button>
              ) : null}
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
