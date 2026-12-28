import { Schema, model, type Types } from 'mongoose';
import {
  ACTIVE_STATUSES,
  BOOKING_STATUSES,
  ROLES,
  type BookingStatus,
  type Role,
} from '../types/domain.js';

export { ACTIVE_STATUSES, BOOKING_STATUSES, type BookingStatus };

export interface IBooking {
  _id: Types.ObjectId;
  doctorId: Types.ObjectId;
  patientId: Types.ObjectId;
  startTime: Date; // UTC
  endTime: Date; // UTC
  status: BookingStatus;
  holdExpiresAt: Date; // UTC, retained for history
  confirmedAt?: Date;
  cancelledAt?: Date;
  cancelledBy?: Types.ObjectId;
  cancelledByRole?: Role;
  cancellationReason?: string;
  closedAt?: Date; // COMPLETED or NO_SHOW
  visitReason?: string;
  holdIdempotencyKey?: string;
  confirmIdempotencyKey?: string;
  reminderJobIds: { t24h?: string; t1h?: string };
  remindersSentAt: { t24h?: Date; t1h?: Date };
  createdAt: Date;
  updatedAt: Date;
}

const bookingSchema = new Schema<IBooking>(
  {
    doctorId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    patientId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    startTime: { type: Date, required: true },
    endTime: { type: Date, required: true },
    status: { type: String, enum: BOOKING_STATUSES, required: true },
    holdExpiresAt: { type: Date, required: true },
    confirmedAt: Date,
    cancelledAt: Date,
    cancelledBy: { type: Schema.Types.ObjectId, ref: 'User' },
    cancelledByRole: { type: String, enum: ROLES },
    cancellationReason: { type: String, maxlength: 500 },
    closedAt: Date,
    visitReason: { type: String, maxlength: 500 },
    holdIdempotencyKey: String,
    confirmIdempotencyKey: String,
    reminderJobIds: { t24h: String, t1h: String },
    remindersSentAt: { t24h: Date, t1h: Date },
  },
  { timestamps: true },
);

// THE double-booking guarantee. $in in a partial filter requires MongoDB 6.0+.
bookingSchema.index(
  { doctorId: 1, startTime: 1 },
  {
    name: 'uniq_active_doctor_slot',
    unique: true,
    partialFilterExpression: { status: { $in: ['HELD', 'CONFIRMED'] } },
  },
);
bookingSchema.index({ doctorId: 1, status: 1, startTime: 1 }, { name: 'doctor_schedule' });
bookingSchema.index({ patientId: 1, startTime: -1, _id: -1 }, { name: 'patient_history' });
bookingSchema.index(
  { holdExpiresAt: 1 },
  { name: 'overdue_holds', partialFilterExpression: { status: 'HELD' } },
);
bookingSchema.index(
  { patientId: 1, holdIdempotencyKey: 1 },
  { name: 'hold_recovery', partialFilterExpression: { holdIdempotencyKey: { $exists: true } } },
);
bookingSchema.index({ startTime: -1, _id: -1 }, { name: 'admin_list' });

export const Booking = model<IBooking>('Booking', bookingSchema);
