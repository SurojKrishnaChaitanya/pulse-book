import { Schema, model, type Types } from 'mongoose';

export type DayOfWeek = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export interface IAvailabilityRule {
  _id: Types.ObjectId;
  doctorId: Types.ObjectId;
  dayOfWeek: DayOfWeek; // 0 = Sunday. Luxon: dt.weekday % 7
  startTime: string; // "HH:mm", doctor-local
  endTime: string; // "HH:mm", must be > startTime
  slotDurationMinutes: number;
  bufferMinutes: number;
  createdAt: Date;
  updatedAt: Date;
}

export const HHMM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

const availabilityRuleSchema = new Schema<IAvailabilityRule>(
  {
    doctorId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    dayOfWeek: { type: Number, required: true, min: 0, max: 6 },
    startTime: { type: String, required: true, match: HHMM_REGEX },
    endTime: { type: String, required: true, match: HHMM_REGEX },
    slotDurationMinutes: { type: Number, required: true, min: 5, max: 240 },
    bufferMinutes: { type: Number, default: 0, min: 0, max: 120 },
  },
  { timestamps: true },
);

availabilityRuleSchema.index(
  { doctorId: 1, dayOfWeek: 1, startTime: 1 },
  { unique: true, name: 'uniq_doctor_day_start' },
);

export const AvailabilityRule = model<IAvailabilityRule>(
  'AvailabilityRule',
  availabilityRuleSchema,
);
