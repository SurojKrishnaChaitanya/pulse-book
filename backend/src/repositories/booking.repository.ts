import mongoose, { type ClientSession, type Types } from 'mongoose';
import {
  ACTIVE_STATUSES,
  BOOKING_STATUSES,
  Booking,
  type BookingStatus,
  type IBooking,
} from '../models/booking.model.js';
import type { Role } from '../types/domain.js';
import type { DateIdCursor } from '../utils/pagination.js';

export interface CreateHeldBookingData {
  doctorId: Types.ObjectId;
  patientId: Types.ObjectId;
  startTime: Date;
  endTime: Date;
  holdExpiresAt: Date;
  holdIdempotencyKey: string;
}

export interface ListBookingsFilter {
  patientId?: Types.ObjectId;
  doctorId?: Types.ObjectId;
  status?: BookingStatus;
  from?: Date;
  to?: Date;
  cursor?: DateIdCursor;
  limit: number;
}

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
    $or: [{ status: 'CONFIRMED' }, { status: 'HELD', holdExpiresAt: { $gt: now } }],
    status: { $in: ACTIVE_STATUSES },
  }).sort({ startTime: 1 });
  if (session) {
    query.session(session);
  }
  return query.lean<IBooking[]>().exec();
}

export async function findAnyActiveBookingOverlapping(
  doctorId: string | Types.ObjectId,
  startTime: Date,
  endTime: Date,
  session: ClientSession,
): Promise<IBooking | null> {
  return Booking.findOne({
    doctorId,
    status: { $in: ACTIVE_STATUSES },
    startTime: { $lt: endTime },
    endTime: { $gt: startTime },
  })
    .session(session)
    .lean<IBooking>()
    .exec();
}

export async function findOverdueHoldsOverlapping(
  doctorId: string | Types.ObjectId,
  startTime: Date,
  endTime: Date,
  now: Date,
  session: ClientSession,
): Promise<IBooking[]> {
  return Booking.find({
    doctorId,
    status: 'HELD',
    holdExpiresAt: { $lte: now },
    startTime: { $lt: endTime },
    endTime: { $gt: startTime },
  })
    .session(session)
    .lean<IBooking[]>()
    .exec();
}

export async function createHeldBooking(
  data: CreateHeldBookingData,
  session: ClientSession,
): Promise<IBooking> {
  const [created] = await Booking.create(
    [
      {
        doctorId: data.doctorId,
        patientId: data.patientId,
        startTime: data.startTime,
        endTime: data.endTime,
        status: 'HELD',
        holdExpiresAt: data.holdExpiresAt,
        holdIdempotencyKey: data.holdIdempotencyKey,
        reminderJobIds: {},
        remindersSentAt: {},
      },
    ],
    { session },
  );
  if (!created) {
    throw new Error('Failed to create held booking');
  }
  return created.toObject();
}

export async function findBookingById(
  bookingId: string | Types.ObjectId,
  session?: ClientSession,
): Promise<IBooking | null> {
  const query = Booking.findById(bookingId);
  if (session) {
    query.session(session);
  }
  return query.lean<IBooking>().exec();
}

export async function findBookingByPatientAndHoldKey(
  patientId: string | Types.ObjectId,
  holdIdempotencyKey: string,
  session?: ClientSession,
): Promise<IBooking | null> {
  const query = Booking.findOne({ patientId, holdIdempotencyKey });
  if (session) {
    query.session(session);
  }
  return query.lean<IBooking>().exec();
}

export async function conditionalConfirmBooking(
  bookingId: Types.ObjectId,
  patientId: Types.ObjectId,
  now: Date,
  confirmIdempotencyKey: string,
  visitReason: string | undefined,
  session: ClientSession,
): Promise<IBooking | null> {
  const update: Record<string, unknown> = {
    status: 'CONFIRMED',
    confirmedAt: now,
    confirmIdempotencyKey,
  };
  if (visitReason !== undefined) {
    update.visitReason = visitReason;
  }
  return Booking.findOneAndUpdate(
    {
      _id: bookingId,
      patientId,
      status: 'HELD',
      holdExpiresAt: { $gt: now },
    },
    { $set: update },
    { session, returnDocument: 'after' },
  )
    .lean<IBooking>()
    .exec();
}

export async function conditionalExpireBooking(
  bookingId: Types.ObjectId,
  now: Date,
  session: ClientSession,
): Promise<IBooking | null> {
  return Booking.findOneAndUpdate(
    {
      _id: bookingId,
      status: 'HELD',
      holdExpiresAt: { $lte: now },
    },
    { $set: { status: 'EXPIRED' } },
    { session, returnDocument: 'after' },
  )
    .lean<IBooking>()
    .exec();
}

export async function conditionalCancelBooking(
  filter: Record<string, unknown>,
  actorId: Types.ObjectId,
  actorRole: Role,
  now: Date,
  reason: string | undefined,
  session: ClientSession,
): Promise<IBooking | null> {
  const update: Record<string, unknown> = {
    status: 'CANCELLED',
    cancelledAt: now,
    cancelledBy: actorId,
    cancelledByRole: actorRole,
  };
  if (reason !== undefined) {
    update.cancellationReason = reason;
  }
  return Booking.findOneAndUpdate(
    filter,
    { $set: update },
    { session, returnDocument: 'after' },
  )
    .lean<IBooking>()
    .exec();
}

