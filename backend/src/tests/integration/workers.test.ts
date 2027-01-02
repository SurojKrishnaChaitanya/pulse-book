import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../app.js';
import { connectMongo, disconnectMongo, pingMongo } from '../../config/db.js';
import { createLogger } from '../../config/logger.js';
import { connectRedis, createRedisClient, disconnectRedis, pingRedis } from '../../config/redis.js';
import { AuditLog } from '../../models/auditLog.model.js';
import { Booking } from '../../models/booking.model.js';
import { User } from '../../models/user.model.js';
import { createBookingService } from '../../services/booking.service.js';
import { createRedisSlotLockService } from '../../services/lock.service.js';
import {
  createInMemoryEmailTransport,
  createNotificationService,
} from '../../services/notification.service.js';
import type { EventPublisher, SlotEvent } from '../../sockets/eventPublisher.js';
import type { AuthDto, BookingDto, SlotsDto } from '../../types/domain.js';
import type { SuccessEnvelope } from '../../utils/apiResponse.js';
import { systemClock } from '../../utils/clock.js';
import { hashPassword } from '../../utils/hash.js';
import { createRedisKeys } from '../../utils/redisKeys.js';
import { createHoldExpiryWorker } from '../../workers/holdExpiry.worker.js';
import { createBullJobScheduler, type JobScheduler } from '../../workers/jobScheduler.js';
import { runSweep } from '../../workers/maintenance.worker.js';
import {
  createQueues,
  holdExpireJobId,
  reminderJobId,
  type AppQueues,
} from '../../workers/queues.js';
import { createReminderWorker } from '../../workers/reminder.worker.js';
import { makeDoctorPayload, makePatientPayload } from '../setup/factories.js';
import { buildTestEnv, cleanDatabase, cleanRedisPrefix } from '../setup/testContext.js';
import type { Redis } from 'ioredis';
import type { Express } from 'express';

const WORKER_REDIS_PREFIX = 'pb:test:workers:';

