import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { cancelBookingApi, confirmBookingApi, listBookingsApi } from '../../api/bookings';
import { CountdownTimer } from '../../components/CountdownTimer';
import { EmptyState, ErrorState, LoadingState } from '../../components/StateViews';
import { StatusBadge } from '../../components/StatusBadge';
import { useViewerTimezone } from '../../hooks/useViewerTimezone';
import { toApiError } from '../../lib/errors';
import { formatInTimezone } from '../../lib/time';
import type { BookingStatus } from '../../types/api';

const STATUS_OPTIONS: (BookingStatus | '')[] = [
  '',
  'HELD',
  'CONFIRMED',
  'COMPLETED',
  'CANCELLED',
  'EXPIRED',
  'NO_SHOW',
];

export function PatientBookingsPage() {
  const viewerTz = useViewerTimezone();
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<BookingStatus | ''>('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [visitReasons, setVisitReasons] = useState<Record<string, string>>({});

  const bookingsQuery = useQuery({
    queryKey: ['bookings', 'patient', statusFilter],
    queryFn: () =>
      listBookingsApi({
        ...(statusFilter ? { status: statusFilter } : {}),
        limit: 50,
      }),
  });

  const confirmMutation = useMutation({
    mutationFn: (bookingId: string) =>
      confirmBookingApi({ bookingId, visitReason: visitReasons[bookingId] ?? '' }),
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ['bookings'] });
      void queryClient.invalidateQueries({ queryKey: ['my-active-holds'] });
    },
    onError: (err) => {
      setActionError(toApiError(err).message);
      void queryClient.invalidateQueries({ queryKey: ['bookings'] });
    },
  });

  const cancelMutation = useMutation({
    mutationFn: (bookingId: string) =>
      cancelBookingApi({ bookingId, reason: 'Cancelled by patient' }),
    onSuccess: () => {
      setActionError(null);
      void queryClient.invalidateQueries({ queryKey: ['bookings'] });
      void queryClient.invalidateQueries({ queryKey: ['my-active-holds'] });
      void queryClient.invalidateQueries({ queryKey: ['slots'] });
    },
    onError: (err) => {
      setActionError(toApiError(err).message);
    },
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">My bookings</h1>
          <p className="mt-1 text-sm text-slate-600">
            Times shown in <strong>{viewerTz}</strong>.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <label htmlFor="patient-status-filter" className="text-xs font-medium text-slate-600">
            Status
          </label>
          <select
            id="patient-status-filter"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as BookingStatus | '')}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
          >
            {STATUS_OPTIONS.map((status) => (
              <option key={status || 'ALL'} value={status}>
                {status ? status.replace('_', ' ') : 'All statuses'}
              </option>
            ))}
          </select>
        </div>
      </div>

      {actionError ? (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {actionError}
        </div>
      ) : null}

      {bookingsQuery.isLoading ? <LoadingState label="Loading your bookings..." /> : null}
      {bookingsQuery.isError ? (
        <ErrorState
          message={toApiError(bookingsQuery.error).message}
          onRetry={() => void bookingsQuery.refetch()}
        />
      ) : null}

      {bookingsQuery.data && bookingsQuery.data.data.length === 0 ? (
        <EmptyState
          title="No bookings yet"
          description="Browse verified doctors to hold and confirm an appointment."
          action={
            <Link
              to="/doctors"
              className="inline-flex rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700"
            >
              Find a doctor
            </Link>
          }
        />
      ) : null}

      <div className="space-y-3">
        {bookingsQuery.data?.data.map((booking) => (
          <article
            key={booking.id}
            className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:p-5"
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge status={booking.status} />
                  <span className="text-sm font-semibold text-slate-900">
                    {formatInTimezone(booking.startTime, viewerTz)}
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-500">Doctor date: {booking.doctorDate}</p>
                {booking.visitReason ? (
                  <p className="mt-1 text-sm text-slate-700">Reason: {booking.visitReason}</p>
                ) : null}
                {booking.cancellationReason ? (
                  <p className="mt-1 text-xs text-slate-600">
                    Cancellation note: {booking.cancellationReason}
                  </p>
                ) : null}
              </div>

              {booking.status === 'HELD' ? (
                <CountdownTimer
                  expiresAt={booking.holdExpiresAt}
                  serverTime={booking.serverTime}
                  onExpire={() => void queryClient.invalidateQueries({ queryKey: ['bookings'] })}
                />
              ) : null}
            </div>

            {booking.status === 'HELD' ? (
              <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center">
                <input
                  type="text"
                  aria-label="Visit reason"
                  placeholder="Visit reason (optional)"
                  value={visitReasons[booking.id] ?? ''}
                  onChange={(e) =>
                    setVisitReasons((prev) => ({ ...prev, [booking.id]: e.target.value }))
                  }
                  className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
                />
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={confirmMutation.isPending}
                    onClick={() => confirmMutation.mutate(booking.id)}
                    className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
                  >
                    Confirm
                  </button>
                  <button
                    type="button"
                    disabled={cancelMutation.isPending}
                    onClick={() => cancelMutation.mutate(booking.id)}
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-60"
                  >
                    Cancel hold
                  </button>
                </div>
              </div>
            ) : null}

            {booking.status === 'CONFIRMED' ? (
              <div className="mt-4 flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={cancelMutation.isPending}
                  onClick={() => cancelMutation.mutate(booking.id)}
                  className="rounded-lg border border-red-300 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-60"
                >
                  Cancel booking
                </button>
                <Link
                  to={`/doctors/${booking.doctorId}`}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  View doctor slots
                </Link>
              </div>
            ) : null}
          </article>
        ))}
      </div>
    </div>
  );
}
