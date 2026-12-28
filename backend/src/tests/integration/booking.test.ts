import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditLog } from '../../models/auditLog.model.js';
import { Booking } from '../../models/booking.model.js';
import { User } from '../../models/user.model.js';
import { createBookingService } from '../../services/booking.service.js';
import {
  bypassSlotLockService,
  createRedisSlotLockService,
} from '../../services/lock.service.js';
import { createLogger } from '../../config/logger.js';
import { noopEventPublisher } from '../../sockets/eventPublisher.js';
import { noopJobScheduler } from '../../workers/jobScheduler.js';
import type {
  AuditLogDto,
  AuthDto,
  BookingDto,
  MetricsDto,
  RuleDto,
} from '../../types/domain.js';
import type { ErrorEnvelope, SuccessEnvelope } from '../../utils/apiResponse.js';
import { hashPassword } from '../../utils/hash.js';
import { createRedisKeys } from '../../utils/redisKeys.js';
import { makeDoctorPayload, makePatientPayload } from '../setup/factories.js';
import {
  TEST_REDIS_PREFIX,
  cleanDatabase,
  cleanRedisPrefix,
  createEphemeralTestApp,
  createTestContext,
  type TestContext,
} from '../setup/testContext.js';

const BASE_NOW = new Date('2026-05-30T00:00:00.000Z');
// 2026-06-01 is a Monday.
const SLOT_START = '2026-06-01T09:00:00.000Z';
const SLOT_END = '2026-06-01T09:30:00.000Z';

async function registerUser(
  app: TestContext['app'],
  payload: ReturnType<typeof makePatientPayload>,
): Promise<{ id: string; token: string }> {
  const res = await request(app).post('/api/v1/auth/register').send(payload).expect(201);
  const body = res.body as SuccessEnvelope<AuthDto>;
  return { id: body.data.user.id, token: body.data.accessToken };
}

async function createAdminAndLogin(app: TestContext['app']): Promise<{ id: string; token: string }> {
  const password = 'AdminStrongPassword123!';
  const passwordHash = await hashPassword(password);
  const admin = await User.create({
    email: `admin-${randomUUID().slice(0, 6)}@example.com`,
    passwordHash,
    fullName: 'Test Admin',
    role: 'ADMIN',
    timezone: 'UTC',
    isActive: true,
  });
  const res = await request(app)
    .post('/api/v1/auth/login')
    .send({ email: admin.email, password })
    .expect(200);
  return { id: admin._id.toString(), token: (res.body as SuccessEnvelope<AuthDto>).data.accessToken };
}

async function setupVerifiedDoctor(
  app: TestContext['app'],
  rule: { dayOfWeek: number; startTime: string; endTime: string; slotDurationMinutes: number } = {
    dayOfWeek: 1,
    startTime: '09:00',
    endTime: '12:00',
    slotDurationMinutes: 30,
  },
): Promise<{ doctorId: string; doctorToken: string; adminToken: string; ruleId: string }> {
  const admin = await createAdminAndLogin(app);
  const doctor = await registerUser(app, makeDoctorPayload({ timezone: 'UTC' }));
  await request(app)
    .patch(`/api/v1/admin/doctors/${doctor.id}/verification`)
    .set('Authorization', `Bearer ${admin.token}`)
    .send({ status: 'VERIFIED' })
    .expect(200);

  const ruleRes = await request(app)
    .post('/api/v1/doctors/me/availability-rules')
    .set('Authorization', `Bearer ${doctor.token}`)
    .send({ ...rule, bufferMinutes: 0 })
    .expect(201);

  return {
    doctorId: doctor.id,
    doctorToken: doctor.token,
    adminToken: admin.token,
    ruleId: (ruleRes.body as SuccessEnvelope<RuleDto>).data.id,
  };
}

