import type { AppLogger } from '../config/logger.js';
import type { Clock } from '../utils/clock.js';
import { holdExpireJobId, reminderJobId, type AppQueues } from './queues.js';

export interface ReminderJobIds {
  t24h?: string;
  t1h?: string;
}

export interface JobScheduler {
  scheduleHoldExpiry(bookingId: string, holdExpiresAt: Date): Promise<void>;
  removeHoldExpiry(bookingId: string): Promise<void>;
  scheduleReminders(booking: { id: string; startTime: Date }): Promise<ReminderJobIds>;
  removeReminders(jobIds: ReminderJobIds): Promise<void>;
}

export const noopJobScheduler: JobScheduler = {
  scheduleHoldExpiry: () => Promise.resolve(),
  removeHoldExpiry: () => Promise.resolve(),
  scheduleReminders: () => Promise.resolve({}),
  removeReminders: () => Promise.resolve(),
};

const HOUR_MS = 60 * 60 * 1000;
export const REMINDER_OFFSETS: readonly { kind: 't24h' | 't1h'; offsetMs: number }[] = [
  { kind: 't24h', offsetMs: 24 * HOUR_MS },
  { kind: 't1h', offsetMs: 1 * HOUR_MS },
];

export interface BullJobSchedulerOptions {
  reminderBackoffDelayMs?: number;
  holdExpiryBackoffDelayMs?: number;
}

export function createBullJobScheduler(
  queues: AppQueues,
  clock: Clock,
  logger: AppLogger,
  options: BullJobSchedulerOptions = {},
): JobScheduler {
  const reminderBackoffMs = options.reminderBackoffDelayMs ?? 30_000;
  const holdExpiryBackoffMs = options.holdExpiryBackoffDelayMs ?? 2_000;

  return {
    async scheduleHoldExpiry(bookingId, holdExpiresAt) {
      const delay = Math.max(0, holdExpiresAt.getTime() - clock.nowMs());
      await queues.holdExpiryQueue.add(
        'expire-hold',
        { bookingId },
        {
          jobId: holdExpireJobId(bookingId),
          delay,
          attempts: 5,
          backoff: { type: 'exponential', delay: holdExpiryBackoffMs },
          removeOnComplete: true,
          removeOnFail: { count: 100 },
        },
      );
    },

    async removeHoldExpiry(bookingId) {
      const jobId = holdExpireJobId(bookingId);
      const job = await queues.holdExpiryQueue.getJob(jobId);
      if (!job) {
        return;
      }
      try {
        await job.remove();
      } catch (err) {
        logger.debug({ err, jobId }, 'Could not remove hold-expiry job (may already be running)');
      }
    },

    async scheduleReminders(booking) {
      const nowMs = clock.nowMs();
      const jobIds: ReminderJobIds = {};

      for (const { kind, offsetMs } of REMINDER_OFFSETS) {
        const delay = booking.startTime.getTime() - offsetMs - nowMs;
        if (delay <= 0) {
          continue;
        }
        const jobId = reminderJobId(kind, booking.id);
        await queues.remindersQueue.add(
          `send-reminder-${kind}`,
          { bookingId: booking.id, kind },
          {
            jobId,
            delay,
            attempts: 5,
            backoff: { type: 'exponential', delay: reminderBackoffMs },
            removeOnComplete: true,
            // Retain failed reminder jobs so operators can inspect dead letters.
            removeOnFail: false,
          },
        );
        jobIds[kind] = jobId;
      }

      return jobIds;
    },

    async removeReminders(jobIds) {
      const ids = [jobIds.t24h, jobIds.t1h].filter((id): id is string => id !== undefined);
      for (const jobId of ids) {
        const job = await queues.remindersQueue.getJob(jobId);
        if (!job) {
          continue;
        }
        try {
          await job.remove();
        } catch (err) {
          logger.debug({ err, jobId }, 'Could not remove reminder job (may already be running)');
        }
      }
    },
  };
}
