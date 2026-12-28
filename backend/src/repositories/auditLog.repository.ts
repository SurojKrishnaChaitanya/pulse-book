import mongoose, { type ClientSession, type Types } from 'mongoose';
import { AuditLog, type IAuditLog } from '../models/auditLog.model.js';
import type { ActorRole, AuditAction, AuditEntityType } from '../types/domain.js';
import type { DateIdCursor } from '../utils/pagination.js';

export interface CreateAuditLogData {
  actorId: Types.ObjectId | null;
  actorRole: ActorRole;
  action: AuditAction;
  entityType: AuditEntityType;
  entityId: Types.ObjectId;
  fromStatus?: string;
  toStatus?: string;
  metadata?: Record<string, unknown>;
  requestId?: string;
}

export interface ListAuditLogsFilter {
  entityType?: AuditEntityType;
  entityId?: Types.ObjectId;
  action?: AuditAction;
  actorId?: Types.ObjectId;
  cursor?: DateIdCursor;
  limit: number;
}

export async function createAuditLog(
  data: CreateAuditLogData,
  session?: ClientSession,
): Promise<IAuditLog> {
  if (session) {
    const [created] = await AuditLog.create([data], { session });
    if (!created) {
      throw new Error('Failed to write audit log inside transaction');
    }
    return created.toObject();
  }
  const created = await AuditLog.create(data);
  return created.toObject();
}

export async function listAuditLogs(filter: ListAuditLogsFilter): Promise<IAuditLog[]> {
  const queryFilter: Record<string, unknown> = {};
  if (filter.entityType !== undefined) {
    queryFilter.entityType = filter.entityType;
  }
  if (filter.entityId !== undefined) {
    queryFilter.entityId = filter.entityId;
  }
  if (filter.action !== undefined) {
    queryFilter.action = filter.action;
  }
  if (filter.actorId !== undefined) {
    queryFilter.actorId = filter.actorId;
  }
  if (filter.cursor !== undefined) {
    const cursorId = new mongoose.Types.ObjectId(filter.cursor.id);
    queryFilter.$or = [
      { createdAt: { $lt: filter.cursor.date } },
      { createdAt: filter.cursor.date, _id: { $lt: cursorId } },
    ];
  }

  return AuditLog.find(queryFilter)
    .sort({ createdAt: -1, _id: -1 })
    .limit(filter.limit)
    .lean<IAuditLog[]>()
    .exec();
}
