import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { listDoctorsApi } from '../../api/doctors';
import { EmptyState, ErrorState, LoadingState } from '../../components/StateViews';
import { StatusBadge } from '../../components/StatusBadge';
import { toApiError } from '../../lib/errors';

export function DoctorsListPage() {
  const [specialtyFilter, setSpecialtyFilter] = useState('');

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['doctors', specialtyFilter.trim()],
    queryFn: () =>
      listDoctorsApi({
        ...(specialtyFilter.trim().length > 0 ? { specialty: specialtyFilter.trim() } : {}),
        limit: 50,
      }),
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Find a doctor</h1>
          <p className="mt-1 text-sm text-slate-600">
            Only verified doctors are shown. Slot times convert automatically to your timezone.
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
          }}
          className="flex gap-2"
        >
          <label htmlFor="specialty-filter" className="sr-only">
            Filter by specialty
          </label>
          <input
            id="specialty-filter"
            type="search"
            value={specialtyFilter}
            onChange={(e) => setSpecialtyFilter(e.target.value)}
            placeholder="Filter by specialty..."
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm sm:w-56"
          />
        </form>
      </div>

      {isLoading ? <LoadingState label="Loading verified doctors..." /> : null}
      {isError ? (
        <ErrorState message={toApiError(error).message} onRetry={() => void refetch()} />
      ) : null}

      {data && data.data.length === 0 ? (
        <EmptyState
          title="No verified doctors found"
          description={
            specialtyFilter.trim().length > 0
              ? 'Try clearing your specialty filter.'
              : 'Check back once an admin verifies a doctor.'
          }
        />
      ) : null}

      {data && data.data.length > 0 ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {data.data.map((doctor) => (
            <article
              key={doctor.doctorId}
              className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-xs transition hover:border-blue-300"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <h2 className="text-base font-semibold text-slate-900">{doctor.fullName}</h2>
                  <StatusBadge status={doctor.verificationStatus} />
                </div>
                <p className="mt-1 text-sm font-medium text-blue-700">{doctor.specialty}</p>
                <p className="mt-1 text-xs text-slate-500">Clinic timezone: {doctor.timezone}</p>
                {doctor.bio ? (
                  <p className="mt-3 line-clamp-3 text-sm text-slate-600">{doctor.bio}</p>
                ) : null}
              </div>

              <Link
                to={`/doctors/${doctor.doctorId}`}
                className="mt-5 inline-flex w-full items-center justify-center rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700"
              >
                View available slots
              </Link>
            </article>
          ))}
        </div>
      ) : null}
    </div>
  );
}
