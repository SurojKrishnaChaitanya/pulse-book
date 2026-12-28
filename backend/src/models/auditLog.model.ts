import { Schema, model, type Types } from 'mongoose';
import {
  AUDIT_ACTIONS,
  AUDIT_ENTITY_TYPES,
  ROLES,
  type ActorRole,
  type AuditAction,
  type AuditEntityType,
} from '../types/domain.js';

export { AUDIT_ACTIONS, type AuditAction };

export interface IAuditLog {
  _id: Types.ObjectId;
  actorId: Types.ObjectId | null; // null for SYSTEM
  actorRole: ActorRole;
  action: AuditAction;
  entityType: AuditEntityType;
  entityId: Types.ObjectId;
  fromStatus?: string;
  toStatus?: string;
  metadata?: Record<string, unknown>; // never secrets or tokens
  requestId?: string;
  createdAt: Date;
}

const auditLogSchema = new Schema<IAuditLog>(
  {
    actorId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    actorRole: { type: String, enum: [...ROLES, 'SYSTEM'], required: true },
    action: { type: String, enum: AUDIT_ACTIONS, required: true },
    entityType: { type: String, enum: AUDIT_ENTITY_TYPES, required: true },
    entityId: { type: Schema.Types.ObjectId, required: true },
    fromStatus: String,
    toStatus: String,
    metadata: Schema.Types.Mixed,
    requestId: String,
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

auditLogSchema.index({ entityType: 1, entityId: 1, createdAt: -1 }, { name: 'audit_entity' });
auditLogSchema.index({ actorId: 1, createdAt: -1 }, { name: 'audit_actor' });
auditLogSchema.index({ action: 1, createdAt: -1 }, { name: 'audit_action' });
auditLogSchema.index({ createdAt: -1, _id: -1 }, { name: 'audit_created' });

const immutable = () => {
  throw new Error('AuditLog is immutable');
};

auditLogSchema.pre(
  [
    'updateOne',
    'updateMany',
    'findOneAndUpdate',
    'replaceOne',
    'findOneAndReplace',
    'deleteOne',
    'deleteMany',
    'findOneAndDelete',
  ],
  immutable,
);

auditLogSchema.pre('save', function () {
  if (!this.isNew) {
    immutable();
  }
});

export const AuditLog = model<IAuditLog>('AuditLog', auditLogSchema);