async function waitFor<T>(
  check: () => Promise<T | null | undefined | false>,
  timeoutMs = 10_000,
  intervalMs = 100,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await check();
    if (val) {
      return val;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

function getNextMondayUtc(daysAheadMin = 3): Date {
  const d = new Date();
  d.setUTCHours(9, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + daysAheadMin);
  while (d.getUTCDay() !== 1) {
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return d;
}

describe('Phase 4 BullMQ workers (hold-expiry, sweeper, reminders)', () => {
  const logger = createLogger({ level: 'silent', nodeEnv: 'test' });
  let redis: Redis;
  let queues: AppQueues;
  let app: Express;
  let bookingService: ReturnType<typeof createBookingService>;
  let jobScheduler: JobScheduler;
  let releasedEvents: (SlotEvent & { reason: 'EXPIRED' | 'CANCELLED' })[] = [];
  let emailTransport = createInMemoryEmailTransport();
  let failEmail = false;
  let holdExpiryWorker: ReturnType<typeof createHoldExpiryWorker>;
  let reminderWorker: ReturnType<typeof createReminderWorker>;

  const env = {
    ...buildTestEnv({ HOLD_TTL_SECONDS: '2' }),
    REDIS_KEY_PREFIX: WORKER_REDIS_PREFIX,
  };

  const eventPublisher: EventPublisher = {
    publishSlotHeld: () => Promise.resolve(),
    publishSlotConfirmed: () => Promise.resolve(),
    publishSlotReleased(event) {
      releasedEvents.push(event);
      return Promise.resolve();
    },
  };

  async function registerAndVerifyDoctorWithWeek() {
    const password = 'AdminStrongPassword123!';
    const admin = await User.create({
      email: `admin-${randomUUID().slice(0, 6)}@example.com`,
      passwordHash: await hashPassword(password),
      fullName: 'Test Admin',
      role: 'ADMIN',
      timezone: 'UTC',
      isActive: true,
    });
    const adminLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: admin.email, password })
      .expect(200);
    const adminToken = (adminLogin.body as SuccessEnvelope<AuthDto>).data.accessToken;

    const docReg = await request(app)
      .post('/api/v1/auth/register')
      .send(makeDoctorPayload({ timezone: 'UTC' }))
      .expect(201);
    const docData = (docReg.body as SuccessEnvelope<AuthDto>).data;

    await request(app)
      .patch(`/api/v1/admin/doctors/${docData.user.id}/verification`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'VERIFIED' })
      .expect(200);

    // Add daily 00:00-23:30 UTC rule for all weekdays so near-term reminder tests work any day.
    for (let day = 0; day < 7; day += 1) {
      await request(app)
        .post('/api/v1/doctors/me/availability-rules')
        .set('Authorization', `Bearer ${docData.accessToken}`)
        .send({
          dayOfWeek: day,
          startTime: '00:00',
          endTime: '23:30',
          slotDurationMinutes: 30,
          bufferMinutes: 0,
        })
        .expect(201);
    }

    const patReg = await request(app)
      .post('/api/v1/auth/register')
      .send(makePatientPayload({ timezone: 'UTC' }))
      .expect(201);
    const patData = (patReg.body as SuccessEnvelope<AuthDto>).data;

    return {
      doctorId: docData.user.id,
      doctorToken: docData.accessToken,
      patientId: patData.user.id,
      patientToken: patData.accessToken,
      patientEmail: patData.user.email,
    };
  }

  beforeAll(async () => {
    await connectMongo({ uri: env.MONGODB_URI, autoIndex: false, logger });
    redis = createRedisClient(env.REDIS_URL, logger);
    await connectRedis(redis, logger);
    await cleanRedisPrefix(redis, WORKER_REDIS_PREFIX);

    queues = createQueues(env.REDIS_URL, WORKER_REDIS_PREFIX);
    jobScheduler = createBullJobScheduler(queues, systemClock, logger, {
      holdExpiryBackoffDelayMs: 50,
      reminderBackoffDelayMs: 50,
    });
    const lockService = createRedisSlotLockService(redis, WORKER_REDIS_PREFIX);
    bookingService = createBookingService({
      env,
      clock: systemClock,
      logger,
      lockService,
      eventPublisher,
      jobScheduler,
    });

    emailTransport = createInMemoryEmailTransport({
      onSend: () => {
        if (failEmail) {
          throw new Error('Simulated SMTP outage');
        }
      },
    });
    const notificationService = createNotificationService({ transport: emailTransport, logger });

    holdExpiryWorker = createHoldExpiryWorker({
      queues,
      bookingService,
      clock: systemClock,
      logger,
    });
    reminderWorker = createReminderWorker({
      queues,
      notificationService,
      clock: systemClock,
      logger,
    });

    app = createApp({
      env,
      logger,
      redis,
      checkMongo: pingMongo,
      checkRedis: () => pingRedis(redis),
      clock: systemClock,
      lockService,
      eventPublisher,
      jobScheduler,
      bookingService,
    });
  });

  afterAll(async () => {
    await Promise.all([holdExpiryWorker.close(), reminderWorker.close()]);
    await queues.close();
    await cleanRedisPrefix(redis, WORKER_REDIS_PREFIX);
    await disconnectRedis(redis);
    await disconnectMongo();
  });

  beforeEach(async () => {
    releasedEvents = [];
    emailTransport.clear();
    failEmail = false;
    await cleanDatabase();
    await queues.holdExpiryQueue.drain(true);
    await queues.remindersQueue.drain(true);
    await queues.holdExpiryQueue.clean(0, 1000, 'failed');
    await queues.remindersQueue.clean(0, 1000, 'failed');
  });

  it('expires an unconfirmed hold after HOLD_TTL_SECONDS=2, releases lock, writes audit, emits slot:released', async () => {
    const { doctorId, patientToken } = await registerAndVerifyDoctorWithWeek();
    const slotStart = getNextMondayUtc(3).toISOString();

    const holdRes = await request(app)
      .post('/api/v1/bookings/hold')
      .set('Authorization', `Bearer ${patientToken}`)
      .set('Idempotency-Key', randomUUID())
      .send({ doctorId, startTime: slotStart })
      .expect(201);
    const bookingId = (holdRes.body as SuccessEnvelope<BookingDto>).data.id;

    const expired = await waitFor(async () => {
      const doc = await Booking.findById(bookingId).lean();
      return doc?.status === 'EXPIRED' ? doc : null;
    }, 8_000);

    // Post-commit side effects (doctorTimezone lookup, Redis lock release, slot:released emit)
    // run strictly after the MongoDB transaction commits, so wait for the event before asserting.
    await waitFor(
      () =>
        Promise.resolve(
          releasedEvents.some((e) => e.startTime === slotStart && e.reason === 'EXPIRED'),
        ),
      5_000,
      50,
    );

    expect(expired.status).toBe('EXPIRED');
    const lockKey = createRedisKeys(WORKER_REDIS_PREFIX).slotLock(doctorId, slotStart);
    expect(await redis.get(lockKey)).toBeNull();
    expect(
      await AuditLog.countDocuments({
        action: 'BOOKING_EXPIRED',
        entityId: expired._id,
      }),
    ).toBe(1);
    expect(releasedEvents.some((e) => e.startTime === slotStart && e.reason === 'EXPIRED')).toBe(
      true,
    );
  });

  it('does not expire a confirmed hold and removes the hold-expiry job on confirm', async () => {
    const { doctorId, patientToken } = await registerAndVerifyDoctorWithWeek();
    const slotStart = getNextMondayUtc(3).toISOString();

    const holdRes = await request(app)
      .post('/api/v1/bookings/hold')
      .set('Authorization', `Bearer ${patientToken}`)
      .set('Idempotency-Key', randomUUID())
      .send({ doctorId, startTime: slotStart })
      .expect(201);
    const bookingId = (holdRes.body as SuccessEnvelope<BookingDto>).data.id;

    await request(app)
      .post(`/api/v1/bookings/${bookingId}/confirm`)
      .set('Authorization', `Bearer ${patientToken}`)
      .set('Idempotency-Key', randomUUID())
      .send({})
      .expect(200);

    expect(await queues.holdExpiryQueue.getJob(holdExpireJobId(bookingId))).toBeUndefined();

    // Wait past the 2-second TTL to verify it remains CONFIRMED.
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const doc = await Booking.findById(bookingId).lean();
    expect(doc?.status).toBe('CONFIRMED');
  });

  it('re-delays an early-firing hold-expiry job instead of expiring early', async () => {
    const { doctorId, patientId } = await registerAndVerifyDoctorWithWeek();
    const slotStart = getNextMondayUtc(4);
    const holdExpiresAt = new Date(Date.now() + 2500);

    const booking = await Booking.create({
      doctorId: new mongoose.Types.ObjectId(doctorId),
      patientId: new mongoose.Types.ObjectId(patientId),
      startTime: slotStart,
      endTime: new Date(slotStart.getTime() + 30 * 60_000),
      status: 'HELD',
      holdExpiresAt,
      reminderJobIds: {},
      remindersSentAt: {},
    });
    const bookingId = booking._id.toString();

    // Enqueue immediately (0 delay) to simulate an early-firing job.
    await queues.holdExpiryQueue.add(
      'expire-hold',
      { bookingId },
      { jobId: holdExpireJobId(bookingId), delay: 0, attempts: 3 },
    );

    // After 500ms it must STILL be HELD because the worker re-delayed it.
    await new Promise((resolve) => setTimeout(resolve, 500));
    const mid = await Booking.findById(bookingId).lean();
    expect(mid?.status).toBe('HELD');

    // Once holdExpiresAt passes, the re-delayed job expires it.
    const expired = await waitFor(async () => {
      const doc = await Booking.findById(bookingId).lean();
      return doc?.status === 'EXPIRED' ? doc : null;
    }, 8_000);
    expect(expired.status).toBe('EXPIRED');
  });

  it('sweeper expires an overdue hold that has no job', async () => {
    const { doctorId, patientId } = await registerAndVerifyDoctorWithWeek();
    const slotStart = getNextMondayUtc(5);

    const booking = await Booking.create({
      doctorId: new mongoose.Types.ObjectId(doctorId),
      patientId: new mongoose.Types.ObjectId(patientId),
      startTime: slotStart,
      endTime: new Date(slotStart.getTime() + 30 * 60_000),
      status: 'HELD',
      holdExpiresAt: new Date(Date.now() - 10_000),
      reminderJobIds: {},
      remindersSentAt: {},
    });

    const result = await runSweep({ queues, bookingService, clock: systemClock, logger });
    expect(result.expiredCount).toBe(1);

    const updated = await Booking.findById(booking._id).lean();
    expect(updated?.status).toBe('EXPIRED');
  });

  it('stores both reminder jobIds on confirm (>24h), skips t24h (<24h), and removes jobs on cancel', async () => {
    const { doctorId, patientToken } = await registerAndVerifyDoctorWithWeek();
    const farSlot = getNextMondayUtc(4).toISOString();

    const farHold = await request(app)
      .post('/api/v1/bookings/hold')
      .set('Authorization', `Bearer ${patientToken}`)
      .set('Idempotency-Key', randomUUID())
      .send({ doctorId, startTime: farSlot })
      .expect(201);
    const farId = (farHold.body as SuccessEnvelope<BookingDto>).data.id;

    await request(app)
      .post(`/api/v1/bookings/${farId}/confirm`)
      .set('Authorization', `Bearer ${patientToken}`)
      .set('Idempotency-Key', randomUUID())
      .send({})
      .expect(200);

    const farDoc = await Booking.findById(farId).lean();
    expect(farDoc?.reminderJobIds?.t24h).toBe(reminderJobId('t24h', farId));
    expect(farDoc?.reminderJobIds?.t1h).toBe(reminderJobId('t1h', farId));
    expect(await queues.remindersQueue.getJob(reminderJobId('t24h', farId))).toBeDefined();
    expect(await queues.remindersQueue.getJob(reminderJobId('t1h', farId))).toBeDefined();

    // Cancel removes both reminder jobs.
    await request(app)
      .post(`/api/v1/bookings/${farId}/cancel`)
      .set('Authorization', `Bearer ${patientToken}`)
      .send({ reason: 'Cannot attend' })
      .expect(200);

    expect(await queues.remindersQueue.getJob(reminderJobId('t24h', farId))).toBeUndefined();
    expect(await queues.remindersQueue.getJob(reminderJobId('t1h', farId))).toBeUndefined();

    // Query real available slots between +2h and +20h so the test works at any time of day
    // (manual rounding can hit 23:30Z, which falls outside the daily 00:00-23:30 rule).
    const nearFrom = new Date(Date.now() + 2 * 60 * 60_000).toISOString();
    const nearTo = new Date(Date.now() + 20 * 60 * 60_000).toISOString();
    const nearSlotsRes = await request(app)
      .get(`/api/v1/doctors/${doctorId}/slots`)
      .query({ from: nearFrom, to: nearTo })
      .set('Authorization', `Bearer ${patientToken}`)
      .expect(200);
    const nearSlot = (nearSlotsRes.body as SuccessEnvelope<SlotsDto>).data.slots[0];
    expect(nearSlot).toBeDefined();
    if (!nearSlot) {
      throw new Error('Expected at least one available slot between +2h and +20h');
    }

    const nearHold = await request(app)
      .post('/api/v1/bookings/hold')
      .set('Authorization', `Bearer ${patientToken}`)
      .set('Idempotency-Key', randomUUID())
      .send({ doctorId, startTime: nearSlot.startTime })
      .expect(201);
    const nearId = (nearHold.body as SuccessEnvelope<BookingDto>).data.id;

    await request(app)
      .post(`/api/v1/bookings/${nearId}/confirm`)
      .set('Authorization', `Bearer ${patientToken}`)
      .set('Idempotency-Key', randomUUID())
      .send({})
      .expect(200);

    const nearDoc = await Booking.findById(nearId).lean();
    expect(nearDoc?.reminderJobIds?.t24h).toBeUndefined();
    expect(nearDoc?.reminderJobIds?.t1h).toBe(reminderJobId('t1h', nearId));
  });

  it('sends confirmed reminder once (deduplicated) and skips non-CONFIRMED bookings', async () => {
    const { doctorId, patientId, patientEmail } = await registerAndVerifyDoctorWithWeek();
    const startTime = getNextMondayUtc(3);

    const confirmed = await Booking.create({
      doctorId: new mongoose.Types.ObjectId(doctorId),
      patientId: new mongoose.Types.ObjectId(patientId),
      startTime,
      endTime: new Date(startTime.getTime() + 30 * 60_000),
      status: 'CONFIRMED',
      holdExpiresAt: new Date(Date.now() + 60_000),
      reminderJobIds: {},
      remindersSentAt: {},
    });
    const cancelled = await Booking.create({
      doctorId: new mongoose.Types.ObjectId(doctorId),
      patientId: new mongoose.Types.ObjectId(patientId),
      startTime: new Date(startTime.getTime() + 60 * 60_000),
      endTime: new Date(startTime.getTime() + 90 * 60_000),
      status: 'CANCELLED',
      holdExpiresAt: new Date(Date.now() + 60_000),
      reminderJobIds: {},
      remindersSentAt: {},
    });

    await queues.remindersQueue.add('send-reminder-t1h', {
      bookingId: cancelled._id.toString(),
      kind: 't1h',
    });
    await queues.remindersQueue.add('send-reminder-t1h', {
      bookingId: confirmed._id.toString(),
      kind: 't1h',
    });

    await waitFor(async () => {
      const doc = await Booking.findById(confirmed._id).lean();
      return doc?.remindersSentAt?.t1h ? doc : null;
    });
    // Wait briefly for the cancelled job to also finish.
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(emailTransport.sent).toHaveLength(1);
    expect(emailTransport.sent[0]?.to).toBe(patientEmail);

    // Duplicate delivery does NOT send a second email.
    await queues.remindersQueue.add('send-reminder-t1h', {
      bookingId: confirmed._id.toString(),
      kind: 't1h',
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(emailTransport.sent).toHaveLength(1);
  });

  it('retries SMTP failure and lands job in the failed set', async () => {
    const { doctorId, patientId } = await registerAndVerifyDoctorWithWeek();
    const startTime = getNextMondayUtc(3);

    const booking = await Booking.create({
      doctorId: new mongoose.Types.ObjectId(doctorId),
      patientId: new mongoose.Types.ObjectId(patientId),
      startTime,
      endTime: new Date(startTime.getTime() + 30 * 60_000),
      status: 'CONFIRMED',
      holdExpiresAt: new Date(Date.now() + 60_000),
      reminderJobIds: {},
      remindersSentAt: {},
    });

    failEmail = true;
    const jobId = reminderJobId('t1h', booking._id.toString());
    await queues.remindersQueue.add(
      'send-reminder-t1h',
      { bookingId: booking._id.toString(), kind: 't1h' },
      {
        jobId,
        attempts: 3,
        backoff: { type: 'exponential', delay: 50 },
        removeOnFail: false,
      },
    );

    const failedJob = await waitFor(async () => {
      const failed = await queues.remindersQueue.getFailed();
      return failed.find((j) => j.id === jobId) ?? null;
    }, 8_000);

    expect(failedJob.attemptsMade).toBe(3);
    expect(emailTransport.sent).toHaveLength(0);
    const reloaded = await Booking.findById(booking._id).lean();
    expect(reloaded?.remindersSentAt?.t1h).toBeUndefined();
  });

  it('still succeeds when enqueue fails after commit', async () => {
    const { doctorId, patientToken } = await registerAndVerifyDoctorWithWeek();
    const slotStart = getNextMondayUtc(3).toISOString();

    const failingScheduler: JobScheduler = {
      scheduleHoldExpiry: () => Promise.reject(new Error('Simulated queue outage')),
      removeHoldExpiry: () => Promise.resolve(),
      scheduleReminders: () => Promise.resolve({}),
      removeReminders: () => Promise.resolve(),
    };
    const lockService = createRedisSlotLockService(redis, WORKER_REDIS_PREFIX);
    const degradedApp = createApp({
      env,
      logger,
      redis,
      checkMongo: pingMongo,
      checkRedis: () => pingRedis(redis),
      clock: systemClock,
      lockService,
      eventPublisher,
      jobScheduler: failingScheduler,
    });

    const res = await request(degradedApp)
      .post('/api/v1/bookings/hold')
      .set('Authorization', `Bearer ${patientToken}`)
      .set('Idempotency-Key', randomUUID())
      .send({ doctorId, startTime: slotStart });

    expect(res.status).toBe(201);
    const bookingId = (res.body as SuccessEnvelope<BookingDto>).data.id;
    expect(await Booking.countDocuments({ _id: bookingId, status: 'HELD' })).toBe(1);
  });
});
