import { Schema, model, type Types } from 'mongoose';

export interface IRefreshToken {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  tokenHash: string; // SHA-256 of an opaque 256-bit random token
  familyId: string; // UUID, one per login
  expiresAt: Date;
  usedAt: Date | null; // set when rotated
  revokedAt: Date | null;
  replacedByTokenHash: string | null;
  userAgent?: string;
  ip?: string;
  createdAt: Date;
  updatedAt: Date;
}

const refreshTokenSchema = new Schema<IRefreshToken>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    tokenHash: { type: String, required: true },
    familyId: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    usedAt: { type: Date, default: null },
    revokedAt: { type: Date, default: null },
    replacedByTokenHash: { type: String, default: null },
    userAgent: String,
    ip: String,
  },
  { timestamps: true },
);

refreshTokenSchema.index({ tokenHash: 1 }, { unique: true, name: 'uniq_refresh_token_hash' });
refreshTokenSchema.index({ familyId: 1 }, { name: 'refresh_token_family' });
refreshTokenSchema.index({ userId: 1 }, { name: 'refresh_token_user' });
refreshTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0, name: 'refresh_token_ttl' });

export const RefreshToken = model<IRefreshToken>('RefreshToken', refreshTokenSchema);
