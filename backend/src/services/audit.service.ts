import type { ClientSession, Types } from 'mongoose';
import { createAuditLog } from '../repositories/auditLog.repository.js';
import type { ActorRole, AuditAction, AuditEntityType } from '../types/domain.js';
import { getRequestId } from '../utils/asyncContext.js';

export interface RecordAuditParams {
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

export async function recordAudit(
  params: RecordAuditParams,
  session?: ClientSession,
): Promise<void> {
  const requestId = params.requestId ?? getRequestId();
  await createAuditLog(
    {
      actorId: params.actorId,
      actorRole: params.actorRole,
      action: params.action,
      entityType: params.entityType,
      entityId: params.entityId,
      ...(params.fromStatus !== undefined ? { fromStatus: params.fromStatus } : {}),
      ...(params.toStatus !== undefined ? { toStatus: params.toStatus } : {}),
      ...(params.metadata !== undefined ? { metadata: params.metadata } : {}),
      ...(requestId !== undefined ? { requestId } : {}),
    },
    session,
  );
}
