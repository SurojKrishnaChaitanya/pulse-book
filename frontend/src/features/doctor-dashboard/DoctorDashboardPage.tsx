import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DateTime } from 'luxon';
import {
  createMyOverridesApi,
  createMyRuleApi,
  deleteMyOverrideApi,
  deleteMyRuleApi,
  getMyDoctorProfileApi,
  listMyOverridesApi,
  listMyRulesApi,
  updateMyDoctorProfileApi,
} from '../../api/doctors';
import { EmptyState, ErrorState, LoadingState } from '../../components/StateViews';
import { StatusBadge } from '../../components/StatusBadge';
import { toApiError } from '../../lib/errors';
import { DAY_NAMES, formatInTimezone } from '../../lib/time';
import type { BookingDto } from '../../types/api';

const COMMON_ZONES = [
  'UTC',
  'Asia/Kolkata',
  'America/New_York',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Singapore',
  'Australia/Sydney',
];

export function DoctorDashboardPage() {
  const queryClient = useQueryClient();
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<BookingDto[]>([]);

  // Profile form state
  const [profileTz, setProfileTz] = useState('');
  const [profileSpecialty, setProfileSpecialty] = useState('');
  const [profileBio, setProfileBio] = useState('');
  const [profileInitialized, setProfileInitialized] = useState(false);

  // Rule form state
  const [dayOfWeek, setDayOfWeek] = useState(1);
  const [startTime, setStartTime] = useState('09:00');
  const [endTime, setEndTime] = useState('12:00');
  const [slotDurationMinutes, setSlotDurationMinutes] = useState(30);
  const [bufferMinutes, setBufferMinutes] = useState(10);

  // Override form state
  const todayStr = DateTime.now().toISODate() ?? '2026-01-01';
  const ninetyDaysOut = DateTime.now().plus({ days: 90 }).toISODate() ?? '2026-04-01';
  const [overrideDate, setOverrideDate] = useState(todayStr);
  const [overrideEndDate, setOverrideEndDate] = useState('');
  const [isUnavailable, setIsUnavailable] = useState(true);
  const [overrideReason, setOverrideReason] = useState('');
  const [overrideStart, setOverrideStart] = useState('10:00');
  const [overrideEnd, setOverrideEnd] = useState('12:00');

  const profileQuery = useQuery({
    queryKey: ['doctor-me-profile'],
    queryFn: async () => {
      const data = await getMyDoctorProfileApi();
      if (!profileInitialized) {
        setProfileTz(data.timezone);
        setProfileSpecialty(data.specialty);
        setProfileBio(data.bio);
        setProfileInitialized(true);
      }
      return data;
    },
  });

  const rulesQuery = useQuery({
    queryKey: ['doctor-me-rules'],
    queryFn: listMyRulesApi,
  });

  const overridesQuery = useQuery({
    queryKey: ['doctor-me-overrides', todayStr, ninetyDaysOut],
    queryFn: () => listMyOverridesApi(todayStr, ninetyDaysOut),
  });

  const updateProfileMutation = useMutation({
    mutationFn: () =>
      updateMyDoctorProfileApi({
        timezone: profileTz,
        specialty: profileSpecialty,
        bio: profileBio,
      }),
    onSuccess: () => {
      setErrorMsg(null);
      setFeedback('Profile updated.');
      void queryClient.invalidateQueries({ queryKey: ['doctor-me-profile'] });
    },
    onError: (err) => {
      setFeedback(null);
      setErrorMsg(toApiError(err).message);
    },
  });

  const createRuleMutation = useMutation({
    mutationFn: () =>
      createMyRuleApi({
        dayOfWeek,
        startTime,
        endTime,
        slotDurationMinutes,
        bufferMinutes,
      }),
    onSuccess: () => {
      setErrorMsg(null);
      setFeedback('Availability rule added.');
      void queryClient.invalidateQueries({ queryKey: ['doctor-me-rules'] });
    },
    onError: (err) => {
      setFeedback(null);
      setErrorMsg(toApiError(err).message);
    },
  });

  const deleteRuleMutation = useMutation({
    mutationFn: deleteMyRuleApi,
    onSuccess: () => {
      setErrorMsg(null);
      setFeedback('Availability rule removed.');
      void queryClient.invalidateQueries({ queryKey: ['doctor-me-rules'] });
    },
    onError: (err) => setErrorMsg(toApiError(err).message),
  });

  const createOverrideMutation = useMutation({
    mutationFn: () =>
      createMyOverridesApi({
        startDate: overrideDate,
        ...(overrideEndDate ? { endDate: overrideEndDate } : {}),
        isUnavailable,
        ...(isUnavailable
          ? {}
          : {
              windows: [
                {
                  startTime: overrideStart,
                  endTime: overrideEnd,
                  slotDurationMinutes: 30,
                  bufferMinutes: 0,
                },
              ],
            }),
        ...(overrideReason.trim() ? { reason: overrideReason.trim() } : {}),
      }),
    onSuccess: (res) => {
      setErrorMsg(null);
      setConflicts(res.conflictingBookings);
      setFeedback(
        res.conflictingBookings.length > 0
          ? `Override saved. Warning: ${res.conflictingBookings.length} existing booking(s) overlap this date and were NOT auto-cancelled.`
          : 'Schedule override saved.',
      );
      setOverrideReason('');
      void queryClient.invalidateQueries({ queryKey: ['doctor-me-overrides'] });
    },
    onError: (err) => {
      setFeedback(null);
      setErrorMsg(toApiError(err).message);
    },
  });

  const deleteOverrideMutation = useMutation({
    mutationFn: deleteMyOverrideApi,
    onSuccess: () => {
      setErrorMsg(null);
      setFeedback('Override deleted.');
      void queryClient.invalidateQueries({ queryKey: ['doctor-me-overrides'] });
    },
    onError: (err) => setErrorMsg(toApiError(err).message),
  });

  if (profileQuery.isLoading) {
    return <LoadingState label="Loading doctor dashboard..." />;
  }
  if (profileQuery.isError || !profileQuery.data) {
    return <ErrorState message={toApiError(profileQuery.error).message} />;
  }

  const profile = profileQuery.data;
  const tzOptions = COMMON_ZONES.includes(profileTz || profile.timezone)
    ? COMMON_ZONES
    : [profileTz || profile.timezone, ...COMMON_ZONES];

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Doctor availability</h1>
          <p className="mt-1 text-sm text-slate-600">
            Manage your clinic timezone, weekly hours, and date overrides.
          </p>
        </div>
        <StatusBadge status={profile.verificationStatus} />
      </div>

      {profile.verificationStatus !== 'VERIFIED' ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Your profile is <strong>{profile.verificationStatus}</strong>. Patients cannot see or book
          your slots until an admin verifies your account.
        </div>
      ) : null}

      {errorMsg ? (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {errorMsg}
        </div>
      ) : null}
      {feedback ? (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
        >
          {feedback}
        </div>
      ) : null}

      {conflicts.length > 0 ? (
        <div
          role="alert"
          className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950"
        >
          <p className="font-semibold">Conflicting active bookings (not auto-cancelled):</p>
          <ul className="mt-2 list-disc pl-5 text-xs">
            {conflicts.map((b) => (
              <li key={b.id}>
                {formatInTimezone(b.startTime, profile.timezone)} — {b.status}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Profile section */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="text-lg font-semibold text-slate-900">Clinic profile</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            updateProfileMutation.mutate();
          }}
          className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2"
        >
          <div>
            <label htmlFor="doc-tz" className="block text-xs font-medium text-slate-700">
              Clinic timezone (IANA)
            </label>
            <select
              id="doc-tz"
              value={profileTz}
              onChange={(e) => setProfileTz(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              {tzOptions.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="doc-specialty" className="block text-xs font-medium text-slate-700">
              Specialty
            </label>
            <input
              id="doc-specialty"
              type="text"
              value={profileSpecialty}
              onChange={(e) => setProfileSpecialty(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="doc-bio" className="block text-xs font-medium text-slate-700">
              Bio
            </label>
            <textarea
              id="doc-bio"
              rows={2}
              value={profileBio}
              onChange={(e) => setProfileBio(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <button
              type="submit"
              disabled={updateProfileMutation.isPending}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
            >
              {updateProfileMutation.isPending ? 'Saving...' : 'Save profile'}
            </button>
          </div>
        </form>
      </section>

      {/* Weekly rules */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="text-lg font-semibold text-slate-900">Weekly availability rules</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createRuleMutation.mutate();
          }}
          className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-6 sm:items-end"
        >
          <div>
            <label htmlFor="rule-day" className="block text-xs font-medium text-slate-700">
              Day
            </label>
            <select
              id="rule-day"
              value={dayOfWeek}
              onChange={(e) => setDayOfWeek(Number(e.target.value))}
              className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
            >
              {DAY_NAMES.map((name, idx) => (
                <option key={name} value={idx}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="rule-start" className="block text-xs font-medium text-slate-700">
              Start
            </label>
            <input
              id="rule-start"
              type="time"
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
            />
          </div>
          <div>
            <label htmlFor="rule-end" className="block text-xs font-medium text-slate-700">
              End
            </label>
            <input
              id="rule-end"
              type="time"
              value={endTime}
              onChange={(e) => setEndTime(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
            />
          </div>
          <div>
            <label htmlFor="rule-duration" className="block text-xs font-medium text-slate-700">
              Slot (min)
            </label>
            <input
              id="rule-duration"
              type="number"
              min={5}
              max={240}
              value={slotDurationMinutes}
              onChange={(e) => setSlotDurationMinutes(Number(e.target.value))}
              className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
            />
          </div>
          <div>
            <label htmlFor="rule-buffer" className="block text-xs font-medium text-slate-700">
              Buffer (min)
            </label>
            <input
              id="rule-buffer"
              type="number"
              min={0}
              max={120}
              value={bufferMinutes}
              onChange={(e) => setBufferMinutes(Number(e.target.value))}
              className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
            />
          </div>
          <button
            type="submit"
            disabled={createRuleMutation.isPending}
            className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
          >
            Add rule
          </button>
        </form>

        <div className="mt-5">
          {rulesQuery.isLoading ? <LoadingState label="Loading rules..." /> : null}
          {rulesQuery.data && rulesQuery.data.length === 0 ? (
            <EmptyState
              title="No weekly rules yet"
              description="Add at least one weekly window so patients can discover slots."
            />
          ) : null}
          {rulesQuery.data && rulesQuery.data.length > 0 ? (
            <ul className="divide-y divide-slate-200">
              {rulesQuery.data.map((rule) => (
                <li
                  key={rule.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm"
                >
                  <div>
                    <span className="font-semibold text-slate-900">
                      {DAY_NAMES[rule.dayOfWeek]}
                    </span>{' '}
                    <span className="tabular-nums text-slate-700">
                      {rule.startTime}–{rule.endTime}
                    </span>{' '}
                    <span className="text-xs text-slate-500">
                      ({rule.slotDurationMinutes}m slot, {rule.bufferMinutes}m buffer)
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => deleteRuleMutation.mutate(rule.id)}
                    className="rounded-lg border border-red-200 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
                  >
                    Delete
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </section>

      {/* Schedule overrides */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="text-lg font-semibold text-slate-900">Date overrides &amp; time off</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createOverrideMutation.mutate();
          }}
          className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-4 sm:items-end"
        >
          <div>
            <label htmlFor="ovr-start" className="block text-xs font-medium text-slate-700">
              Start date
            </label>
            <input
              id="ovr-start"
              type="date"
              value={overrideDate}
              onChange={(e) => setOverrideDate(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label htmlFor="ovr-end" className="block text-xs font-medium text-slate-700">
              End date (optional)
            </label>
            <input
              id="ovr-end"
              type="date"
              value={overrideEndDate}
              onChange={(e) => setOverrideEndDate(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label htmlFor="ovr-reason" className="block text-xs font-medium text-slate-700">
              Reason (optional)
            </label>
            <input
              id="ovr-reason"
              type="text"
              value={overrideReason}
              onChange={(e) => setOverrideReason(e.target.value)}
              placeholder="Holiday, conference..."
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <label className="flex items-center gap-2 pb-2 text-sm text-slate-700">
            <input
              type="checkbox"
              checked={isUnavailable}
              onChange={(e) => setIsUnavailable(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300"
            />
            Unavailable all day
          </label>

          {!isUnavailable ? (
            <>
              <div>
                <label htmlFor="ovr-win-start" className="block text-xs font-medium text-slate-700">
                  Window start
                </label>
                <input
                  id="ovr-win-start"
                  type="time"
                  value={overrideStart}
                  onChange={(e) => setOverrideStart(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label htmlFor="ovr-win-end" className="block text-xs font-medium text-slate-700">
                  Window end
                </label>
                <input
                  id="ovr-win-end"
                  type="time"
                  value={overrideEnd}
                  onChange={(e) => setOverrideEnd(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </>
          ) : null}

          <div>
            <button
              type="submit"
              disabled={createOverrideMutation.isPending}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
            >
              Add override
            </button>
          </div>
        </form>

        <div className="mt-5">
          {overridesQuery.isLoading ? <LoadingState label="Loading overrides..." /> : null}
          {overridesQuery.data && overridesQuery.data.length === 0 ? (
            <EmptyState
              title="No upcoming overrides"
              description="Your recurring weekly availability applies to all upcoming dates."
            />
          ) : null}
          {overridesQuery.data && overridesQuery.data.length > 0 ? (
            <ul className="divide-y divide-slate-200">
              {overridesQuery.data.map((ovr) => (
                <li
                  key={ovr.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm"
                >
                  <div>
                    <span className="font-semibold tabular-nums text-slate-900">{ovr.date}</span>{' '}
                    <span className="text-xs text-slate-600">
                      {ovr.isUnavailable
                        ? 'Unavailable'
                        : ovr.windows.map((w) => `${w.startTime}–${w.endTime}`).join(', ')}
                      {ovr.reason ? ` — ${ovr.reason}` : ''}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => deleteOverrideMutation.mutate(ovr.id)}
                    className="rounded-lg border border-red-200 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
                  >
                    Delete
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </section>
    </div>
  );
}