describe('Phase 3 high-concurrency booking core', () => {
  let currentNow = new Date(BASE_NOW.getTime());
  const clock = { now: () => currentNow, nowMs: () => currentNow.getTime() };
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestContext({ clock });
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    currentNow = new Date(BASE_NOW.getTime());
    await cleanDatabase();
    await cleanRedisPrefix(ctx.redis);
  });

  it('allows only 1 winner out of 20 parallel holds on one slot', async () => {
    const { doctorId } = await setupVerifiedDoctor(ctx.app);
    const patients = await Promise.all(
      Array.from({ length: 20 }, () => registerUser(ctx.app, makePatientPayload())),
    );

    const responses = await Promise.all(
      patients.map((p) =>
        request(ctx.app)
          .post('/api/v1/bookings/hold')
          .set('Authorization', `Bearer ${p.token}`)
          .set('Idempotency-Key', randomUUID())
          .send({ doctorId, startTime: SLOT_START }),
      ),
    );

    const created = responses.filter((r) => r.status === 201);
    const conflicts = responses.filter((r) => r.status === 409);
    expect(created).toHaveLength(1);
    expect(conflicts).toHaveLength(19);
    expect(await Booking.countDocuments({ doctorId, status: 'HELD' })).toBe(1);
    expect(await AuditLog.countDocuments({ action: 'BOOKING_HELD' })).toBe(1);
  });

  it('still allows only 1 winner out of 20 parallel holds when the Redis lock is bypassed', async () => {
    const bypassApp = await createEphemeralTestApp({
      clock,
      lockService: bypassSlotLockService,
    });
    try {
      const { doctorId } = await setupVerifiedDoctor(bypassApp.app);
      const patients = await Promise.all(
        Array.from({ length: 20 }, () => registerUser(bypassApp.app, makePatientPayload())),
      );

      const responses = await Promise.all(
        patients.map((p) =>
          request(bypassApp.app)
            .post('/api/v1/bookings/hold')
            .set('Authorization', `Bearer ${p.token}`)
            .set('Idempotency-Key', randomUUID())
            .send({ doctorId, startTime: SLOT_START }),
        ),
      );

      const created = responses.filter((r) => r.status === 201);
      const conflicts = responses.filter((r) => r.status === 409);
      expect(created).toHaveLength(1);
      expect(conflicts).toHaveLength(19);
      expect(await Booking.countDocuments({ doctorId, status: 'HELD' })).toBe(1);
    } finally {
      await bypassApp.close();
    }
  });

  it('proves partial unique index raises E11000 on duplicate active booking insert', async () => {
    const doctorId = new mongoose.Types.ObjectId();
    await Booking.create({
      doctorId,
      patientId: new mongoose.Types.ObjectId(),
      startTime: new Date(SLOT_START),
      endTime: new Date(SLOT_END),
      status: 'HELD',
      holdExpiresAt: new Date(BASE_NOW.getTime() + 300_000),
    });

    await expect(
      Booking.create({
        doctorId,
        patientId: new mongoose.Types.ObjectId(),
        startTime: new Date(SLOT_START),
        endTime: new Date(SLOT_END),
        status: 'CONFIRMED',
        holdExpiresAt: new Date(BASE_NOW.getTime() + 300_000),
      }),
    ).rejects.toMatchObject({ code: 11000 });
  });

  it('rejects overlapping different start times (both existing and concurrent rule change)', async () => {
    const { doctorId, doctorToken, ruleId } = await setupVerifiedDoctor(ctx.app, {
      dayOfWeek: 1,
      startTime: '09:00',
      endTime: '10:00',
      slotDurationMinutes: 60,
    });
    const p1 = await registerUser(ctx.app, makePatientPayload());
    const p2 = await registerUser(ctx.app, makePatientPayload());

    // Pre-existing active booking at 09:30-10:30 overlaps 09:00-10:00 with a different startTime.
    await Booking.create({
      doctorId: new mongoose.Types.ObjectId(doctorId),
      patientId: new mongoose.Types.ObjectId(p1.id),
      startTime: new Date('2026-06-01T09:30:00.000Z'),
      endTime: new Date('2026-06-01T10:30:00.000Z'),
      status: 'CONFIRMED',
      holdExpiresAt: new Date(BASE_NOW.getTime() + 300_000),
    });

    const overlapRes = await request(ctx.app)
      .post('/api/v1/bookings/hold')
      .set('Authorization', `Bearer ${p2.token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ doctorId, startTime: '2026-06-01T09:00:00.000Z' });
    expect(overlapRes.status).toBe(409);
    expect((overlapRes.body as ErrorEnvelope).error.code).toBe('SLOT_UNAVAILABLE');

    // Clean and race hold on 09:00-10:00 against rule swap to 09:30-10:30 + hold on 09:30-10:30.
    await Booking.deleteMany({});
    const swapAndHold = async () => {
      await request(ctx.app)
        .patch(`/api/v1/doctors/me/availability-rules/${ruleId}`)
        .set('Authorization', `Bearer ${doctorToken}`)
        .send({ startTime: '09:30', endTime: '10:30' });
      return request(ctx.app)
        .post('/api/v1/bookings/hold')
        .set('Authorization', `Bearer ${p2.token}`)
        .set('Idempotency-Key', randomUUID())
        .send({ doctorId, startTime: '2026-06-01T09:30:00.000Z' });
    };

    const [r1, r2] = await Promise.all([
      request(ctx.app)
        .post('/api/v1/bookings/hold')
        .set('Authorization', `Bearer ${p1.token}`)
        .set('Idempotency-Key', randomUUID())
        .send({ doctorId, startTime: '2026-06-01T09:00:00.000Z' }),
      swapAndHold(),
    ]);

    expect([r1.status, r2.status].filter((s) => s === 201).length).toBeLessThanOrEqual(1);
    expect(await Booking.countDocuments({ doctorId, status: { $in: ['HELD', 'CONFIRMED'] } })).toBeLessThanOrEqual(1);
  });

  it('supports re-booking after CANCELLED and after EXPIRED (lazy expiry), retaining old documents', async () => {
    const { doctorId } = await setupVerifiedDoctor(ctx.app);
    const p1 = await registerUser(ctx.app, makePatientPayload());
    const p2 = await registerUser(ctx.app, makePatientPayload());

    // 1. Hold -> Cancel -> Re-hold
    const hold1 = await request(ctx.app)
      .post('/api/v1/bookings/hold')
      .set('Authorization', `Bearer ${p1.token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ doctorId, startTime: SLOT_START })
      .expect(201);
    const booking1Id = (hold1.body as SuccessEnvelope<BookingDto>).data.id;

    await request(ctx.app)
      .post(`/api/v1/bookings/${booking1Id}/cancel`)
      .set('Authorization', `Bearer ${p1.token}`)
      .send({ reason: 'Changed mind' })
      .expect(200);

    // 2. Re-hold by p2 succeeds while CANCELLED doc remains
    const hold2 = await request(ctx.app)
      .post('/api/v1/bookings/hold')
      .set('Authorization', `Bearer ${p2.token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ doctorId, startTime: SLOT_START })
      .expect(201);
    const booking2Id = (hold2.body as SuccessEnvelope<BookingDto>).data.id;

    // Advance past holdExpiresAt and drop the Redis lock to simulate a lost expiry job.
    currentNow = new Date(BASE_NOW.getTime() + 301_000);
    await cleanRedisPrefix(ctx.redis);

    // 3. p1 holds again -> lazy expiry marks booking2 EXPIRED and creates booking3!
    await request(ctx.app)
      .post('/api/v1/bookings/hold')
      .set('Authorization', `Bearer ${p1.token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ doctorId, startTime: SLOT_START })
      .expect(201);

    const b1 = await Booking.findById(booking1Id).lean();
    const b2 = await Booking.findById(booking2Id).lean();
    expect(b1?.status).toBe('CANCELLED');
    expect(b2?.status).toBe('EXPIRED');
    expect(await Booking.countDocuments({ doctorId })).toBe(3);
    expect(await Booking.countDocuments({ doctorId, status: 'HELD' })).toBe(1);
    expect(await AuditLog.countDocuments({ action: 'BOOKING_EXPIRED' })).toBe(1);
  });

  it('enforces idempotency (missing header, replay, mismatch 422, in-flight 409, 5xx not cached)', async () => {
    const { doctorId } = await setupVerifiedDoctor(ctx.app);
    const patient = await registerUser(ctx.app, makePatientPayload());

    // Missing header -> 400 IDEMPOTENCY_KEY_REQUIRED
    const missing = await request(ctx.app)
      .post('/api/v1/bookings/hold')
      .set('Authorization', `Bearer ${patient.token}`)
      .send({ doctorId, startTime: SLOT_START });
    expect(missing.status).toBe(400);
    expect((missing.body as ErrorEnvelope).error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');

    // Replay returns identical booking with Idempotent-Replayed header
    const key = randomUUID();
    const first = await request(ctx.app)
      .post('/api/v1/bookings/hold')
      .set('Authorization', `Bearer ${patient.token}`)
      .set('Idempotency-Key', key)
      .send({ doctorId, startTime: SLOT_START })
      .expect(201);
    const second = await request(ctx.app)
      .post('/api/v1/bookings/hold')
      .set('Authorization', `Bearer ${patient.token}`)
      .set('Idempotency-Key', key)
      .send({ doctorId, startTime: SLOT_START })
      .expect(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect((second.body as SuccessEnvelope<BookingDto>).data.id).toBe(
      (first.body as SuccessEnvelope<BookingDto>).data.id,
    );

    // Mismatched payload with same key -> 422 IDEMPOTENCY_KEY_REUSED
    const mismatch = await request(ctx.app)
      .post('/api/v1/bookings/hold')
      .set('Authorization', `Bearer ${patient.token}`)
      .set('Idempotency-Key', key)
      .send({ doctorId, startTime: '2026-06-01T09:30:00.000Z' });
    expect(mismatch.status).toBe(422);
    expect((mismatch.body as ErrorEnvelope).error.code).toBe('IDEMPOTENCY_KEY_REUSED');

    // In-flight key -> 409 IDEMPOTENCY_IN_PROGRESS
    const inFlightKey = randomUUID();
    const keys = createRedisKeys(TEST_REDIS_PREFIX);
    const redisKey = keys.idempotency(
      patient.id,
      'POST',
      '/api/v1/bookings/hold',
      inFlightKey,
    );
    const { fingerprintRequest } = await import('../../utils/idempotency.js');
    await ctx.redis.set(
      redisKey,
      JSON.stringify({
        state: 'IN_FLIGHT',
        hash: fingerprintRequest({}, { doctorId, startTime: '2026-06-01T10:00:00.000Z' }),
        owner: 'other-worker',
      }),
      'EX',
      30,
    );
    const inFlightRes = await request(ctx.app)
      .post('/api/v1/bookings/hold')
      .set('Authorization', `Bearer ${patient.token}`)
      .set('Idempotency-Key', inFlightKey)
      .send({ doctorId, startTime: '2026-06-01T10:00:00.000Z' });
    expect(inFlightRes.status).toBe(409);
    expect((inFlightRes.body as ErrorEnvelope).error.code).toBe('IDEMPOTENCY_IN_PROGRESS');

    // 5xx failure must NOT be cached: retry with same key succeeds once fault clears.
    let shouldFail = true;
    const flakyApp = await createEphemeralTestApp({
      clock,
      auditWriter: () => {
        if (shouldFail) {
          return Promise.reject(new Error('Forced AuditLog failure'));
        }
        return Promise.resolve();
      },
    });
    try {
      const retryKey = randomUUID();
      const failed = await request(flakyApp.app)
        .post('/api/v1/bookings/hold')
        .set('Authorization', `Bearer ${patient.token}`)
        .set('Idempotency-Key', retryKey)
        .send({ doctorId, startTime: '2026-06-01T10:30:00.000Z' });
      expect(failed.status).toBe(500);

      // Verify booking rolled back AND Redis lock released!
      expect(
        await Booking.countDocuments({
          doctorId,
          startTime: new Date('2026-06-01T10:30:00.000Z'),
        }),
      ).toBe(0);
      expect(
        await ctx.redis.get(keys.slotLock(doctorId, '2026-06-01T10:30:00.000Z')),
      ).toBeNull();

      shouldFail = false;
      const recovered = await request(flakyApp.app)
        .post('/api/v1/bookings/hold')
        .set('Authorization', `Bearer ${patient.token}`)
        .set('Idempotency-Key', retryKey)
        .send({ doctorId, startTime: '2026-06-01T10:30:00.000Z' });
      expect(recovered.status).toBe(201);
    } finally {
      await flakyApp.close();
    }
  });

  it('recovers from booking holdIdempotencyKey when Redis idempotency cache is cleared', async () => {
    const { doctorId } = await setupVerifiedDoctor(ctx.app);
    const patient = await registerUser(ctx.app, makePatientPayload());
    const key = randomUUID();

    const first = await request(ctx.app)
      .post('/api/v1/bookings/hold')
      .set('Authorization', `Bearer ${patient.token}`)
      .set('Idempotency-Key', key)
      .send({ doctorId, startTime: SLOT_START })
      .expect(201);

    // Simulate Redis idempotency entry missing while Mongo booking & lock still exist.
    await cleanRedisPrefix(ctx.redis);

    const retry = await request(ctx.app)
      .post('/api/v1/bookings/hold')
      .set('Authorization', `Bearer ${patient.token}`)
      .set('Idempotency-Key', key)
      .send({ doctorId, startTime: SLOT_START })
      .expect(201);

    expect((retry.body as SuccessEnvelope<BookingDto>).data.id).toBe(
      (first.body as SuccessEnvelope<BookingDto>).data.id,
    );
    expect(await Booking.countDocuments({ doctorId })).toBe(1);
  });

  it('handles confirm expiry boundary, confirm racing expireHold, and double-click confirm', async () => {
    const { doctorId } = await setupVerifiedDoctor(ctx.app);
    const patient = await registerUser(ctx.app, makePatientPayload());

    // 1. Confirm after expiry -> 400 HOLD_EXPIRED
    const h1 = await request(ctx.app)
      .post('/api/v1/bookings/hold')
      .set('Authorization', `Bearer ${patient.token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ doctorId, startTime: SLOT_START })
      .expect(201);
    const b1Id = (h1.body as SuccessEnvelope<BookingDto>).data.id;

    currentNow = new Date(BASE_NOW.getTime() + 300_000);
    const expiredConfirm = await request(ctx.app)
      .post(`/api/v1/bookings/${b1Id}/confirm`)
      .set('Authorization', `Bearer ${patient.token}`)
      .set('Idempotency-Key', randomUUID())
      .send({});
    expect(expiredConfirm.status).toBe(400);
    expect((expiredConfirm.body as ErrorEnvelope).error.code).toBe('HOLD_EXPIRED');

    // 2. Confirm racing expireHold at exact boundary -> strictly one winner
    currentNow = new Date(BASE_NOW.getTime());
    const h2 = await request(ctx.app)
      .post('/api/v1/bookings/hold')
      .set('Authorization', `Bearer ${patient.token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ doctorId, startTime: '2026-06-01T09:30:00.000Z' })
      .expect(201);
    const b2Id = (h2.body as SuccessEnvelope<BookingDto>).data.id;

    const bookingService = createBookingService({
      env: ctx.env,
      clock,
      logger: createLogger({ level: 'silent', nodeEnv: 'test' }),
      lockService: createRedisSlotLockService(ctx.redis, TEST_REDIS_PREFIX),
      eventPublisher: noopEventPublisher,
      jobScheduler: noopJobScheduler,
    });

    const expireAt = new Date(BASE_NOW.getTime() + 300_000);
    const [confirmRace, expireRace] = await Promise.all([
      request(ctx.app)
        .post(`/api/v1/bookings/${b2Id}/confirm`)
        .set('Authorization', `Bearer ${patient.token}`)
        .set('Idempotency-Key', randomUUID())
        .send({}),
      bookingService.expireHold(b2Id, expireAt),
    ]);
    const confirmWon = confirmRace.status === 200;
    const expireWon = expireRace.expired;
    expect(Number(confirmWon) + Number(expireWon)).toBe(1);

    // 3. Double-click confirm with two different keys -> one 200, one 400
    const h3 = await request(ctx.app)
      .post('/api/v1/bookings/hold')
      .set('Authorization', `Bearer ${patient.token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ doctorId, startTime: '2026-06-01T10:00:00.000Z' })
      .expect(201);
    const b3Id = (h3.body as SuccessEnvelope<BookingDto>).data.id;

    const [dc1, dc2] = await Promise.all([
      request(ctx.app)
        .post(`/api/v1/bookings/${b3Id}/confirm`)
        .set('Authorization', `Bearer ${patient.token}`)
        .set('Idempotency-Key', randomUUID())
        .send({}),
      request(ctx.app)
        .post(`/api/v1/bookings/${b3Id}/confirm`)
        .set('Authorization', `Bearer ${patient.token}`)
        .set('Idempotency-Key', randomUUID())
        .send({}),
    ]);
    expect([dc1.status, dc2.status].sort((a, b) => a - b)).toEqual([200, 400]);
  });

  it('rejects off-grid slots, suspended doctor, authorization violations, and serves admin logs/metrics', async () => {
    const { doctorId, doctorToken, adminToken } = await setupVerifiedDoctor(ctx.app);
    const p1 = await registerUser(ctx.app, makePatientPayload());
    const p2 = await registerUser(ctx.app, makePatientPayload());
    const otherDoc = await registerUser(ctx.app, makeDoctorPayload());

    // Arbitrary off-grid startTime -> 400 SLOT_NOT_BOOKABLE
    const offGrid = await request(ctx.app)
      .post('/api/v1/bookings/hold')
      .set('Authorization', `Bearer ${p1.token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ doctorId, startTime: '2026-06-01T09:13:00.000Z' });
    expect(offGrid.status).toBe(400);
    expect((offGrid.body as ErrorEnvelope).error.code).toBe('SLOT_NOT_BOOKABLE');

    // Valid hold & confirm
    const hold = await request(ctx.app)
      .post('/api/v1/bookings/hold')
      .set('Authorization', `Bearer ${p1.token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ doctorId, startTime: SLOT_START })
      .expect(201);
    const bookingId = (hold.body as SuccessEnvelope<BookingDto>).data.id;

    // 403 for other patient and unassigned doctor
    const otherView = await request(ctx.app)
      .get(`/api/v1/bookings/${bookingId}`)
      .set('Authorization', `Bearer ${p2.token}`);
    expect(otherView.status).toBe(403);

    const otherDocCancel = await request(ctx.app)
      .post(`/api/v1/bookings/${bookingId}/cancel`)
      .set('Authorization', `Bearer ${otherDoc.token}`)
      .send({});
    expect(otherDocCancel.status).toBe(403);

    // 404 for unknown booking
    const missingId = new mongoose.Types.ObjectId().toString();
    const notFound = await request(ctx.app)
      .get(`/api/v1/bookings/${missingId}`)
      .set('Authorization', `Bearer ${p1.token}`);
    expect(notFound.status).toBe(404);

    await request(ctx.app)
      .post(`/api/v1/bookings/${bookingId}/confirm`)
      .set('Authorization', `Bearer ${p1.token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ visitReason: 'Annual checkup' })
      .expect(200);

    // Complete before endTime -> 400 APPOINTMENT_NOT_ENDED
    const earlyComplete = await request(ctx.app)
      .post(`/api/v1/bookings/${bookingId}/complete`)
      .set('Authorization', `Bearer ${doctorToken}`);
    expect(earlyComplete.status).toBe(400);
    expect((earlyComplete.body as ErrorEnvelope).error.code).toBe('APPOINTMENT_NOT_ENDED');

    // Advance past endTime and complete
    currentNow = new Date('2026-06-01T09:31:00.000Z');
    const completed = await request(ctx.app)
      .post(`/api/v1/bookings/${bookingId}/complete`)
      .set('Authorization', `Bearer ${doctorToken}`)
      .expect(200);
    expect((completed.body as SuccessEnvelope<BookingDto>).data.status).toBe('COMPLETED');

    // Admin audit logs and metrics
    const logsRes = await request(ctx.app)
      .get('/api/v1/admin/audit-logs')
      .query({ entityType: 'Booking', entityId: bookingId })
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect((logsRes.body as SuccessEnvelope<AuditLogDto[]>).data.length).toBe(3);

    const metricsRes = await request(ctx.app)
      .get('/api/v1/admin/metrics')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    const metrics = (metricsRes.body as SuccessEnvelope<MetricsDto>).data;
    expect(metrics.bookingsByStatus.COMPLETED).toBe(1);
    expect(metrics.holdConversionRate).toBe(1);
    expect(metrics.verifiedDoctors).toBe(1);

    // Suspending doctor blocks new holds with 404 DOCTOR_NOT_FOUND
    currentNow = new Date(BASE_NOW.getTime());
    await request(ctx.app)
      .patch(`/api/v1/admin/doctors/${doctorId}/verification`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'SUSPENDED', reason: 'Review' })
      .expect(200);

    const suspendedHold = await request(ctx.app)
      .post('/api/v1/bookings/hold')
      .set('Authorization', `Bearer ${p1.token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ doctorId, startTime: '2026-06-01T10:00:00.000Z' });
    expect(suspendedHold.status).toBe(404);
    expect((suspendedHold.body as ErrorEnvelope).error.code).toBe('DOCTOR_NOT_FOUND');
  });

  it('fails closed with 503 and writes nothing when Redis is unavailable', async () => {
    const { doctorId } = await setupVerifiedDoctor(ctx.app);
    const patient = await registerUser(ctx.app, makePatientPayload());

    const noRedisApp = await createEphemeralTestApp({
      clock,
      skipRedisConnect: true,
    });
    // Force disconnected state so ioredis rejects immediately.
    noRedisApp.redis.disconnect();
    try {
      const res = await request(noRedisApp.app)
        .post('/api/v1/bookings/hold')
        .set('Authorization', `Bearer ${patient.token}`)
        .set('Idempotency-Key', randomUUID())
        .send({ doctorId, startTime: SLOT_START });

      expect(res.status).toBe(503);
      expect((res.body as ErrorEnvelope).error.code).toBe('SERVICE_UNAVAILABLE');
      expect(await Booking.countDocuments({})).toBe(0);
    } finally {
      await noRedisApp.close();
    }
  });

  it('compare-and-delete lock release never deletes another owner lock', async () => {
    const lockService = createRedisSlotLockService(ctx.redis, TEST_REDIS_PREFIX);
    const doctorId = new mongoose.Types.ObjectId().toString();

    expect(await lockService.acquire(doctorId, SLOT_START, 'owner-A', 60)).toBe(true);
    expect(await lockService.releaseIfOwner(doctorId, SLOT_START, 'owner-B')).toBe(false);
    expect(await lockService.getOwner(doctorId, SLOT_START)).toBe('owner-A');
    expect(await lockService.releaseIfOwner(doctorId, SLOT_START, 'owner-A')).toBe(true);
    expect(await lockService.getOwner(doctorId, SLOT_START)).toBeNull();
  });
});
