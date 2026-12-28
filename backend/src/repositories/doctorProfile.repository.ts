import mongoose, { type ClientSession, type Types } from 'mongoose';
import {
  DoctorProfile,
  type IDoctorProfile,
  type VerificationStatus,
} from '../models/doctorProfile.model.js';

export interface CreateDoctorProfileData {
  userId: Types.ObjectId;
  timezone: string;
  specialty: string;
  bio?: string;
}

export interface UpdateDoctorProfileData {
  timezone: string;
  specialty: string;
  bio: string;
}

export interface ListDoctorProfilesFilter {
  verificationStatus?: VerificationStatus;
  specialty?: string;
  cursorId?: string;
  limit: number;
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

export async function findVerifiedDoctorProfileByUserId(
  userId: string | Types.ObjectId,
  session?: ClientSession,
): Promise<IDoctorProfile | null> {
  const query = DoctorProfile.findOne({ userId, verificationStatus: 'VERIFIED' });
  if (session) {
    query.session(session);
  }
  return query.lean<IDoctorProfile>().exec();
}

export async function updateDoctorProfileByUserId(
  userId: string | Types.ObjectId,
  data: UpdateDoctorProfileData,
  session?: ClientSession,
): Promise<IDoctorProfile | null> {
  return DoctorProfile.findOneAndUpdate(
    { userId },
    {
      $set: {
        timezone: data.timezone,
        specialty: data.specialty,
        bio: data.bio,
      },
    },
    {
      returnDocument: 'after',
      ...(session ? { session } : {}),
    },
  )
    .lean<IDoctorProfile>()
    .exec();
}

export async function bumpDoctorBookingSeq(
  userId: string | Types.ObjectId,
  session: ClientSession,
): Promise<IDoctorProfile | null> {
  // Serializes concurrent availability edits and bookings for the same doctor.
  return DoctorProfile.findOneAndUpdate(
    { userId },
    { $inc: { bookingSeq: 1 } },
    { session, returnDocument: 'after' },
  )
    .lean<IDoctorProfile>()
    .exec();
}

export async function bumpVerifiedDoctorBookingSeq(
  userId: string | Types.ObjectId,
  session: ClientSession,
): Promise<IDoctorProfile | null> {
  return DoctorProfile.findOneAndUpdate(
    { userId, verificationStatus: 'VERIFIED' },
    { $inc: { bookingSeq: 1 } },
    { session, returnDocument: 'after' },
  )
    .lean<IDoctorProfile>()
    .exec();
}

export async function countDoctorsByVerificationStatus(): Promise<{
  verifiedDoctors: number;
  pendingDoctors: number;
}> {
  const [verifiedDoctors, pendingDoctors] = await Promise.all([
    DoctorProfile.countDocuments({ verificationStatus: 'VERIFIED' }).exec(),
    DoctorProfile.countDocuments({ verificationStatus: 'PENDING' }).exec(),
  ]);
  return { verifiedDoctors, pendingDoctors };
}

export async function updateDoctorVerificationStatus(
  userId: string | Types.ObjectId,
  status: VerificationStatus,
  session: ClientSession,
): Promise<IDoctorProfile | null> {
  return DoctorProfile.findOneAndUpdate(
    { userId },
    { $set: { verificationStatus: status } },
    { session, returnDocument: 'after' },
  )
    .lean<IDoctorProfile>()
    .exec();
}

function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export async function listDoctorProfiles(
  filter: ListDoctorProfilesFilter,
): Promise<IDoctorProfile[]> {
  const queryFilter: Record<string, unknown> = {};
  if (filter.verificationStatus !== undefined) {
    queryFilter.verificationStatus = filter.verificationStatus;
  }
  if (filter.specialty !== undefined && filter.specialty.trim().length > 0) {
    queryFilter.specialty = { $regex: `^${escapeRegex(filter.specialty.trim())}$`, $options: 'i' };
  }
  if (filter.cursorId !== undefined) {
    queryFilter._id = { $lt: new mongoose.Types.ObjectId(filter.cursorId) };
  }
  return DoctorProfile.find(queryFilter)
    .sort({ _id: -1 })
    .limit(filter.limit)
    .lean<IDoctorProfile[]>()
    .exec();
}