export async function conditionalCloseBooking(
  bookingId: Types.ObjectId,
  doctorId: Types.ObjectId,
  targetStatus: 'COMPLETED' | 'NO_SHOW',
  now: Date,
  session: ClientSession,
): Promise<IBooking | null> {
  return Booking.findOneAndUpdate(
    {
      _id: bookingId,
      doctorId,
      status: 'CONFIRMED',
      endTime: { $lte: now },
    },
    {
      $set: {
        status: targetStatus,
        closedAt: now,
      },
    },
    { session, returnDocument: 'after' },
  )
    .lean<IBooking>()
    .exec();
}

export async function listBookings(filter: ListBookingsFilter): Promise<IBooking[]> {
  const queryFilter: Record<string, unknown> = {};
  if (filter.patientId !== undefined) {
    queryFilter.patientId = filter.patientId;
  }
  if (filter.doctorId !== undefined) {
    queryFilter.doctorId = filter.doctorId;
  }
  if (filter.status !== undefined) {
    queryFilter.status = filter.status;
  }
  if (filter.from !== undefined || filter.to !== undefined) {
    const startRange: Record<string, Date> = {};
    if (filter.from !== undefined) {
      startRange.$gte = filter.from;
    }
    if (filter.to !== undefined) {
      startRange.$lte = filter.to;
    }
    queryFilter.startTime = startRange;
  }
  if (filter.cursor !== undefined) {
    const cursorId = new mongoose.Types.ObjectId(filter.cursor.id);
    queryFilter.$or = [
      { startTime: { $lt: filter.cursor.date } },
      { startTime: filter.cursor.date, _id: { $lt: cursorId } },
    ];
  }

  return Booking.find(queryFilter)
    .sort({ startTime: -1, _id: -1 })
    .limit(filter.limit)
    .lean<IBooking[]>()
    .exec();
}

export async function aggregateBookingMetrics(
  from: Date | undefined,
  to: Date | undefined,
): Promise<{
  bookingsByStatus: Record<BookingStatus, number>;
  totalHolds: number;
  confirmedAtLeastOnce: number;
  cancelledCount: number;
}> {
  const match: Record<string, unknown> = {};
  if (from !== undefined || to !== undefined) {
    const createdRange: Record<string, Date> = {};
    if (from !== undefined) {
      createdRange.$gte = from;
    }
    if (to !== undefined) {
      createdRange.$lte = to;
    }
    match.createdAt = createdRange;
  }

  const pipeline: mongoose.PipelineStage[] = [];
  if (Object.keys(match).length > 0) {
    pipeline.push({ $match: match });
  }
  pipeline.push({
    $group: {
      _id: '$status',
      count: { $sum: 1 },
      confirmedAtLeastOnce: {
        $sum: {
          $cond: [{ $ne: [{ $ifNull: ['$confirmedAt', null] }, null] }, 1, 0],
        },
      },
    },
  });

  const rows = await Booking.aggregate<{
    _id: BookingStatus;
    count: number;
    confirmedAtLeastOnce: number;
  }>(pipeline).exec();

  const bookingsByStatus = Object.fromEntries(
    BOOKING_STATUSES.map((status) => [status, 0]),
  ) as Record<BookingStatus, number>;

  let totalHolds = 0;
  let confirmedAtLeastOnce = 0;
  for (const row of rows) {
    bookingsByStatus[row._id] = row.count;
    totalHolds += row.count;
    confirmedAtLeastOnce += row.confirmedAtLeastOnce;
  }

  return {
    bookingsByStatus,
    totalHolds,
    confirmedAtLeastOnce,
    cancelledCount: bookingsByStatus.CANCELLED,
  };
}

export async function saveReminderJobIds(
  bookingId: string | Types.ObjectId,
  jobIds: { t24h?: string; t1h?: string },
): Promise<void> {
  const updates: Record<string, string> = {};
  if (jobIds.t24h !== undefined) {
    updates['reminderJobIds.t24h'] = jobIds.t24h;
  }
  if (jobIds.t1h !== undefined) {
    updates['reminderJobIds.t1h'] = jobIds.t1h;
  }
  if (Object.keys(updates).length === 0) {
    return;
  }
  await Booking.updateOne({ _id: bookingId }, { $set: updates }).exec();
}

export async function markReminderSent(
  bookingId: string | Types.ObjectId,
  kind: 't24h' | 't1h',
  sentAt: Date,
): Promise<boolean> {
  const field = `remindersSentAt.${kind}`;
  const res = await Booking.updateOne(
    { _id: bookingId, [field]: { $exists: false } },
    { $set: { [field]: sentAt } },
  ).exec();
  return res.modifiedCount > 0;
}

export async function findOverdueHolds(now: Date, limit = 100): Promise<IBooking[]> {
  return Booking.find({
    status: 'HELD',
    holdExpiresAt: { $lte: now },
  })
    .sort({ holdExpiresAt: 1 })
    .limit(limit)
    .lean<IBooking[]>()
    .exec();
}

export async function findConfirmedBookingsNeedingReminders(
  now: Date,
  limit = 100,
): Promise<IBooking[]> {
  return Booking.find({
    status: 'CONFIRMED',
    startTime: { $gt: now },
    $or: [
      { 'remindersSentAt.t24h': { $exists: false } },
      { 'remindersSentAt.t1h': { $exists: false } },
    ],
  })
    .sort({ startTime: 1 })
    .limit(limit)
    .lean<IBooking[]>()
    .exec();
}
