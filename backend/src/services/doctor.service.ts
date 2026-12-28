import mongoose, { Types } from 'mongoose';
import type { IDoctorProfile } from '../models/doctorProfile.model.js';
import {
  findDoctorProfileByUserId,
  findVerifiedDoctorProfileByUserId,
  listDoctorProfiles,
  updateDoctorProfileByUserId,
  updateDoctorVerificationStatus,
} from '../repositories/doctorProfile.repository.js';
import { findUserById, findUsersByIds } from '../repositories/user.repository.js';
import type { DoctorDto, VerificationStatus } from '../types/domain.js';
import { AppError } from '../utils/AppError.js';
import { decodeObjectIdCursor, paginateById } from '../utils/pagination.js';
import type { AdminListDoctorsQuery, AdminVerifyDoctorBody } from '../validators/admin.validator.js';
import type { ListDoctorsQuery, UpdateDoctorProfileBody } from '../validators/doctor.validator.js';
import { recordAudit } from './audit.service.js';

function toDoctorDto(profile: IDoctorProfile, fullName: string): DoctorDto {
  return {
    doctorId: profile.userId.toString(),
    fullName,
    specialty: profile.specialty,
    bio: profile.bio,
    timezone: profile.timezone,
    verificationStatus: profile.verificationStatus,
  };
}

async function hydrateDoctorDtos(profiles: readonly IDoctorProfile[]): Promise<DoctorDto[]> {
  if (profiles.length === 0) {
    return [];
  }
  const users = await findUsersByIds(profiles.map((p) => p.userId));
  const nameById = new Map<string, string>();
  for (const user of users) {
    nameById.set(user._id.toString(), user.fullName);
  }
  return profiles.map((p) => toDoctorDto(p, nameById.get(p.userId.toString()) ?? 'Unknown Doctor'));
}

export function createDoctorService() {
  async function listVerifiedDoctors(
    query: ListDoctorsQuery,
  ): Promise<{ doctors: DoctorDto[]; nextCursor: string | null }> {
    const cursorId = decodeObjectIdCursor(query.cursor);
    const profiles = await listDoctorProfiles({
      verificationStatus: 'VERIFIED',
      limit: query.limit + 1,
      ...(query.specialty !== undefined ? { specialty: query.specialty } : {}),
      ...(cursorId !== undefined ? { cursorId } : {}),
    });
    const { page, nextCursor } = paginateById(profiles, query.limit);
    return {
      doctors: await hydrateDoctorDtos(page),
      nextCursor,
    };
  }

  async function getVerifiedDoctor(doctorId: string): Promise<DoctorDto> {
    const profile = await findVerifiedDoctorProfileByUserId(doctorId);
    if (!profile) {
      throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Verified doctor not found.');
    }
    const user = await findUserById(profile.userId);
    if (!user) {
      throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Verified doctor not found.');
    }
    return toDoctorDto(profile, user.fullName);
  }

  async function getOwnProfile(doctorId: string): Promise<DoctorDto> {
    const profile = await findDoctorProfileByUserId(doctorId);
    if (!profile) {
      throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor profile not found.');
    }
    const user = await findUserById(profile.userId);
    if (!user) {
      throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor profile not found.');
    }
    return toDoctorDto(profile, user.fullName);
  }

  async function updateOwnProfile(
    doctorId: string,
    input: UpdateDoctorProfileBody,
  ): Promise<DoctorDto> {
    const updated = await updateDoctorProfileByUserId(doctorId, {
      timezone: input.timezone,
      specialty: input.specialty,
      bio: input.bio,
    });
    if (!updated) {
      throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor profile not found.');
    }
    const user = await findUserById(updated.userId);
    if (!user) {
      throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor profile not found.');
    }
    return toDoctorDto(updated, user.fullName);
  }

  async function adminListDoctors(
    query: AdminListDoctorsQuery,
  ): Promise<{ doctors: DoctorDto[]; nextCursor: string | null }> {
    const cursorId = decodeObjectIdCursor(query.cursor);
    const profiles = await listDoctorProfiles({
      limit: query.limit + 1,
      ...(query.status !== undefined ? { verificationStatus: query.status } : {}),
      ...(cursorId !== undefined ? { cursorId } : {}),
    });
    const { page, nextCursor } = paginateById(profiles, query.limit);
    return {
      doctors: await hydrateDoctorDtos(page),
      nextCursor,
    };
  }

  async function adminUpdateVerification(
    adminId: string,
    doctorId: string,
    input: AdminVerifyDoctorBody,
  ): Promise<DoctorDto> {
    const txState: { updated: IDoctorProfile | null; previousStatus: VerificationStatus | null } = {
      updated: null,
      previousStatus: null,
    };

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(
        async () => {
          const existing = await findDoctorProfileByUserId(doctorId, session);
          if (!existing) {
            return;
          }
          const updated = await updateDoctorVerificationStatus(doctorId, input.status, session);
          if (!updated) {
            return;
          }
          await recordAudit(
            {
              actorId: new Types.ObjectId(adminId),
              actorRole: 'ADMIN',
              action: 'DOCTOR_VERIFICATION_CHANGED',
              entityType: 'DoctorProfile',
              entityId: updated._id,
              fromStatus: existing.verificationStatus,
              toStatus: input.status,
              ...(input.reason !== undefined ? { metadata: { reason: input.reason } } : {}),
            },
            session,
          );
          txState.previousStatus = existing.verificationStatus;
          txState.updated = updated;
        },
        {
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
        },
      );
    } finally {
      await session.endSession();
    }

    if (!txState.updated) {
      throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor profile not found.');
    }

    const user = await findUserById(txState.updated.userId);
    if (!user) {
      throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor profile not found.');
    }
    return toDoctorDto(txState.updated, user.fullName);
  }

  return {
    listVerifiedDoctors,
    getVerifiedDoctor,
    getOwnProfile,
    updateOwnProfile,
    adminListDoctors,
    adminUpdateVerification,
  };
}

export type DoctorService = ReturnType<typeof createDoctorService>;
