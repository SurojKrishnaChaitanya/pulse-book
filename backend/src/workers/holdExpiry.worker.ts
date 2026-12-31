import { DelayedError, Worker, type Job } from 'bullmq';
import type { AppLogger } from '../config/logger.js';
import { findBookingById } from '../repositories/booking.repository.js';
import type { BookingService } from '../services/booking.service.js';
import type { Clock } from '../utils/clock.js';
import { QUEUE_NAMES, type AppQueues, type HoldExpiryJobData } from './queues.js';

export interface HoldExpiryWorkerDeps {
  queues: AppQueues;
  bookingService: BookingService;
  clock: Clock;
  logger: AppLogger;
}

export interface HoldExpiryJobResult {
  action: 'skipped' | 'expired' | 'already_handled';
}

export function createHoldExpiryWorker(deps: HoldExpiryWorkerDeps): Worker<HoldExpiryJobData, HoldExpiryJobResult> {
  const { queues, bookingService, clock, logger } = deps;

  const processor = async (
    job: Job<HoldExpiryJobData, HoldExpiryJobResult>,
    token?: string,
  ): Promise<HoldExpiryJobResult> => {
    const booking = await findBookingById(job.data.bookingId);
    if (!booking || booking.status !== 'HELD') {
      return { action: 'skipped' };
    }

    const nowMs = clock.nowMs();
    if (booking.holdExpiresAt.getTime() > nowMs) {
      // Early-firing job: push it back to the exact holdExpiresAt timestamp.
      await job.moveToDelayed(booking.holdExpiresAt.getTime(), token);
      throw new DelayedError();
    }

    const result = await bookingService.expireHold(job.data.bookingId, new Date(nowMs));
    return { action: result.expired ? 'expired' : 'already_handled' };
  };

  const worker = new Worker<HoldExpiryJobData, HoldExpiryJobResult>(
    QUEUE_NAMES.HOLD_EXPIRY,
    processor,
    {
      connection: queues.connectionOptions,
      prefix: queues.prefix,
      concurrency: 5,
    },
  );

  worker.on('failed', (job, err) => {
    if (err instanceof DelayedError) {
      return;
    }
    logger.warn(
      { jobId: job?.id, bookingId: job?.data.bookingId, err: err.message },
      'Hold-expiry job failed',
    );
  });

  worker.on('error', (err) => {
    logger.warn({ err: err.message }, 'Hold-expiry worker error');
  });

  return worker;
}
