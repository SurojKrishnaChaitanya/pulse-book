import { Schema, model, type Types } from 'mongoose';
import { ROLES, type Role } from '../types/domain.js';

export { ROLES, type Role };

export interface IUser {
  _id: Types.ObjectId;
  email: string;
  passwordHash: string;
  fullName: string;
  role: Role;
  timezone: string; // IANA, display and notification preference
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<IUser>(
  {
    email: { type: String, required: true, lowercase: true, trim: true, maxlength: 254 },
    passwordHash: { type: String, required: true, select: false },
    fullName: { type: String, required: true, trim: true, maxlength: 120 },
    role: { type: String, enum: ROLES, required: true },
    timezone: { type: String, required: true, default: 'UTC' },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true },
);

userSchema.index({ email: 1 }, { unique: true, name: 'uniq_user_email' });
userSchema.index({ role: 1, createdAt: -1 }, { name: 'user_role_created' });

export const User = model<IUser>('User', userSchema);
