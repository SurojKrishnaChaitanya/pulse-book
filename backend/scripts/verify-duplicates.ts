import { connectMongo, disconnectMongo } from '../src/config/db.js';
import { getEnv } from '../src/config/env.js';
import { createLogger } from '../src/config/logger.js';
import { ACTIVE_STATUSES, Booking } from '../src/models/booking.model.js';

export interface DuplicateVerificationReport {
  exactDuplicateGroups: number;
  overlappingPairs: number;
  duplicates: { doctorId: string; startTime: string; count: number }[];
  overlaps: { doctorId: string; firstId: string; secondId: string }[];
}

export async function findDuplicatesAndOverlaps(): Promise<DuplicateVerificationReport> {
  const duplicateRows = await Booking.aggregate<{
    _id: { doctorId: string; startTime: Date };
    count: number;
  }>([
    { $match: { status: { $in: ACTIVE_STATUSES } } },
    {
      $group: {
        _id: { doctorId: { $toString: '$doctorId' }, startTime: '$startTime' },
        count: { $sum: 1 },
      },
    },
    { $match: { count: { $gt: 1 } } },
  ]).exec();

  const activeBookings = await Booking.find({ status: { $in: ACTIVE_STATUSES } })
    .select({ doctorId: 1, startTime: 1, endTime: 1 })
    .sort({ doctorId: 1, startTime: 1, endTime: 1 })
    .lean()
    .exec();

  const overlaps: DuplicateVerificationReport['overlaps'] = [];
  let prev: (typeof activeBookings)[number] | null = null;
  for (const current of activeBookings) {
    if (
      prev &&
      prev.doctorId.toString() === current.doctorId.toString() &&
      prev.endTime.getTime() > current.startTime.getTime()
    ) {
      overlaps.push({
        doctorId: current.doctorId.toString(),
        firstId: prev._id.toString(),
        secondId: current._id.toString(),
      });
    }
    if (
      !prev ||
      prev.doctorId.toString() !== current.doctorId.toString() ||
      current.endTime.getTime() > prev.endTime.getTime()
    ) {
      prev = current;
    }
  }

  return {
    exactDuplicateGroups: duplicateRows.length,
    overlappingPairs: overlaps.length,
    duplicates: duplicateRows.map((row) => ({
      doctorId: row._id.doctorId,
      startTime: row._id.startTime.toISOString(),
      count: row.count,
    })),
    overlaps,
  };
}

async function main(): Promise<void> {
  const env = getEnv();
  const logger = createLogger({ level: env.LOG_LEVEL, nodeEnv: env.NODE_ENV });
  const targetUri = process.env.VERIFY_MONGODB_URI ?? env.MONGODB_URI;

  await connectMongo({ uri: targetUri, autoIndex: false, logger });
  try {
    const report = await findDuplicatesAndOverlaps();
    logger.info(report, 'Duplicate and overlap verification complete');
    if (report.exactDuplicateGroups > 0 || report.overlappingPairs > 0) {
      process.exitCode = 1;
    }
  } finally {
    await disconnectMongo();
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.stack ?? err.message : String(err);
  process.stderr.write(`verify:duplicates failed: ${message}\n`);
  process.exit(1);
});
