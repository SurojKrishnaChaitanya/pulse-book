import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { adminListDoctorsApi, adminVerifyDoctorApi } from '../../api/admin';
import { EmptyState, ErrorState, LoadingState } from '../../components/StateViews';
import { StatusBadge } from '../../components/StatusBadge';
import { toApiError } from '../../lib/errors';
import { VERIFICATION_STATUSES, type VerificationStatus } from '../../types/api';

export function AdminDoctorsPage() {
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<VerificationStatus | ''>('PENDING');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const doctorsQuery = useQuery({
    queryKey: ['admin-doctors', statusFilter],
    queryFn: () =>
      adminListDoctorsApi({
        ...(statusFilter ? { status: statusFilter } : {}),
        limit: 50,
      }),
  });

  const verifyMutation = useMutation({
    mutationFn: adminVerifyDoctorApi,
    onSuccess: () => {
      setErrorMsg(null);
      void queryClient.invalidateQueries({ queryKey: ['admin-doctors'] });
      void queryClient.invalidateQueries({ queryKey: ['admin-metrics'] });
      void queryClient.invalidateQueries({ queryKey: ['doctors'] });
    },
    onError: (err) => setErrorMsg(toApiError(err).message),
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Doctor verification queue
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Every status change is recorded in the immutable audit log.
          </p>
        </div>

        <select
          aria-label="Filter doctors by verification status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as VerificationStatus | '')}
          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
        >
          <option value="">All statuses</option>
          {VERIFICATION_STATUSES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </div>

      {errorMsg ? (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {errorMsg}
        </div>
      ) : null}

      {doctorsQuery.isLoading ? <LoadingState label="Loading doctors..." /> : null}
      {doctorsQuery.isError ? (
        <ErrorState
          message={toApiError(doctorsQuery.error).message}
          onRetry={() => void doctorsQuery.refetch()}
        />
      ) : null}

      {doctorsQuery.data && doctorsQuery.data.data.length === 0 ? (
        <EmptyState
          title="No doctors in this queue"
          description="Try switching the status filter above."
        />
      ) : null}

      <div className="space-y-3">
        {doctorsQuery.data?.data.map((doc) => (
          <article
            key={doc.doctorId}
            className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between"
          >
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold text-slate-900">{doc.fullName}</h2>
                <StatusBadge status={doc.verificationStatus} />
              </div>
              <p className="mt-1 text-sm text-slate-700">
                {doc.specialty} · {doc.timezone}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {doc.verificationStatus !== 'VERIFIED' ? (
                <button
                  type="button"
                  onClick={() =>
                    verifyMutation.mutate({
                      doctorId: doc.doctorId,
                      status: 'VERIFIED',
                      reason: 'Approved by admin',
                    })
                  }
                  className="rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800"
                >
                  Verify
                </button>
              ) : null}
              {doc.verificationStatus !== 'REJECTED' ? (
                <button
                  type="button"
                  onClick={() =>
                    verifyMutation.mutate({
                      doctorId: doc.doctorId,
                      status: 'REJECTED',
                      reason: 'Rejected by admin',
                    })
                  }
                  className="rounded-lg border border-rose-300 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50"
                >
                  Reject
                </button>
              ) : null}
              {doc.verificationStatus !== 'SUSPENDED' ? (
                <button
                  type="button"
                  onClick={() =>
                    verifyMutation.mutate({
                      doctorId: doc.doctorId,
                      status: 'SUSPENDED',
                      reason: 'Suspended by admin',
                    })
                  }
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  Suspend
                </button>
              ) : null}
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
