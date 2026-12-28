import type { ClientSession, Types } from 'mongoose';
import {
  ScheduleOverride,
  type IOverrideWindow,
  type IScheduleOverride,
} from '../models/scheduleOverride.model.js';

export interface CreateOverrideData {
  doctorId: Types.ObjectId;
  date: string;
  isUnavailable: boolean;
  windows: IOverrideWindow[];
  reason?: string;
}

export async function findOverridesByDoctorInRange(
  doctorId: string | Types.ObjectId,
  fromDate: string,
  toDate: string,
  session?: ClientSession,
): Promise<IScheduleOverride[]> {
  const query = ScheduleOverride.find({
    doctorId,
    date: { $gte: fromDate, $lte: toDate },
  }).sort({ date: 1 });
  if (session) {
    query.session(session);
  }
  return query.lean<IScheduleOverride[]>().exec();
}

export async function findOverridesByDoctorAndDates(
  doctorId: string | Types.ObjectId,
  dates: readonly string[],
  session?: ClientSession,
): Promise<IScheduleOverride[]> {
  if (dates.length === 0) {
    return [];
  }
  const query = ScheduleOverride.find({
    doctorId,
    date: { $in: [...dates] },
  }).sort({ date: 1 });
  if (session) {
    query.session(session);
  }
  return query.lean<IScheduleOverride[]>().exec();
}

export async function findOverrideById(
  overrideId: string | Types.ObjectId,
  session?: ClientSession,
): Promise<IScheduleOverride | null> {
  const query = ScheduleOverride.findById(overrideId);
  if (session) {
    query.session(session);
  }
  return query.lean<IScheduleOverride>().exec();
}

export async function createScheduleOverride(
  data: CreateOverrideData,
  session: ClientSession,
): Promise<IScheduleOverride> {
  const [created] = await ScheduleOverride.create([data], { session });
  if (!created) {
    throw new Error('Failed to create schedule override');
  }
  return created.toObject();
}

export async function deleteScheduleOverrideById(
  overrideId: string | Types.ObjectId,
  session: ClientSession,
): Promise<IScheduleOverride | null> {
  return ScheduleOverride.findByIdAndDelete(overrideId, { session })
    .lean<IScheduleOverride>()
    .exec();
}
