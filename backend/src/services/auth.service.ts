import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import type { AppEnv } from '../config/env.js';
import { createDoctorProfile } from '../repositories/doctorProfile.repository.js';
import {
  claimRefreshTokenForRotation,
  createRefreshToken,
  findRefreshTokenByHash,
  revokeRefreshTokenByHash,
  revokeTokenFamily,
} from '../repositories/refreshToken.repository.js';
import {
  createUser,
  findUserByEmailWithPassword,
  findUserById,
} from '../repositories/user.repository.js';
import type { IUser } from '../models/user.model.js';
import type { AuthDto, UserDto } from '../types/domain.js';
import { AppError } from '../utils/AppError.js';
import type { Clock } from '../utils/clock.js';
import { generateOpaqueToken, hashPassword, sha256, verifyPassword } from '../utils/hash.js';
import { signAccessToken } from '../utils/tokens.js';
import type { LoginBody, RegisterBody } from '../validators/auth.validator.js';
import { recordAudit } from './audit.service.js';

export interface RequestMeta {
  userAgent?: string;
  ip?: string;
}

export interface AuthSessionResult {
  auth: AuthDto;
  refreshToken: string;
  refreshExpiresAt: Date;
}

export interface AuthServiceDeps {
  env: AppEnv;
  clock: Clock;
}

function toUserDto(user: IUser): UserDto {
  return {
    id: user._id.toString(),
    email: user.email,
    fullName: user.fullName,
    role: user.role,
    timezone: user.timezone,
  };
}

function refreshExpiryDate(nowMs: number, ttlDays: number): Date {
  return new Date(nowMs + ttlDays * 24 * 60 * 60 * 1000);
}

// Dummy argon2id hash generated on first miss to keep timing similar on unknown emails.
let dummyHashPromise: Promise<string> | null = null;
function getDummyPasswordHash(): Promise<string> {
  if (!dummyHashPromise) {
    dummyHashPromise = hashPassword('pulsebook-timing-equalization-dummy-password');
  }
  return dummyHashPromise;
}

