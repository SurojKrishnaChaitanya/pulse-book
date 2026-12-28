import type { ClientSession, Types } from 'mongoose';
import { DoctorProfile, type IDoctorProfile } from '../models/doctorProfile.model.js';

export interface CreateDoctorProfileData {
  userId: Types.ObjectId;
  timezone: string;
  specialty: string;
  bio?: string;
}

export async function createDoctorProfile(
  data: CreateDoctorProfileData,
  session?: ClientSession,
): Promise<IDoctorProfile> {
  if (session) {
    const [created] = await DoctorProfile.create([data], { session });
    if (!created) {
      throw new Error('Failed to create doctor profile inside transaction');
    }
    return created.toObject();
  }
  const created = await DoctorProfile.create(data);
  return created.toObject();
}

export async function findDoctorProfileByUserId(
  userId: string | Types.ObjectId,
  session?: ClientSession,
): Promise<IDoctorProfile | null> {
  const query = DoctorProfile.findOne({ userId });
  if (session) {
    query.session(session);
  }
  return query.lean<IDoctorProfile>().exec();
}
