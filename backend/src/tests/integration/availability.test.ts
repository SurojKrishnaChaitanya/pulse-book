import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditLog } from '../../models/auditLog.model.js';
import { Booking } from '../../models/booking.model.js';
import { DoctorProfile } from '../../models/doctorProfile.model.js';
import { User } from '../../models/user.model.js';
import type {
  AuthDto,
  DoctorDto,
  OverrideResultDto,
  RuleDto,
  SlotsDto,
} from '../../types/domain.js';
import type { ErrorEnvelope, SuccessEnvelope } from '../../utils/apiResponse.js';
import { hashPassword } from '../../utils/hash.js';
import { makeDoctorPayload, makePatientPayload } from '../setup/factories.js';
import {
  cleanDatabase,
  cleanRedisPrefix,
  createTestContext,
  type TestContext,
} from '../setup/testContext.js';

const FIXED_NOW = new Date('2026-05-30T00:00:00.000Z');

async function registerUser(
  ctx: TestContext,
  payload: ReturnType<typeof makePatientPayload>,
): Promise<{ id: string; token: string }> {
  const res = await request(ctx.app).post('/api/v1/auth/register').send(payload).expect(201);
  const body = res.body as SuccessEnvelope<AuthDto>;
  return { id: body.data.user.id, token: body.data.accessToken };
}

async function createAdminAndLogin(ctx: TestContext): Promise<{ id: string; token: string }> {
  const password = 'AdminStrongPassword123!';
  const passwordHash = await hashPassword(password);
  const admin = await User.create({
    email: 'admin-test@example.com',
    passwordHash,
    fullName: 'Test Admin',
    role: 'ADMIN',
    timezone: 'UTC',
    isActive: true,
  });
  const res = await request(ctx.app)
    .post('/api/v1/auth/login')
    .send({ email: 'admin-test@example.com', password })
    .expect(200);
  return { id: admin._id.toString(), token: (res.body as SuccessEnvelope<AuthDto>).data.accessToken };
}