export function createAuthService(deps: AuthServiceDeps) {
  const { env, clock } = deps;

  async function register(input: RegisterBody, meta: RequestMeta): Promise<AuthSessionResult> {
    const passwordHash = await hashPassword(input.password);
    const now = clock.now();
    const rawRefreshToken = generateOpaqueToken();
    const tokenHash = sha256(rawRefreshToken);
    const familyId = randomUUID();
    const refreshExpiresAt = refreshExpiryDate(now.getTime(), env.REFRESH_TOKEN_TTL_DAYS);

    let createdUser: IUser | null = null;

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(
        async () => {
          const user = await createUser(
            {
              email: input.email,
              passwordHash,
              fullName: input.fullName,
              role: input.role,
              timezone: input.timezone,
            },
            session,
          );

          if (input.role === 'DOCTOR') {
            if (!input.specialty) {
              throw new AppError(400, 'VALIDATION_ERROR', 'Specialty is required for doctors.');
            }
            await createDoctorProfile(
              {
                userId: user._id,
                timezone: input.timezone,
                specialty: input.specialty,
              },
              session,
            );
          }

          await createRefreshToken(
            {
              userId: user._id,
              tokenHash,
              familyId,
              expiresAt: refreshExpiresAt,
              ...(meta.userAgent !== undefined ? { userAgent: meta.userAgent } : {}),
              ...(meta.ip !== undefined ? { ip: meta.ip } : {}),
            },
            session,
          );

          await recordAudit(
            {
              actorId: user._id,
              actorRole: user.role,
              action: 'USER_REGISTERED',
              entityType: 'User',
              entityId: user._id,
              metadata: { role: user.role },
            },
            session,
          );

          createdUser = user;
        },
        {
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
        },
      );
    } finally {
      await session.endSession();
    }

    if (!createdUser) {
      throw new AppError(500, 'INTERNAL_ERROR', 'Registration failed.');
    }

    const userDoc: IUser = createdUser;
    const accessToken = signAccessToken(
      { sub: userDoc._id.toString(), role: userDoc.role },
      env.JWT_ACCESS_SECRET,
      env.JWT_ACCESS_TTL,
    );

    return {
      auth: {
        user: toUserDto(userDoc),
        accessToken,
      },
      refreshToken: rawRefreshToken,
      refreshExpiresAt,
    };
  }

  async function login(input: LoginBody, meta: RequestMeta): Promise<AuthSessionResult> {
    const user = await findUserByEmailWithPassword(input.email);
    if (!user) {
      // Equalize response timing against argon2 verification.
      const dummyHash = await getDummyPasswordHash();
      await verifyPassword(dummyHash, input.password);
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }

    const passwordMatches = await verifyPassword(user.passwordHash, input.password);
    if (!passwordMatches || !user.isActive) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }

    const now = clock.now();
    const rawRefreshToken = generateOpaqueToken();
    const tokenHash = sha256(rawRefreshToken);
    const familyId = randomUUID();
    const refreshExpiresAt = refreshExpiryDate(now.getTime(), env.REFRESH_TOKEN_TTL_DAYS);

    await createRefreshToken({
      userId: user._id,
      tokenHash,
      familyId,
      expiresAt: refreshExpiresAt,
      ...(meta.userAgent !== undefined ? { userAgent: meta.userAgent } : {}),
      ...(meta.ip !== undefined ? { ip: meta.ip } : {}),
    });

    const accessToken = signAccessToken(
      { sub: user._id.toString(), role: user.role },
      env.JWT_ACCESS_SECRET,
      env.JWT_ACCESS_TTL,
    );

    return {
      auth: {
        user: toUserDto(user),
        accessToken,
      },
      refreshToken: rawRefreshToken,
      refreshExpiresAt,
    };
  }

  async function refresh(
    rawRefreshToken: string | undefined,
    meta: RequestMeta,
  ): Promise<AuthSessionResult> {
    if (!rawRefreshToken || rawRefreshToken.trim().length === 0) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Refresh token is missing.');
    }

    const presentedHash = sha256(rawRefreshToken);
    const now = clock.now();
    const nextRawToken = generateOpaqueToken();
    const nextTokenHash = sha256(nextRawToken);
    const nextExpiresAt = refreshExpiryDate(now.getTime(), env.REFRESH_TOKEN_TTL_DAYS);

    type TxOutcome =
      | { kind: 'ROTATED'; user: IUser }
      | { kind: 'REUSED' }
      | { kind: 'INVALID' };

    const txState: { outcome: TxOutcome } = { outcome: { kind: 'INVALID' } };

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(
        async () => {
          const claimed = await claimRefreshTokenForRotation(
            presentedHash,
            now,
            nextTokenHash,
            session,
          );

          if (!claimed) {
            const existing = await findRefreshTokenByHash(presentedHash, session);
            if (existing && existing.usedAt !== null) {
              // Return a result instead of throwing so the revocation and audit log commit.
              await revokeTokenFamily(existing.familyId, now, session);
              await recordAudit(
                {
                  actorId: existing.userId,
                  actorRole: 'SYSTEM',
                  action: 'REFRESH_TOKEN_REUSE_DETECTED',
                  entityType: 'User',
                  entityId: existing.userId,
                  metadata: { familyId: existing.familyId },
                },
                session,
              );
              txState.outcome = { kind: 'REUSED' };
              return;
            }
            txState.outcome = { kind: 'INVALID' };
            return;
          }

          const user = await findUserById(claimed.userId, session);
          if (!user || !user.isActive) {
            await revokeTokenFamily(claimed.familyId, now, session);
            txState.outcome = { kind: 'INVALID' };
            return;
          }

          await createRefreshToken(
            {
              userId: claimed.userId,
              tokenHash: nextTokenHash,
              familyId: claimed.familyId,
              expiresAt: nextExpiresAt,
              ...(meta.userAgent !== undefined ? { userAgent: meta.userAgent } : {}),
              ...(meta.ip !== undefined ? { ip: meta.ip } : {}),
            },
            session,
          );

          txState.outcome = { kind: 'ROTATED', user };
        },
        {
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
        },
      );
    } finally {
      await session.endSession();
    }

    const finalOutcome = txState.outcome;
    if (finalOutcome.kind === 'REUSED') {
      throw new AppError(
        401,
        'REFRESH_TOKEN_REUSED',
        'Refresh token reuse detected. Please log in again.',
      );
    }
    if (finalOutcome.kind !== 'ROTATED') {
      throw new AppError(401, 'UNAUTHENTICATED', 'Invalid or expired refresh token.');
    }

    const accessToken = signAccessToken(
      { sub: finalOutcome.user._id.toString(), role: finalOutcome.user.role },
      env.JWT_ACCESS_SECRET,
      env.JWT_ACCESS_TTL,
    );

    return {
      auth: {
        user: toUserDto(finalOutcome.user),
        accessToken,
      },
      refreshToken: nextRawToken,
      refreshExpiresAt: nextExpiresAt,
    };
  }

  async function logout(rawRefreshToken: string | undefined): Promise<void> {
    if (!rawRefreshToken || rawRefreshToken.trim().length === 0) {
      return;
    }
    const tokenHash = sha256(rawRefreshToken);
    const now = clock.now();
    const existing = await findRefreshTokenByHash(tokenHash);
    if (!existing) {
      return;
    }
    await revokeRefreshTokenByHash(tokenHash, now);
    await revokeTokenFamily(existing.familyId, now);
  }

  async function getMe(userId: string): Promise<UserDto> {
    const user = await findUserById(userId);
    if (!user || !user.isActive) {
      throw new AppError(401, 'UNAUTHENTICATED', 'User account is unavailable.');
    }
    return toUserDto(user);
  }

  return {
    register,
    login,
    refresh,
    logout,
    getMe,
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
