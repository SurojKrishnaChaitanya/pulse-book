import { Worker } from 'bullmq';
import type { AppLogger } from '../config/logger.js';
import {
  findConfirmedBookingsNeedingReminders,
  findOverdueHolds,
  saveReminderJobIds,
} from '../repositories/booking.repository.js';
import type { BookingService } from '../services/booking.service.js';
import type { Clock } from '../utils/clock.js';
import { REMINDER_OFFSETS, type ReminderJobIds } from './jobScheduler.js';
import {
  QUEUE_NAMES,
  SWEEPER_SCHEDULER_ID,
  reminderJobId,
  type AppQueues,
  type MaintenanceJobData,
} from './queues.js';

export interface MaintenanceWorkerDeps {
  queues: AppQueues;
  bookingService: BookingService;
  clock: Clock;
  logger: AppLogger;
}

export interface SweepResult {
  expiredCount: number;
  recreatedReminders: number;
}

export async function runSweep(deps: MaintenanceWorkerDeps): Promise<SweepResult> {
  const { queues, bookingService, clock, logger } = deps;
  const now = clock.now();
  const nowMs = now.getTime();

  let expiredCount = 0;
  const overdueHolds = await findOverdueHolds(now, 100);
  for (const hold of overdueHolds) {
    try {
      const res = await bookingService.expireHold(hold._id.toString(), now);
      if (res.expired) {
        expiredCount += 1;
      }
    } catch (err) {
      logger.warn({ err, bookingId: hold._id.toString() }, 'Sweeper failed to expire overdue hold');
    }
  }

  let recreatedReminders = 0;
  const confirmedNeedingReminders = await findConfirmedBookingsNeedingReminders(now, 100);
  for (const booking of confirmedNeedingReminders) {
    const id = booking._id.toString();
    const addedIds: ReminderJobIds = {};

    for (const { kind, offsetMs } of REMINDER_OFFSETS) {
      if (booking.remindersSentAt?.[kind] !== undefined) {
        continue;
      }
      const delay = booking.startTime.getTime() - offsetMs - nowMs;
      if (delay <= 0) {
        continue;
      }
      const jobId = reminderJobId(kind, id);
      const existing = await queues.remindersQueue.getJob(jobId);
      if (existing) {
        continue;
      }
      await queues.remindersQueue.add(
        `send-reminder-${kind}`,
        { bookingId: id, kind },
        {
          jobId,
          delay,
          attempts: 5,
          backoff: { type: 'exponential', delay: 30_000 },
          removeOnComplete: true,
          removeOnFail: false,
        },
      );
      addedIds[kind] = jobId;
      recreatedReminders += 1;
    }

    if (addedIds.t24h !== undefined || addedIds.t1h !== undefined) {
      await saveReminderJobIds(booking._id, addedIds);
    }
  }

  if (expiredCount > 0 || recreatedReminders > 0) {
    logger.info({ expiredCount, recreatedReminders }, 'Maintenance sweep reconciled bookings');
  }
  return { expiredCount, recreatedReminders };
}

export async function registerSweeperScheduler(
  queues: AppQueues,
  intervalMs: number,
  logger: AppLogger,
): Promise<void> {
  await queues.maintenanceQueue.upsertJobScheduler(
    SWEEPER_SCHEDULER_ID,
    { every: intervalMs },
    {
      name: 'sweep',
      data: { triggeredBy: 'scheduler' },
      opts: {
        removeOnComplete: true,
        removeOnFail: { count: 20 },
      },
    },
  );
  logger.info({ intervalMs, schedulerId: SWEEPER_SCHEDULER_ID }, 'Maintenance sweeper registered');
}

export function createMaintenanceWorker(
  deps: MaintenanceWorkerDeps,
): Worker<MaintenanceJobData, SweepResult> {
  const worker = new Worker<MaintenanceJobData, SweepResult>(
    QUEUE_NAMES.MAINTENANCE,
    () => runSweep(deps),
    {
      connection: deps.queues.connectionOptions,
      prefix: deps.queues.prefix,
      concurrency: 1,
    },
  );

  worker.on('failed', (job, err) => {
    deps.logger.warn({ jobId: job?.id, err: err.message }, 'Maintenance sweep job failed');
  });

  worker.on('error', (err) => {
    deps.logger.warn({ err: err.message }, 'Maintenance worker error');
  });

  return worker;
}
