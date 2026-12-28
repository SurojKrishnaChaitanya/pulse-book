import type { ClientSession, Types } from 'mongoose';
import { ACTIVE_STATUSES, Booking, type IBooking } from '../models/booking.model.js';

export async function findActiveBookingsOverlappingRange(
  doctorId: string | Types.ObjectId,
  rangeStart: Date,
  rangeEnd: Date,
  now: Date,
  session?: ClientSession,
): Promise<IBooking[]> {
  // Active means CONFIRMED, or HELD with holdExpiresAt > now.
  const query = Booking.find({
    doctorId,
    startTime: { $lt: rangeEnd },
    endTime: { $gt: rangeStart },
    $or: [
      { status: 'CONFIRMED' },
      { status: 'HELD', holdExpiresAt: { $gt: now } },
    ],
    // Include status filter so Mongo uses the doctor_schedule index.
    status: { $in: ACTIVE_STATUSES },
  }).sort({ startTime: 1 });
  if (session) {
    query.session(session);
  }
  return query.lean<IBooking[]>().exec();
}
