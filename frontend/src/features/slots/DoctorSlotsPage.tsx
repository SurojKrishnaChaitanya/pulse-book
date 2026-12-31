import { useCallback, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router';
import {
  cancelBookingApi,
  confirmBookingApi,
  holdBookingApi,
  listBookingsApi,
} from '../../api/bookings';
import { getDoctorApi, getDoctorSlotsApi } from '../../api/doctors';
import { CountdownTimer } from '../../components/CountdownTimer';
import { EmptyState, ErrorState, LoadingState } from '../../components/StateViews';
import { StatusBadge } from '../../components/StatusBadge';
import { useSlotRoom } from '../../hooks/useSlotRoom';
import { useViewerTimezone } from '../../hooks/useViewerTimezone';
import { toApiError } from '../../lib/errors';
import {
  formatInTimezone,
  formatShortDate,
  formatTimeOnly,
  getNextDaysLocalRangeUtc,
} from '../../lib/time';
import type { BookingDto, SlotItemDto, SlotsDto, SlotSocketEvent } from '../../types/api';

export function DoctorSlotsPage() {
  const { doctorId } = useParams<{ doctorId: string }>();
  const viewerTz = useViewerTimezone();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [daysWindow, setDaysWindow] = useState(7);
  const [visitReason, setVisitReason] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dismissedHoldId, setDismissedHoldId] = useState<string | null>(null);
  const slotButtonRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const range = useMemo(() => getNextDaysLocalRangeUtc(viewerTz, daysWindow), [viewerTz, daysWindow]);
  const slotsQueryKey = useMemo(
    () => ['slots', doctorId, range.from, range.to] as const,
    [doctorId, range.from, range.to],
  );

  const doctorQuery = useQuery({
    queryKey: ['doctor', doctorId],
    queryFn: () => getDoctorApi(doctorId ?? ''),
    enabled: Boolean(doctorId),
  });

  const slotsQuery = useQuery({
    queryKey: slotsQueryKey,
    queryFn: () => getDoctorSlotsApi(doctorId ?? '', range.from, range.to),
    enabled: Boolean(doctorId),
  });

  // Restore any active HELD booking for this doctor after page reload.
  const activeHoldsQuery = useQuery({
    queryKey: ['my-active-holds'],
    queryFn: () => listBookingsApi({ status: 'HELD', limit: 20 }),
  });

  const activeHold: BookingDto | null = useMemo(() => {
    const holds = activeHoldsQuery.data?.data ?? [];
    return (
      holds.find(
        (b) =>
          b.doctorId === doctorId &&
          b.status === 'HELD' &&
          b.id !== dismissedHoldId &&
          Date.parse(b.holdExpiresAt) > Date.now() - 2000,
      ) ?? null
    );
  }, [activeHoldsQuery.data, doctorId, dismissedHoldId]);

  const visibleDoctorDates = useMemo(() => {
    const dates = new Set<string>();
    for (const slot of slotsQuery.data?.slots ?? []) {
      dates.add(slot.doctorDate);
    }
    if (activeHold) {
      dates.add(activeHold.doctorDate);
    }
    return [...dates].slice(0, 10);
  }, [slotsQuery.data, activeHold]);

  const handleSlotTaken = useCallback(
    (event: SlotSocketEvent) => {
      queryClient.setQueryData<SlotsDto>(slotsQueryKey, (prev) => {
        if (!prev) {
          return prev;
        }
        return {
          ...prev,
          slots: prev.slots.filter((s) => s.startTime !== event.startTime),
        };
      });
    },
    [queryClient, slotsQueryKey],
  );

  const activeHoldRef = useRef<BookingDto | null>(null);
  activeHoldRef.current = activeHold;

  const handleSlotReleased = useCallback(
    (event: SlotSocketEvent) => {
      if (
        event.reason === 'EXPIRED' &&
        activeHoldRef.current &&
        event.startTime === activeHoldRef.current.startTime
      ) {
        setNotice('Your hold expired. Available slots have been refreshed.');
      }
      void queryClient.invalidateQueries({ queryKey: ['slots', doctorId] });
      void queryClient.invalidateQueries({ queryKey: ['my-active-holds'] });
    },
    [queryClient, doctorId],
  );

  const handleReconnect = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['slots', doctorId] });
    void queryClient.invalidateQueries({ queryKey: ['my-active-holds'] });
  }, [queryClient, doctorId]);

  const { connected } = useSlotRoom({
    doctorId,
    dates: visibleDoctorDates,
    onSlotTaken: handleSlotTaken,
    onSlotReleased: handleSlotReleased,
    onReconnect: handleReconnect,
  });

  const holdMutation = useMutation({
    mutationFn: (startTime: string) =>
      holdBookingApi({ doctorId: doctorId ?? '', startTime }),
    onSuccess: (booking) => {
      setActionError(null);
      setNotice('Slot held! Confirm before the timer runs out.');
      setDismissedHoldId(null);
      void queryClient.invalidateQueries({ queryKey: ['my-active-holds'] });
      void queryClient.invalidateQueries({ queryKey: slotsQueryKey });
      queryClient.setQueryData<{ data: BookingDto[]; nextCursor: string | null }>(
        ['my-active-holds'],
        (prev) => ({
          data: [booking, ...(prev?.data.filter((b) => b.id !== booking.id) ?? [])],
          nextCursor: prev?.nextCursor ?? null,
        }),
      );
    },
    onError: (err) => {
      const apiErr = toApiError(err);
      setActionError(apiErr.message);
      setNotice(null);
      void queryClient.invalidateQueries({ queryKey: slotsQueryKey });
    },
  });

  const confirmMutation = useMutation({
    mutationFn: (bookingId: string) => confirmBookingApi({ bookingId, visitReason }),
    onSuccess: () => {
      setActionError(null);
      setVisitReason('');
      void queryClient.invalidateQueries({ queryKey: ['my-active-holds'] });
      void queryClient.invalidateQueries({ queryKey: ['bookings'] });
      void navigate('/bookings');
    },
    onError: (err) => {
      const apiErr = toApiError(err);
      setActionError(apiErr.message);
      void queryClient.invalidateQueries({ queryKey: ['my-active-holds'] });
      void queryClient.invalidateQueries({ queryKey: slotsQueryKey });
    },
  });

  const cancelMutation = useMutation({
    mutationFn: (bookingId: string) => cancelBookingApi({ bookingId, reason: 'Released hold' }),
    onSuccess: () => {
      setActionError(null);
      setNotice('Hold released. The slot is now available again.');
      void queryClient.invalidateQueries({ queryKey: ['my-active-holds'] });
      void queryClient.invalidateQueries({ queryKey: slotsQueryKey });
    },
    onError: (err) => {
      setActionError(toApiError(err).message);
    },
  });

  const handleHoldExpired = useCallback(() => {
    if (activeHold) {
      setDismissedHoldId(activeHold.id);
    }
    setNotice('Your hold expired. Available slots have been refreshed.');
    void queryClient.invalidateQueries({ queryKey: ['my-active-holds'] });
    void queryClient.invalidateQueries({ queryKey: slotsQueryKey });
  }, [activeHold, queryClient, slotsQueryKey]);

  const groupedSlots = useMemo(() => {
    const groups = new Map<string, SlotItemDto[]>();
    for (const slot of slotsQuery.data?.slots ?? []) {
      const viewerDay = formatShortDate(slot.startTime, viewerTz);
      const list = groups.get(viewerDay) ?? [];
      list.push(slot);
      groups.set(viewerDay, list);
    }
    return [...groups.entries()];
  }, [slotsQuery.data, viewerTz]);

  const flatSlots = slotsQuery.data?.slots ?? [];

  const handleSlotKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = Math.min(flatSlots.length - 1, index + 1);
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = Math.max(0, index - 1);
    }
    if (nextIndex !== null) {
      event.preventDefault();
      slotButtonRefs.current[nextIndex]?.focus();
    }
  };

  if (doctorQuery.isLoading) {
    return <LoadingState label="Loading doctor profile..." />;
  }
  if (doctorQuery.isError || !doctorQuery.data) {
    return (
      <div className="space-y-4">
        <Link to="/doctors" className="text-sm font-medium text-blue-600 hover:underline">
          ← Back to doctors
        </Link>
        <ErrorState message={toApiError(doctorQuery.error).message} />
      </div>
    );
  }

  const doctor = doctorQuery.data;
  let flatCounter = -1;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <Link to="/doctors" className="text-sm font-medium text-blue-600 hover:underline">
            ← Back to doctors
          </Link>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">{doctor.fullName}</h1>
            <StatusBadge status={doctor.verificationStatus} />
          </div>
          <p className="mt-1 text-sm font-medium text-blue-700">{doctor.specialty}</p>
          <p className="mt-1 text-xs text-slate-600">
            Showing times in your timezone (<strong>{viewerTz}</strong>). Doctor&apos;s clinic
            timezone: <strong>{doctor.timezone}</strong>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${
              connected
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-slate-200 bg-white text-slate-600'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${connected ? 'bg-emerald-500' : 'bg-slate-400'}`}
            />
            {connected ? 'Live updates on' : 'Connecting...'}
          </span>

          <label htmlFor="days-window" className="sr-only">
            Date range
          </label>
          <select
            id="days-window"
            value={daysWindow}
            onChange={(e) => setDaysWindow(Number(e.target.value))}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700"
          >
            <option value={7}>Next 7 days</option>
            <option value={14}>Next 14 days</option>
            <option value={30}>Next 30 days</option>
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

      {notice ? (
        <div
          role="status"
          className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900"
        >
          {notice}
        </div>
      ) : null}

      {activeHold ? (
        <section
          aria-label="Active hold"
          className="rounded-2xl border-2 border-amber-300 bg-amber-50 p-5"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-base font-semibold text-amber-950">You have an active hold</h2>
              <p className="mt-1 text-sm text-amber-900">
                {formatInTimezone(activeHold.startTime, viewerTz)}
              </p>
              <p className="text-xs text-amber-800">
                Doctor time: {formatInTimezone(activeHold.startTime, doctor.timezone)}
              </p>
            </div>
            <CountdownTimer
              expiresAt={activeHold.holdExpiresAt}
              serverTime={activeHold.serverTime}
              onExpire={handleHoldExpired}
            />
          </div>

          <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="flex-1">
              <label
                htmlFor="visit-reason"
                className="block text-xs font-medium text-amber-950"
              >
                Visit reason (optional)
              </label>
              <input
                id="visit-reason"
                type="text"
                maxLength={500}
                value={visitReason}
                onChange={(e) => setVisitReason(e.target.value)}
                placeholder="Brief reason for your visit"
                className="mt-1 w-full rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm"
              />
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={confirmMutation.isPending}
                onClick={() => confirmMutation.mutate(activeHold.id)}
                className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
              >
                {confirmMutation.isPending ? 'Confirming...' : 'Confirm booking'}
              </button>
              <button
                type="button"
                disabled={cancelMutation.isPending}
                onClick={() => cancelMutation.mutate(activeHold.id)}
                className="rounded-lg border border-amber-400 bg-white px-4 py-2 text-sm font-medium text-amber-950 hover:bg-amber-100 disabled:opacity-60"
              >
                Release hold
              </button>
            </div>
          </div>
        </section>
      ) : null}

      <section aria-label="Available appointment slots" className="space-y-4">
        <h2 className="text-lg font-semibold text-slate-900">Available slots</h2>
        {slotsQuery.isLoading ? <LoadingState label="Loading available slots..." /> : null}
        {slotsQuery.isError ? (
          <ErrorState
            message={toApiError(slotsQuery.error).message}
            onRetry={() => void slotsQuery.refetch()}
          />
        ) : null}

        {!slotsQuery.isLoading && !slotsQuery.isError && groupedSlots.length === 0 ? (
          <EmptyState
            title="No open slots in this range"
            description="Try extending the date range or check another verified doctor."
          />
        ) : null}

        {groupedSlots.map(([dayLabel, slots]) => (
          <div key={dayLabel} className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
            <h3 className="text-sm font-semibold text-slate-900">{dayLabel}</h3>
            <div
              role="grid"
              aria-label={`Slots for ${dayLabel}`}
              className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6"
            >
              {slots.map((slot) => {
                flatCounter += 1;
                const currentIdx = flatCounter;
                const viewerLabel = formatTimeOnly(slot.startTime, viewerTz);
                const doctorLabel = formatTimeOnly(slot.startTime, doctor.timezone);
                const differsFromDoctor = viewerTz !== doctor.timezone;
                return (
                  <button
                    key={slot.startTime}
                    ref={(el) => {
                      slotButtonRefs.current[currentIdx] = el;
                    }}
                    type="button"
                    data-slot-start={slot.startTime}
                    disabled={holdMutation.isPending || Boolean(activeHold)}
                    aria-label={`${dayLabel} ${viewerLabel} ${viewerTz}${differsFromDoctor ? ` (${doctorLabel} ${doctor.timezone})` : ''}`}
                    onKeyDown={(e) => handleSlotKeyDown(e, currentIdx)}
                    onClick={() => holdMutation.mutate(slot.startTime)}
                    className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-left transition hover:border-blue-500 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <span className="block text-sm font-semibold tabular-nums text-slate-900">
                      {viewerLabel}
                    </span>
                    {differsFromDoctor ? (
                      <span className="mt-0.5 block text-[11px] tabular-nums text-slate-500">
                        {doctorLabel} clinic
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </section>
    </div>
  );
}
