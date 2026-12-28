import type { ClientSession, Types } from 'mongoose';
import { AuditLog, type IAuditLog } from '../models/auditLog.model.js';
import type { ActorRole, AuditAction, AuditEntityType } from '../types/domain.js';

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