describe('doctor profiles, availability, overrides, and slots integration', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestContext({
      clock: { now: () => FIXED_NOW, nowMs: () => FIXED_NOW.getTime() },
    });
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    await cleanDatabase();
    await cleanRedisPrefix(ctx.redis);
  });

  it('hides unverified doctors until admin verifies them (audited)', async () => {
    const admin = await createAdminAndLogin(ctx);
    const patient = await registerUser(ctx, makePatientPayload());
    const doctor = await registerUser(ctx, makeDoctorPayload({ specialty: 'Cardiology' }));

    // Unverified doctor is hidden from patient list, detail, and slots.
    const listBefore = await request(ctx.app)
      .get('/api/v1/doctors')
      .set('Authorization', `Bearer ${patient.token}`)
      .expect(200);
    expect((listBefore.body as SuccessEnvelope<DoctorDto[]>).data).toEqual([]);

    const detailBefore = await request(ctx.app)
      .get(`/api/v1/doctors/${doctor.id}`)
      .set('Authorization', `Bearer ${patient.token}`);
    expect(detailBefore.status).toBe(404);
    expect((detailBefore.body as ErrorEnvelope).error.code).toBe('DOCTOR_NOT_FOUND');

    const slotsBefore = await request(ctx.app)
      .get(`/api/v1/doctors/${doctor.id}/slots`)
      .query({ from: '2026-06-01T00:00:00.000Z', to: '2026-06-02T00:00:00.000Z' })
      .set('Authorization', `Bearer ${patient.token}`);
    expect(slotsBefore.status).toBe(404);
    expect((slotsBefore.body as ErrorEnvelope).error.code).toBe('DOCTOR_NOT_FOUND');

    // Admin sees PENDING doctor and verifies them.
    const adminList = await request(ctx.app)
      .get('/api/v1/admin/doctors')
      .query({ status: 'PENDING' })
      .set('Authorization', `Bearer ${admin.token}`)
      .expect(200);
    expect((adminList.body as SuccessEnvelope<DoctorDto[]>).data).toHaveLength(1);

    const verifyRes = await request(ctx.app)
      .patch(`/api/v1/admin/doctors/${doctor.id}/verification`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ status: 'VERIFIED', reason: 'License checked' })
      .expect(200);
    expect((verifyRes.body as SuccessEnvelope<DoctorDto>).data.verificationStatus).toBe('VERIFIED');

    const audit = await AuditLog.findOne({ action: 'DOCTOR_VERIFICATION_CHANGED' }).lean();
    expect(audit).not.toBeNull();
    expect(audit?.fromStatus).toBe('PENDING');
    expect(audit?.toStatus).toBe('VERIFIED');
    expect(audit?.metadata).toEqual({ reason: 'License checked' });

    // Now visible to patients and filterable by specialty.
    const listAfter = await request(ctx.app)
      .get('/api/v1/doctors')
      .query({ specialty: 'cardiology' })
      .set('Authorization', `Bearer ${patient.token}`)
      .expect(200);
    expect((listAfter.body as SuccessEnvelope<DoctorDto[]>).data).toHaveLength(1);

    const detailAfter = await request(ctx.app)
      .get(`/api/v1/doctors/${doctor.id}`)
      .set('Authorization', `Bearer ${patient.token}`)
      .expect(200);
    expect((detailAfter.body as SuccessEnvelope<DoctorDto>).data.doctorId).toBe(doctor.id);
  });

  it('allows doctor profile read/update and rejects invalid IANA timezone and patient role', async () => {
    const patient = await registerUser(ctx, makePatientPayload());
    const doctor = await registerUser(ctx, makeDoctorPayload({ timezone: 'Asia/Kolkata' }));

    const patientTry = await request(ctx.app)
      .get('/api/v1/doctors/me/profile')
      .set('Authorization', `Bearer ${patient.token}`);
    expect(patientTry.status).toBe(403);

    const badTz = await request(ctx.app)
      .put('/api/v1/doctors/me/profile')
      .set('Authorization', `Bearer ${doctor.token}`)
      .send({ timezone: 'Invalid/Zone', specialty: 'Neurology', bio: 'Bio' });
    expect(badTz.status).toBe(400);
    expect((badTz.body as ErrorEnvelope).error.code).toBe('VALIDATION_ERROR');

    // Create a booking before timezone change; verify its UTC instant is untouched.
    const bookingStart = new Date('2026-06-01T03:30:00.000Z');
    const booking = await Booking.create({
      doctorId: new mongoose.Types.ObjectId(doctor.id),
      patientId: new mongoose.Types.ObjectId(patient.id),
      startTime: bookingStart,
      endTime: new Date('2026-06-01T04:00:00.000Z'),
      status: 'CONFIRMED',
      holdExpiresAt: new Date('2026-05-30T00:05:00.000Z'),
    });

    const updated = await request(ctx.app)
      .put('/api/v1/doctors/me/profile')
      .set('Authorization', `Bearer ${doctor.token}`)
      .send({ timezone: 'America/New_York', specialty: 'Neurology', bio: 'Updated bio' })
      .expect(200);
    expect((updated.body as SuccessEnvelope<DoctorDto>).data.timezone).toBe('America/New_York');

    const bookingAfter = await Booking.findById(booking._id).lean();
    expect(bookingAfter?.startTime.toISOString()).toBe(bookingStart.toISOString());
  });

  it('enforces CRUD authorization (403 for patient and for another doctor rule/override)', async () => {
    const patient = await registerUser(ctx, makePatientPayload());
    const docA = await registerUser(ctx, makeDoctorPayload());
    const docB = await registerUser(ctx, makeDoctorPayload());

    const patientPost = await request(ctx.app)
      .post('/api/v1/doctors/me/availability-rules')
      .set('Authorization', `Bearer ${patient.token}`)
      .send({
        dayOfWeek: 1,
        startTime: '09:00',
        endTime: '12:00',
        slotDurationMinutes: 30,
        bufferMinutes: 0,
      });
    expect(patientPost.status).toBe(403);

    const createdRule = await request(ctx.app)
      .post('/api/v1/doctors/me/availability-rules')
      .set('Authorization', `Bearer ${docA.token}`)
      .send({
        dayOfWeek: 1,
        startTime: '09:00',
        endTime: '12:00',
        slotDurationMinutes: 30,
        bufferMinutes: 0,
      })
      .expect(201);
    const ruleId = (createdRule.body as SuccessEnvelope<RuleDto>).data.id;

    const patchOther = await request(ctx.app)
      .patch(`/api/v1/doctors/me/availability-rules/${ruleId}`)
      .set('Authorization', `Bearer ${docB.token}`)
      .send({ endTime: '13:00' });
    expect(patchOther.status).toBe(403);
    expect((patchOther.body as ErrorEnvelope).error.code).toBe('FORBIDDEN');

    const deleteOther = await request(ctx.app)
      .delete(`/api/v1/doctors/me/availability-rules/${ruleId}`)
      .set('Authorization', `Bearer ${docB.token}`);
    expect(deleteOther.status).toBe(403);

    const createdOverride = await request(ctx.app)
      .post('/api/v1/doctors/me/overrides')
      .set('Authorization', `Bearer ${docA.token}`)
      .send({ startDate: '2026-06-05', isUnavailable: true })
      .expect(201);
    const overrideId = (createdOverride.body as SuccessEnvelope<OverrideResultDto>).data
      .overrides[0]?.id;
    expect(overrideId).toBeDefined();

    const deleteOtherOverride = await request(ctx.app)
      .delete(`/api/v1/doctors/me/overrides/${overrideId}`)
      .set('Authorization', `Bearer ${docB.token}`);
    expect(deleteOtherOverride.status).toBe(403);

    const missingId = new mongoose.Types.ObjectId().toString();
    const deleteMissing = await request(ctx.app)
      .delete(`/api/v1/doctors/me/availability-rules/${missingId}`)
      .set('Authorization', `Bearer ${docA.token}`);
    expect(deleteMissing.status).toBe(404);
  });

  it('rejects overlapping rules (sequential and concurrent) and invalid endTime <= startTime', async () => {
    const doc = await registerUser(ctx, makeDoctorPayload());

    const overnight = await request(ctx.app)
      .post('/api/v1/doctors/me/availability-rules')
      .set('Authorization', `Bearer ${doc.token}`)
      .send({
        dayOfWeek: 1,
        startTime: '22:00',
        endTime: '06:00',
        slotDurationMinutes: 30,
        bufferMinutes: 0,
      });
    expect(overnight.status).toBe(400);

    // Adjacent windows do NOT overlap.
    await request(ctx.app)
      .post('/api/v1/doctors/me/availability-rules')
      .set('Authorization', `Bearer ${doc.token}`)
      .send({
        dayOfWeek: 1,
        startTime: '09:00',
        endTime: '12:00',
        slotDurationMinutes: 30,
        bufferMinutes: 0,
      })
      .expect(201);

    await request(ctx.app)
      .post('/api/v1/doctors/me/availability-rules')
      .set('Authorization', `Bearer ${doc.token}`)
      .send({
        dayOfWeek: 1,
        startTime: '12:00',
        endTime: '15:00',
        slotDurationMinutes: 30,
        bufferMinutes: 0,
      })
      .expect(201);

    // Sequential overlap rejected.
    const overlapSeq = await request(ctx.app)
      .post('/api/v1/doctors/me/availability-rules')
      .set('Authorization', `Bearer ${doc.token}`)
      .send({
        dayOfWeek: 1,
        startTime: '11:30',
        endTime: '13:00',
        slotDurationMinutes: 30,
        bufferMinutes: 0,
      });
    expect(overlapSeq.status).toBe(409);
    expect((overlapSeq.body as ErrorEnvelope).error.code).toBe('AVAILABILITY_OVERLAP');

    // Two concurrent overlapping creates on dayOfWeek 2 -> exactly one 201 and one 409.
    const [c1, c2] = await Promise.all([
      request(ctx.app)
        .post('/api/v1/doctors/me/availability-rules')
        .set('Authorization', `Bearer ${doc.token}`)
        .send({
          dayOfWeek: 2,
          startTime: '09:00',
          endTime: '12:00',
          slotDurationMinutes: 30,
          bufferMinutes: 0,
        }),
      request(ctx.app)
        .post('/api/v1/doctors/me/availability-rules')
        .set('Authorization', `Bearer ${doc.token}`)
        .send({
          dayOfWeek: 2,
          startTime: '10:00',
          endTime: '13:00',
          slotDurationMinutes: 30,
          bufferMinutes: 0,
        }),
    ]);

    const statuses = [c1.status, c2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const profile = await DoctorProfile.findOne({ userId: doc.id }).lean();
    // Only the 3 committed rule creates bump bookingSeq; aborted 409 transactions roll it back.
    expect(profile?.bookingSeq).toBe(3);
  });

  it('serves IST slots, subtracts active bookings, handles overrides and conflict reporting', async () => {
    const admin = await createAdminAndLogin(ctx);
    const patient = await registerUser(ctx, makePatientPayload());
    const doc = await registerUser(ctx, makeDoctorPayload({ timezone: 'Asia/Kolkata' }));

    await request(ctx.app)
      .patch(`/api/v1/admin/doctors/${doc.id}/verification`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ status: 'VERIFIED' })
      .expect(200);

    // Mon 09:00-12:00 IST, 30m slot, 10m buffer -> 03:30, 04:10, 04:50, 05:30 UTC.
    await request(ctx.app)
      .post('/api/v1/doctors/me/availability-rules')
      .set('Authorization', `Bearer ${doc.token}`)
      .send({
        dayOfWeek: 1,
        startTime: '09:00',
        endTime: '12:00',
        slotDurationMinutes: 30,
        bufferMinutes: 10,
      })
      .expect(201);

    // Seed one confirmed booking at 03:30Z and one cancelled booking at 04:10Z.
    const confirmed = await Booking.create({
      doctorId: new mongoose.Types.ObjectId(doc.id),
      patientId: new mongoose.Types.ObjectId(patient.id),
      startTime: new Date('2026-06-01T03:30:00.000Z'),
      endTime: new Date('2026-06-01T04:00:00.000Z'),
      status: 'CONFIRMED',
      holdExpiresAt: new Date('2026-05-30T00:05:00.000Z'),
    });
    await Booking.create({
      doctorId: new mongoose.Types.ObjectId(doc.id),
      patientId: new mongoose.Types.ObjectId(patient.id),
      startTime: new Date('2026-06-01T04:10:00.000Z'),
      endTime: new Date('2026-06-01T04:40:00.000Z'),
      status: 'CANCELLED',
      holdExpiresAt: new Date('2026-05-30T00:05:00.000Z'),
    });

    const slotsRes = await request(ctx.app)
      .get(`/api/v1/doctors/${doc.id}/slots`)
      .query({ from: '2026-05-31T18:30:00.000Z', to: '2026-06-01T18:30:00.000Z' })
      .set('Authorization', `Bearer ${patient.token}`)
      .expect(200);
    const slotsBody = slotsRes.body as SuccessEnvelope<SlotsDto>;
    expect(slotsBody.data.doctorTimezone).toBe('Asia/Kolkata');
    expect(slotsBody.data.slots.map((s) => s.startTime)).toEqual([
      '2026-06-01T04:10:00.000Z',
      '2026-06-01T04:50:00.000Z',
      '2026-06-01T05:30:00.000Z',
    ]);

    // Range > 31 days rejected with 400.
    const tooWide = await request(ctx.app)
      .get(`/api/v1/doctors/${doc.id}/slots`)
      .query({ from: '2026-06-01T00:00:00.000Z', to: '2026-07-10T00:00:00.000Z' })
      .set('Authorization', `Bearer ${patient.token}`);
    expect(tooWide.status).toBe(400);
    expect((tooWide.body as ErrorEnvelope).error.code).toBe('VALIDATION_ERROR');

    // Add unavailable override on 2026-06-01 -> reports conflict, does NOT cancel booking.
    const overrideRes = await request(ctx.app)
      .post('/api/v1/doctors/me/overrides')
      .set('Authorization', `Bearer ${doc.token}`)
      .send({ startDate: '2026-06-01', isUnavailable: true, reason: 'Conference' })
      .expect(201);
    const overrideBody = overrideRes.body as SuccessEnvelope<OverrideResultDto>;
    expect(overrideBody.data.overrides).toHaveLength(1);
    expect(overrideBody.data.conflictingBookings).toHaveLength(1);
    expect(overrideBody.data.conflictingBookings[0]?.id).toBe(confirmed._id.toString());

    const confirmedAfter = await Booking.findById(confirmed._id).lean();
    expect(confirmedAfter?.status).toBe('CONFIRMED');

    // Day now returns zero slots.
    const emptySlotsRes = await request(ctx.app)
      .get(`/api/v1/doctors/${doc.id}/slots`)
      .query({ from: '2026-05-31T18:30:00.000Z', to: '2026-06-01T18:30:00.000Z' })
      .set('Authorization', `Bearer ${patient.token}`)
      .expect(200);
    expect((emptySlotsRes.body as SuccessEnvelope<SlotsDto>).data.slots).toEqual([]);

    // Duplicate override date rejected with 409.
    const dupOverride = await request(ctx.app)
      .post('/api/v1/doctors/me/overrides')
      .set('Authorization', `Bearer ${doc.token}`)
      .send({ startDate: '2026-06-01', isUnavailable: true });
    expect(dupOverride.status).toBe(409);
  });

  it('enforces uniq_active_doctor_slot partial unique index on Booking', async () => {
    const doctorId = new mongoose.Types.ObjectId();
    const patientId = new mongoose.Types.ObjectId();
    const startTime = new Date('2026-06-02T10:00:00.000Z');
    const endTime = new Date('2026-06-02T10:30:00.000Z');

    await Booking.create({
      doctorId,
      patientId,
      startTime,
      endTime,
      status: 'HELD',
      holdExpiresAt: new Date('2026-05-30T00:05:00.000Z'),
    });

    await expect(
      Booking.create({
        doctorId,
        patientId: new mongoose.Types.ObjectId(),
        startTime,
        endTime,
        status: 'CONFIRMED',
        holdExpiresAt: new Date('2026-05-30T00:05:00.000Z'),
      }),
    ).rejects.toMatchObject({ code: 11000 });
  });
});
