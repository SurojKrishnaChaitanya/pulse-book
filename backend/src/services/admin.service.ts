import { Types } from 'mongoose';
import type { IAuditLog } from '../models/auditLog.model.js';
import { listAuditLogs as listAuditLogsRepo } from '../repositories/auditLog.repository.js';
import { aggregateBookingMetrics } from '../repositories/booking.repository.js';
import { countDoctorsByVerificationStatus } from '../repositories/doctorProfile.repository.js';
import type { AuditLogDto, MetricsDto } from '../types/domain.js';
import { decodeDateIdCursor, paginateByDateId } from '../utils/pagination.js';
import type { AdminAuditLogsQuery, AdminMetricsQuery } from '../validators/admin.validator.js';

function toAuditLogDto(log: IAuditLog): AuditLogDto {
  const dto: AuditLogDto = {
    id: log._id.toString(),
    actorId: log.actorId ? log.actorId.toString() : null,
    actorRole: log.actorRole,
    action: log.action,
    entityType: log.entityType,
    entityId: log.entityId.toString(),
    createdAt: log.createdAt.toISOString(),
  };
  if (log.fromStatus !== undefined) {
    dto.fromStatus = log.fromStatus;
  }
  if (log.toStatus !== undefined) {
    dto.toStatus = log.toStatus;
  }
  if (log.requestId !== undefined) {
    dto.requestId = log.requestId;
  }
  return dto;
}

export function createAdminService() {
  async function listAuditLogs(
    query: AdminAuditLogsQuery,
  ): Promise<{ logs: AuditLogDto[]; nextCursor: string | null }> {
    const cursor = decodeDateIdCursor(query.cursor);
    const docs = await listAuditLogsRepo({
      ...(query.entityType !== undefined ? { entityType: query.entityType } : {}),
      ...(query.entityId !== undefined ? { entityId: new Types.ObjectId(query.entityId) } : {}),
      ...(query.action !== undefined ? { action: query.action } : {}),
      ...(query.actorId !== undefined ? { actorId: new Types.ObjectId(query.actorId) } : {}),
      ...(cursor !== undefined ? { cursor } : {}),
      limit: query.limit + 1,
    });
    const { page, nextCursor } = paginateByDateId(docs, query.limit, (log) => log.createdAt);
    return {
      logs: page.map(toAuditLogDto),
      nextCursor,
    };
  }

  async function getMetrics(query: AdminMetricsQuery): Promise<MetricsDto> {
    const from = query.from !== undefined ? new Date(query.from) : undefined;
    const to = query.to !== undefined ? new Date(query.to) : undefined;

    const [bookingMetrics, doctorCounts] = await Promise.all([
      aggregateBookingMetrics(from, to),
      countDoctorsByVerificationStatus(),
    ]);

    const holdConversionRate =
      bookingMetrics.totalHolds > 0
        ? bookingMetrics.confirmedAtLeastOnce / bookingMetrics.totalHolds
        : 0;
    const cancellationRate =
      bookingMetrics.totalHolds > 0
        ? bookingMetrics.cancelledCount / bookingMetrics.totalHolds
        : 0;

    return {
      bookingsByStatus: bookingMetrics.bookingsByStatus,
      holdConversionRate,
      cancellationRate,
      verifiedDoctors: doctorCounts.verifiedDoctors,
      pendingDoctors: doctorCounts.pendingDoctors,
    };
  }

  return {
    listAuditLogs,
    getMetrics,
  };
}

export type AdminService = ReturnType<typeof createAdminService>;
