import type { ClientSession, Types } from 'mongoose';
import {
  AvailabilityRule,
  type DayOfWeek,
  type IAvailabilityRule,
} from '../models/availabilityRule.model.js';

export interface CreateAvailabilityRuleData {
  doctorId: Types.ObjectId;
  dayOfWeek: DayOfWeek;
  startTime: string;
  endTime: string;
  slotDurationMinutes: number;
  bufferMinutes: number;
}

export interface UpdateAvailabilityRuleData {
  dayOfWeek: DayOfWeek;
  startTime: string;
  endTime: string;
  slotDurationMinutes: number;
  bufferMinutes: number;
}

export async function findRulesByDoctor(
  doctorId: string | Types.ObjectId,
  session?: ClientSession,
): Promise<IAvailabilityRule[]> {
  const query = AvailabilityRule.find({ doctorId }).sort({ dayOfWeek: 1, startTime: 1 });
  if (session) {
    query.session(session);
  }
  return query.lean<IAvailabilityRule[]>().exec();
}

export async function findRulesByDoctorAndDay(
  doctorId: string | Types.ObjectId,
  dayOfWeek: DayOfWeek,
  session?: ClientSession,
): Promise<IAvailabilityRule[]> {
  const query = AvailabilityRule.find({ doctorId, dayOfWeek }).sort({ startTime: 1 });
  if (session) {
    query.session(session);
  }
  return query.lean<IAvailabilityRule[]>().exec();
}

export async function findRuleById(
  ruleId: string | Types.ObjectId,
  session?: ClientSession,
): Promise<IAvailabilityRule | null> {
  const query = AvailabilityRule.findById(ruleId);
  if (session) {
    query.session(session);
  }
  return query.lean<IAvailabilityRule>().exec();
}

export async function createAvailabilityRule(
  data: CreateAvailabilityRuleData,
  session: ClientSession,
): Promise<IAvailabilityRule> {
  const [created] = await AvailabilityRule.create([data], { session });
  if (!created) {
    throw new Error('Failed to create availability rule');
  }
  return created.toObject();
}

export async function updateAvailabilityRuleById(
  ruleId: string | Types.ObjectId,
  data: UpdateAvailabilityRuleData,
  session: ClientSession,
): Promise<IAvailabilityRule | null> {
  return AvailabilityRule.findByIdAndUpdate(
    ruleId,
    {
      $set: {
        dayOfWeek: data.dayOfWeek,
        startTime: data.startTime,
        endTime: data.endTime,
        slotDurationMinutes: data.slotDurationMinutes,
        bufferMinutes: data.bufferMinutes,
      },
    },
    { session, returnDocument: 'after' },
  )
    .lean<IAvailabilityRule>()
    .exec();
}

export async function deleteAvailabilityRuleById(
  ruleId: string | Types.ObjectId,
  session: ClientSession,
): Promise<IAvailabilityRule | null> {
  return AvailabilityRule.findByIdAndDelete(ruleId, { session }).lean<IAvailabilityRule>().exec();
}
