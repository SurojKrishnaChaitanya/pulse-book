import type { ClientSession, Types } from 'mongoose';
import { RefreshToken, type IRefreshToken } from '../models/refreshToken.model.js';

export interface CreateRefreshTokenData {
  userId: Types.ObjectId;
  tokenHash: string;
  familyId: string;
  expiresAt: Date;
  userAgent?: string;
  ip?: string;
}

export async function createRefreshToken(
  data: CreateRefreshTokenData,
  session?: ClientSession,
): Promise<IRefreshToken> {
  if (session) {
    const [created] = await RefreshToken.create([data], { session });
    if (!created) {
      throw new Error('Failed to create refresh token inside transaction');
    }
    return created.toObject();
  }
  const created = await RefreshToken.create(data);
  return created.toObject();
}

export async function claimRefreshTokenForRotation(
  tokenHash: string,
  now: Date,
  replacedByTokenHash: string,
  session: ClientSession,
): Promise<IRefreshToken | null> {
  return RefreshToken.findOneAndUpdate(
    {
      tokenHash,
      usedAt: null,
      revokedAt: null,
      expiresAt: { $gt: now },
    },
    {
      $set: {
        usedAt: now,
        replacedByTokenHash,
      },
    },
    {
      session,
      returnDocument: 'after',
    },
  )
    .lean<IRefreshToken>()
    .exec();
}

export async function findRefreshTokenByHash(
  tokenHash: string,
  session?: ClientSession,
): Promise<IRefreshToken | null> {
  const query = RefreshToken.findOne({ tokenHash });
  if (session) {
    query.session(session);
  }
  return query.lean<IRefreshToken>().exec();
}

export async function revokeTokenFamily(
  familyId: string,
  now: Date,
  session?: ClientSession,
): Promise<number> {
  const res = await RefreshToken.updateMany(
    { familyId, revokedAt: null },
    { $set: { revokedAt: now } },
    session ? { session } : {},
  ).exec();
  return res.modifiedCount;
}

export async function revokeRefreshTokenByHash(
  tokenHash: string,
  now: Date,
  session?: ClientSession,
): Promise<IRefreshToken | null> {
  return RefreshToken.findOneAndUpdate(
    { tokenHash, revokedAt: null },
    { $set: { revokedAt: now } },
    {
      returnDocument: 'after',
      ...(session ? { session } : {}),
    },
  )
    .lean<IRefreshToken>()
    .exec();
}
