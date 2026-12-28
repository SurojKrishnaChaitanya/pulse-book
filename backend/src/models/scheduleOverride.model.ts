import { Schema, model, type Types } from 'mongoose';
import { HHMM_REGEX } from './availabilityRule.model.js';

export const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export interface IOverrideWindow {
  startTime: string;
  endTime: string;
  slotDurationMinutes: number;
  bufferMinutes: number;
}

export interface IScheduleOverride {
  _id: Types.ObjectId;
  doctorId: Types.ObjectId;
  date: string; // "YYYY-MM-DD", doctor-local calendar date
  isUnavailable: boolean;
  windows: IOverrideWindow[]; // empty if unavailable; non-empty otherwise
  reason?: string;
  createdAt: Date;
  updatedAt: Date;
}

const windowSchema = new Schema<IOverrideWindow>(
  {
    startTime: { type: String, required: true, match: HHMM_REGEX },
    endTime: { type: String, required: true, match: HHMM_REGEX },
    slotDurationMinutes: { type: Number, required: true, min: 5, max: 240 },
    bufferMinutes: { type: Number, default: 0, min: 0, max: 120 },
  },
  { _id: false },
);

const scheduleOverrideSchema = new Schema<IScheduleOverride>(
  {
    doctorId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    date: { type: String, required: true, match: DATE_REGEX },
    isUnavailable: { type: Boolean, required: true },
    windows: { type: [windowSchema], default: [] },
    reason: { type: String, maxlength: 200 },
  },
  { timestamps: true },
);

scheduleOverrideSchema.index(
  { doctorId: 1, date: 1 },
  { unique: true, name: 'uniq_doctor_override_date' },
);

export const ScheduleOverride = model<IScheduleOverride>(
  'ScheduleOverride',
  scheduleOverrideSchema,
);
