import { Schema, model, type Types } from 'mongoose';
import { VERIFICATION, type VerificationStatus } from '../types/domain.js';

export { VERIFICATION, type VerificationStatus };

export interface IDoctorProfile {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  timezone: string; // IANA zone that anchors availability
  specialty: string;
  bio: string;
  verificationStatus: VerificationStatus;
  bookingSeq: number; // write guard for transactional serialization
  createdAt: Date;
  updatedAt: Date;
}

const doctorProfileSchema = new Schema<IDoctorProfile>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    timezone: { type: String, required: true },
    specialty: { type: String, required: true, trim: true, maxlength: 80 },
    bio: { type: String, default: '', maxlength: 2000 },
    verificationStatus: { type: String, enum: VERIFICATION, default: 'PENDING' },
    bookingSeq: { type: Number, default: 0 },
  },
  { timestamps: true },
);

doctorProfileSchema.index({ userId: 1 }, { unique: true, name: 'uniq_doctor_user' });
doctorProfileSchema.index(
  { verificationStatus: 1, specialty: 1 },
  { name: 'doctor_verification_specialty' },
);

export const DoctorProfile = model<IDoctorProfile>('DoctorProfile', doctorProfileSchema);
