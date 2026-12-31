import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { adminListAuditLogsApi } from '../../api/admin';
import { EmptyState, ErrorState, LoadingState } from '../../components/StateViews';
import { toApiError } from '../../lib/errors';
import { formatInTimezone } from '../../lib/time';

export function AdminAuditLogsPage() {
  const [entityType, setEntityType] = useState('');
  const [action, setAction] = useState('');

  const logsQuery = useQuery({
    queryKey: ['admin-audit-logs', entityType, action],
    queryFn: () =>
      adminListAuditLogsApi({
        ...(entityType ? { entityType } : {}),
        ...(action.trim() ? { action: action.trim() } : {}),
        limit: 50,
      }),
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Audit logs</h1>
          <p className="mt-1 text-sm text-slate-600">
            Immutable history of auth, verification, availability, and booking transitions.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <select
            aria-label="Filter by entity type"
            value={entityType}
            onChange={(e) => setEntityType(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
          >
            <option value="">All entities</option>
            <option value="User">User</option>
            <option value="DoctorProfile">DoctorProfile</option>
            <option value="AvailabilityRule">AvailabilityRule</option>
            <option value="ScheduleOverride">ScheduleOverride</option>
            <option value="Booking">Booking</option>
          </select>
          <input
            type="text"
            aria-label="Filter by action"
            placeholder="Action (e.g. BOOKING_HELD)"
            value={action}
            onChange={(e) => setAction(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
          />
        </div>
      </div>

      {logsQuery.isLoading ? <LoadingState label="Loading audit logs..." /> : null}
      {logsQuery.isError ? (
        <ErrorState
          message={toApiError(logsQuery.error).message}
          onRetry={() => void logsQuery.refetch()}
        />
      ) : null}
      {logsQuery.data && logsQuery.data.data.length === 0 ? (
        <EmptyState title="No audit logs matched" description="Try clearing the filters." />
      ) : null}

      {logsQuery.data && logsQuery.data.data.length > 0 ? (
        <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="px-4 py-3 font-semibold">Timestamp (UTC)</th>
                <th className="px-4 py-3 font-semibold">Action</th>
                <th className="px-4 py-3 font-semibold">Entity</th>
                <th className="px-4 py-3 font-semibold">Actor</th>
                <th className="px-4 py-3 font-semibold">Transition</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {logsQuery.data.data.map((log) => (
                <tr key={log.id}>
                  <td className="whitespace-nowrap px-4 py-3 tabular-nums text-slate-700">
                    {formatInTimezone(log.createdAt, 'UTC', 'yyyy-LL-dd HH:mm:ss')}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 font-semibold text-slate-900">
                    {log.action}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-slate-700">
                    {log.entityType}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-slate-700">{log.actorRole}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-slate-600">
                    {log.fromStatus || log.toStatus
                      ? `${log.fromStatus ?? '—'} → ${log.toStatus ?? '—'}`
                      : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
