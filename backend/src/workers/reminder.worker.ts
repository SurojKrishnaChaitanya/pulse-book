import { Worker, type Job } from 'bullmq';
import type { AppLogger } from '../config/logger.js';
import { findBookingById, markReminderSent } from '../repositories/booking.repository.js';
import { findDoctorProfileByUserId } from '../repositories/doctorProfile.repository.js';
import { findUserById } from '../repositories/user.repository.js';
import type { NotificationService } from '../services/notification.service.js';
import type { Clock } from '../utils/clock.js';
import { QUEUE_NAMES, type AppQueues, type ReminderJobData } from './queues.js';

export interface ReminderWorkerDeps {
  queues: AppQueues;
  notificationService: NotificationService;
  clock: Clock;
  logger: AppLogger;
}

export interface ReminderJobResult {
  action: 'skipped_not_confirmed' | 'already_sent' | 'skipped_missing_user' | 'sent';
}

export function createReminderWorker(deps: ReminderWorkerDeps): Worker<ReminderJobData, ReminderJobResult> {
  const { queues, notificationService, clock, logger } = deps;

  const processor = async (
    job: Job<ReminderJobData, ReminderJobResult>,
  ): Promise<ReminderJobResult> => {
    const { bookingId, kind } = job.data;
    const booking = await findBookingById(bookingId);

    if (!booking || booking.status !== 'CONFIRMED') {
      return { action: 'skipped_not_confirmed' };
    }

    if (booking.remindersSentAt?.[kind] !== undefined) {
      return { action: 'already_sent' };
    }

    const [patient, doctor, doctorProfile] = await Promise.all([
      findUserById(booking.patientId),
      findUserById(booking.doctorId),
      findDoctorProfileByUserId(booking.doctorId),
    ]);

    if (!patient || !doctor) {
      logger.warn({ bookingId, kind }, 'Skipping reminder because patient or doctor is missing');
      return { action: 'skipped_missing_user' };
    }

    // Do not swallow SMTP failures: let BullMQ retry with exponential backoff.
    await notificationService.sendBookingReminder({
      to: patient.email,
      patientName: patient.fullName,
      doctorName: doctor.fullName,
      doctorTimezone: doctorProfile?.timezone ?? 'UTC',
      startTime: booking.startTime,
      kind,
    });

    await markReminderSent(booking._id, kind, clock.now());
    return { action: 'sent' };
  };

  const worker = new Worker<ReminderJobData, ReminderJobResult>(
    QUEUE_NAMES.REMINDERS,
    processor,
    {
      connection: queues.connectionOptions,
      prefix: queues.prefix,
      concurrency: 5,
    },
  );

  worker.on('failed', (job, err) => {
    logger.warn(
      {
        jobId: job?.id,
        bookingId: job?.data.bookingId,
        kind: job?.data.kind,
        attemptsMade: job?.attemptsMade,
        err: err.message,
      },
      'Reminder job failed',
    );
  });

  worker.on('error', (err) => {
    logger.warn({ err: err.message }, 'Reminder worker error');
  });

  return worker;
}
