import { randomUUID } from 'node:crypto';
import mongoose, { Types } from 'mongoose';
import type { AppEnv } from '../config/env.js';
import type { AppLogger } from '../config/logger.js';
import type { IBooking } from '../models/booking.model.js';
import { findRulesByDoctor } from '../repositories/availabilityRule.repository.js';
import {
  conditionalCancelBooking,
  conditionalCloseBooking,
  conditionalConfirmBooking,
  conditionalExpireBooking,
  createHeldBooking,
  findAnyActiveBookingOverlapping,
  findBookingById,
  findBookingByPatientAndHoldKey,
  findOverdueHoldsOverlapping,
  listBookings as listBookingsRepo,
  saveReminderJobIds,
} from '../repositories/booking.repository.js';
import {
  bumpVerifiedDoctorBookingSeq,
  findDoctorProfileByUserId,
} from '../repositories/doctorProfile.repository.js';
import { findOverridesByDoctorAndDates } from '../repositories/scheduleOverride.repository.js';
import type { EventPublisher } from '../sockets/eventPublisher.js';
import type { BookingDto, Role } from '../types/domain.js';
import { AppError } from '../utils/AppError.js';
import { evaluateTransition } from '../utils/bookingStateMachine.js';
import type { Clock } from '../utils/clock.js';
import { decodeDateIdCursor, paginateByDateId } from '../utils/pagination.js';
import { generateAvailableSlots, getDoctorLocalDate } from '../utils/slotEngine.js';
import type {
  CancelBookingBody,
  ConfirmBookingBody,
  HoldBookingBody,
  ListBookingsQuery,
} from '../validators/booking.validator.js';
import type { JobScheduler } from '../workers/jobScheduler.js';
import { recordAudit, type RecordAuditParams } from './audit.service.js';
import type { SlotLockService } from './lock.service.js';

export type AuditWriter = (
  params: RecordAuditParams,
  session?: mongoose.ClientSession,
) => Promise<void>;

export interface BookingServiceDeps {
  env: AppEnv;
  clock: Clock;
  logger: AppLogger;
  lockService: SlotLockService;
  eventPublisher: EventPublisher;
  jobScheduler: JobScheduler;
  auditWriter?: AuditWriter;
}

function toBookingDto(booking: IBooking, doctorTimezone: string, serverTime: Date): BookingDto {
  const dto: BookingDto = {
    id: booking._id.toString(),
    doctorId: booking.doctorId.toString(),
    patientId: booking.patientId.toString(),
    startTime: booking.startTime.toISOString(),
    endTime: booking.endTime.toISOString(),
    status: booking.status,
    holdExpiresAt: booking.holdExpiresAt.toISOString(),
    doctorDate: getDoctorLocalDate(booking.startTime, doctorTimezone),
    createdAt: booking.createdAt.toISOString(),
    serverTime: serverTime.toISOString(),
  };
  if (booking.visitReason !== undefined) {
    dto.visitReason = booking.visitReason;
  }
  if (booking.cancellationReason !== undefined) {
    dto.cancellationReason = booking.cancellationReason;
  }
  return dto;
}

function buildSlotEventBase(booking: IBooking, doctorTimezone: string, now: Date) {
  return {
    eventId: randomUUID(),
    doctorId: booking.doctorId.toString(),
    date: getDoctorLocalDate(booking.startTime, doctorTimezone),
    startTime: booking.startTime.toISOString(),
    endTime: booking.endTime.toISOString(),
    emittedAt: now.toISOString(),
  };
}

export function createBookingService(deps: BookingServiceDeps) {
  const { env, clock, logger, lockService, eventPublisher, jobScheduler } = deps;
  const writeAudit: AuditWriter = deps.auditWriter ?? recordAudit;

  async function safeGetDoctorTimezone(doctorId: Types.ObjectId | string): Promise<string> {
    const profile = await findDoctorProfileByUserId(doctorId);
    return profile?.timezone ?? 'UTC';
  }

  async function safeReleaseLock(
    doctorId: string,
    startTimeIso: string,
    ownerId: string,
  ): Promise<void> {
    try {
      await lockService.releaseIfOwner(doctorId, startTimeIso, ownerId);
    } catch (err) {
      logger.warn({ err, doctorId, startTimeIso }, 'Failed to release Redis slot lock');
    }
  }

  async function runPostExpirySideEffects(
    expiredBookings: readonly IBooking[],
    doctorTimezone: string,
    now: Date,
  ): Promise<void> {
    for (const expired of expiredBookings) {
      await safeReleaseLock(
        expired.doctorId.toString(),
        expired.startTime.toISOString(),
        expired.patientId.toString(),
      );
      try {
        await eventPublisher.publishSlotReleased({
          ...buildSlotEventBase(expired, doctorTimezone, now),
          reason: 'EXPIRED',
        });
      } catch (err) {
        logger.warn({ err, bookingId: expired._id.toString() }, 'Failed to publish slot:released');
      }
    }
  }

  async function checkHoldRecovery(
    patientId: string,
    idempotencyKey: string,
    requestedDoctorId: string,
    requestedStartIso: string,
    session?: mongoose.ClientSession,
  ): Promise<IBooking | null> {
    const existing = await findBookingByPatientAndHoldKey(patientId, idempotencyKey, session);
    if (!existing) {
      return null;
    }
    if (
      existing.doctorId.toString() !== requestedDoctorId ||
      existing.startTime.toISOString() !== requestedStartIso
    ) {
      throw new AppError(
        422,
        'IDEMPOTENCY_KEY_REUSED',
        'Idempotency-Key was already used for a different doctor or slot.',
      );
    }
    return existing;
  }

  async function holdBooking(
    patientId: string,
    input: HoldBookingBody,
    idempotencyKey: string,
  ): Promise<BookingDto> {
    const startTimeDate = new Date(input.startTime);
    const startTimeIso = startTimeDate.toISOString();
    const patientObjectId = new Types.ObjectId(patientId);
    const doctorObjectId = new Types.ObjectId(input.doctorId);

    const acquired = await lockService.acquire(
      input.doctorId,
      startTimeIso,
      patientId,
      env.HOLD_TTL_SECONDS,
    );

    if (!acquired) {
      const owner = await lockService.getOwner(input.doctorId, startTimeIso);
      if (owner === patientId) {
        const recovered = await checkHoldRecovery(
          patientId,
          idempotencyKey,
          input.doctorId,
          startTimeIso,
        );
        if (recovered) {
          const tz = await safeGetDoctorTimezone(recovered.doctorId);
          return toBookingDto(recovered, tz, clock.now());
        }
      }
      throw new AppError(409, 'SLOT_LOCKED', 'This slot is currently being held by another request.');
    }

    let keepLock = false;
    const txState: {
      booking: IBooking | null;
      doctorTimezone: string;
      recovered: boolean;
      expiredOverdue: IBooking[];
      now: Date;
    } = {
      booking: null,
      doctorTimezone: 'UTC',
      recovered: false,
      expiredOverdue: [],
      now: clock.now(),
    };

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(
        async () => {
          const now = clock.now();
          txState.now = now;
          txState.expiredOverdue = [];

          const recovered = await checkHoldRecovery(
            patientId,
            idempotencyKey,
            input.doctorId,
            startTimeIso,
            session,
          );
          if (recovered) {
            txState.booking = recovered;
            txState.recovered = true;
            txState.doctorTimezone = await safeGetDoctorTimezone(recovered.doctorId);
            return;
          }

          if (startTimeDate.getTime() <= now.getTime()) {
            throw new AppError(400, 'SLOT_NOT_BOOKABLE', 'Cannot hold a slot in the past.');
          }

          // Bump verified doctor bookingSeq to serialize overlapping hold attempts.
          const doctor = await bumpVerifiedDoctorBookingSeq(doctorObjectId, session);
          if (!doctor) {
            throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Verified doctor not found.');
          }
          txState.doctorTimezone = doctor.timezone;

          const doctorDate = getDoctorLocalDate(startTimeDate, doctor.timezone);
          const rules = await findRulesByDoctor(doctorObjectId, session);
          const overrides = await findOverridesByDoctorAndDates(
            doctorObjectId,
            [doctorDate],
            session,
          );

          // Check against schedule rules/overrides without bookings so we return 400 vs 409 properly.
          const dayWindowStart = new Date(startTimeDate.getTime() - 86_400_000);
          const dayWindowEnd = new Date(startTimeDate.getTime() + 86_400_000);
          const candidates = generateAvailableSlots({
            doctorTimezone: doctor.timezone,
            rangeStart: dayWindowStart,
            rangeEnd: dayWindowEnd,
            rules,
            overrides,
            bookings: [],
            now,
            minLeadMinutes: env.BOOKING_MIN_LEAD_MINUTES,
            maxAdvanceDays: env.BOOKING_MAX_ADVANCE_DAYS,
          });

          const matchedSlot = candidates.find((slot) => slot.startTime === startTimeIso);
          if (!matchedSlot) {
            throw new AppError(
              400,
              'SLOT_NOT_BOOKABLE',
              'The requested start time is not a bookable slot for this doctor.',
            );
          }

          const endTimeDate = new Date(matchedSlot.endTime);

          // Lazy expiry of overlapping overdue holds inside the same transaction.
          const overdueHolds = await findOverdueHoldsOverlapping(
            doctorObjectId,
            startTimeDate,
            endTimeDate,
            now,
            session,
          );
          for (const overdue of overdueHolds) {
            const expired = await conditionalExpireBooking(overdue._id, now, session);
            if (expired) {
              await writeAudit(
                {
                  actorId: null,
                  actorRole: 'SYSTEM',
                  action: 'BOOKING_EXPIRED',
                  entityType: 'Booking',
                  entityId: expired._id,
                  fromStatus: 'HELD',
                  toStatus: 'EXPIRED',
                  metadata: { source: 'lazy_expiry' },
                },
                session,
              );
              txState.expiredOverdue.push(expired);
            }
          }

          const overlappingActive = await findAnyActiveBookingOverlapping(
            doctorObjectId,
            startTimeDate,
            endTimeDate,
            session,
          );
          if (overlappingActive) {
            throw new AppError(409, 'SLOT_UNAVAILABLE', 'That time slot is no longer available.');
          }

          const holdExpiresAt = new Date(now.getTime() + env.HOLD_TTL_SECONDS * 1000);
          const created = await createHeldBooking(
            {
              doctorId: doctorObjectId,
              patientId: patientObjectId,
              startTime: startTimeDate,
              endTime: endTimeDate,
              holdExpiresAt,
              holdIdempotencyKey: idempotencyKey,
            },
            session,
          );

          await writeAudit(
            {
              actorId: patientObjectId,
              actorRole: 'PATIENT',
              action: 'BOOKING_HELD',
              entityType: 'Booking',
              entityId: created._id,
              toStatus: 'HELD',
              metadata: {
                doctorId: input.doctorId,
                startTime: startTimeIso,
                holdExpiresAt: holdExpiresAt.toISOString(),
              },
            },
            session,
          );

          txState.booking = created;
          txState.recovered = false;
        },
        {
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
        },
      );

      keepLock = txState.booking?.status === 'HELD';
    } catch (err) {
      if (!keepLock) {
        await safeReleaseLock(input.doctorId, startTimeIso, patientId);
      }
      throw err;
    } finally {
      await session.endSession();
    }

    if (!keepLock) {
      await safeReleaseLock(input.doctorId, startTimeIso, patientId);
    }

    if (!txState.booking) {
      throw new AppError(500, 'INTERNAL_ERROR', 'Failed to hold booking.');
    }

    // Side effects execute strictly after commit.
    if (txState.expiredOverdue.length > 0) {
      await runPostExpirySideEffects(txState.expiredOverdue, txState.doctorTimezone, txState.now);
    }

    if (!txState.recovered) {
      try {
        await jobScheduler.scheduleHoldExpiry(
          txState.booking._id.toString(),
          txState.booking.holdExpiresAt,
        );
      } catch (err) {
        logger.warn(
          { err, bookingId: txState.booking._id.toString() },
          'Failed to enqueue hold-expiry job; sweeper will reconcile',
        );
      }
      try {
        await eventPublisher.publishSlotHeld({
          ...buildSlotEventBase(txState.booking, txState.doctorTimezone, txState.now),
          holdExpiresAt: txState.booking.holdExpiresAt.toISOString(),
        });
      } catch (err) {
        logger.warn(
          { err, bookingId: txState.booking._id.toString() },
          'Failed to publish slot:held event',
        );
      }
    }

    return toBookingDto(txState.booking, txState.doctorTimezone, txState.now);
  }

  async function confirmBooking(
    patientId: string,
    bookingId: string,
    input: ConfirmBookingBody,
    idempotencyKey: string,
  ): Promise<BookingDto> {
    const patientObjectId = new Types.ObjectId(patientId);
    const bookingObjectId = new Types.ObjectId(bookingId);

    const txState: { booking: IBooking | null; recovered: boolean; now: Date } = {
      booking: null,
      recovered: false,
      now: clock.now(),
    };

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(
        async () => {
          const now = clock.now();
          txState.now = now;
          txState.recovered = false;

          const existing = await findBookingById(bookingObjectId, session);
          if (!existing) {
            throw new AppError(404, 'BOOKING_NOT_FOUND', 'Booking not found.');
          }
          if (existing.patientId.toString() !== patientId) {
            throw new AppError(403, 'FORBIDDEN', 'Only the owning patient can confirm this booking.');
          }

          if (
            existing.status === 'CONFIRMED' &&
            existing.confirmIdempotencyKey === idempotencyKey
          ) {
            txState.booking = existing;
            txState.recovered = true;
            return;
          }

          const decision = evaluateTransition({
            from: existing.status,
            to: 'CONFIRMED',
            actorRole: 'PATIENT',
            isOwner: true,
            nowMs: now.getTime(),
            startTimeMs: existing.startTime.getTime(),
            endTimeMs: existing.endTime.getTime(),
            holdExpiresAtMs: existing.holdExpiresAt.getTime(),
            cancellationWindowMinutes: env.CANCELLATION_WINDOW_MINUTES,
          });
          if (!decision.allowed) {
            throw new AppError(decision.status, decision.code, decision.message);
          }

          const updated = await conditionalConfirmBooking(
            bookingObjectId,
            patientObjectId,
            now,
            idempotencyKey,
            input.visitReason,
            session,
          );
          if (!updated) {
            const latest = await findBookingById(bookingObjectId, session);
            if (latest && latest.status === 'HELD' && latest.holdExpiresAt.getTime() <= now.getTime()) {
              throw new AppError(
                400,
                'HOLD_EXPIRED',
                'This hold has expired. Please select a slot again.',
              );
            }
            if (latest && latest.status === 'EXPIRED') {
              throw new AppError(
                400,
                'HOLD_EXPIRED',
                'This hold has expired. Please select a slot again.',
              );
            }
            throw new AppError(
              400,
              'INVALID_STATE_TRANSITION',
              'Booking could not be confirmed in its current state.',
            );
          }

          await writeAudit(
            {
              actorId: patientObjectId,
              actorRole: 'PATIENT',
              action: 'BOOKING_CONFIRMED',
              entityType: 'Booking',
              entityId: updated._id,
              fromStatus: 'HELD',
              toStatus: 'CONFIRMED',
            },
            session,
          );

          txState.booking = updated;
        },
        {
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
        },
      );
    } finally {
      await session.endSession();
    }

    if (!txState.booking) {
      throw new AppError(500, 'INTERNAL_ERROR', 'Failed to confirm booking.');
    }

    const doctorTimezone = await safeGetDoctorTimezone(txState.booking.doctorId);

    // Release lock after commit: MongoDB partial unique index now protects the slot.
    await safeReleaseLock(
      txState.booking.doctorId.toString(),
      txState.booking.startTime.toISOString(),
      txState.booking.patientId.toString(),
    );

    if (!txState.recovered) {
      try {
        await jobScheduler.removeHoldExpiry(bookingId);
      } catch (err) {
        logger.warn({ err, bookingId }, 'Failed to remove hold-expiry job');
      }
      try {
        const jobIds = await jobScheduler.scheduleReminders({
          id: bookingId,
          startTime: txState.booking.startTime,
        });
        await saveReminderJobIds(bookingId, jobIds);
      } catch (err) {
        logger.warn({ err, bookingId }, 'Failed to schedule reminders');
      }
      try {
        await eventPublisher.publishSlotConfirmed(
          buildSlotEventBase(txState.booking, doctorTimezone, txState.now),
        );
      } catch (err) {
        logger.warn({ err, bookingId }, 'Failed to publish slot:confirmed event');
      }
    }

    return toBookingDto(txState.booking, doctorTimezone, txState.now);
  }

  async function expireHold(
    bookingId: string,
    nowOverride?: Date,
  ): Promise<{ expired: boolean; booking: IBooking | null }> {
    const bookingObjectId = new Types.ObjectId(bookingId);
    const txState: { expired: IBooking | null; now: Date } = {
      expired: null,
      now: nowOverride ?? clock.now(),
    };

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(
        async () => {
          const now = nowOverride ?? clock.now();
          txState.now = now;
          txState.expired = null;

          const updated = await conditionalExpireBooking(bookingObjectId, now, session);
          if (!updated) {
            return;
          }
          await writeAudit(
            {
              actorId: null,
              actorRole: 'SYSTEM',
              action: 'BOOKING_EXPIRED',
              entityType: 'Booking',
              entityId: updated._id,
              fromStatus: 'HELD',
              toStatus: 'EXPIRED',
            },
            session,
          );
          txState.expired = updated;
        },
        {
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
        },
      );
    } finally {
      await session.endSession();
    }

    if (!txState.expired) {
      return { expired: false, booking: null };
    }

    const doctorTimezone = await safeGetDoctorTimezone(txState.expired.doctorId);
    await runPostExpirySideEffects([txState.expired], doctorTimezone, txState.now);
    return { expired: true, booking: txState.expired };
  }

  async function cancelBooking(
    actorId: string,
    actorRole: Role,
    bookingId: string,
    input: CancelBookingBody,
  ): Promise<BookingDto> {
    const actorObjectId = new Types.ObjectId(actorId);
    const bookingObjectId = new Types.ObjectId(bookingId);

    const txState: { booking: IBooking | null; fromStatus: string; now: Date } = {
      booking: null,
      fromStatus: '',
      now: clock.now(),
    };

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(
        async () => {
          const now = clock.now();
          txState.now = now;

          const existing = await findBookingById(bookingObjectId, session);
          if (!existing) {
            throw new AppError(404, 'BOOKING_NOT_FOUND', 'Booking not found.');
          }

          const isOwner =
            actorRole === 'PATIENT'
              ? existing.patientId.toString() === actorId
              : actorRole === 'DOCTOR'
                ? existing.doctorId.toString() === actorId
                : true;

          const decision = evaluateTransition({
            from: existing.status,
            to: 'CANCELLED',
            actorRole,
            isOwner,
            nowMs: now.getTime(),
            startTimeMs: existing.startTime.getTime(),
            endTimeMs: existing.endTime.getTime(),
            holdExpiresAtMs: existing.holdExpiresAt.getTime(),
            cancellationWindowMinutes: env.CANCELLATION_WINDOW_MINUTES,
            ...(input.reason !== undefined ? { cancellationReason: input.reason } : {}),
          });
          if (!decision.allowed) {
            throw new AppError(decision.status, decision.code, decision.message);
          }

          const filter: Record<string, unknown> = {
            _id: bookingObjectId,
            status: existing.status,
          };
          if (existing.status === 'CONFIRMED' && actorRole === 'PATIENT') {
            filter.startTime = {
              $gt: new Date(now.getTime() + env.CANCELLATION_WINDOW_MINUTES * 60_000),
            };
          } else if (existing.status === 'CONFIRMED' && actorRole === 'DOCTOR') {
            filter.startTime = { $gt: now };
          }

          const updated = await conditionalCancelBooking(
            filter,
            actorObjectId,
            actorRole,
            now,
            input.reason,
            session,
          );
          if (!updated) {
            throw new AppError(
              400,
              'INVALID_STATE_TRANSITION',
              'Booking could not be cancelled in its current state.',
            );
          }

          await writeAudit(
            {
              actorId: actorObjectId,
              actorRole,
              action: 'BOOKING_CANCELLED',
              entityType: 'Booking',
              entityId: updated._id,
              fromStatus: existing.status,
              toStatus: 'CANCELLED',
              ...(input.reason !== undefined ? { metadata: { reason: input.reason } } : {}),
            },
            session,
          );

          txState.fromStatus = existing.status;
          txState.booking = updated;
        },
        {
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
        },
      );
    } finally {
      await session.endSession();
    }

    if (!txState.booking) {
      throw new AppError(500, 'INTERNAL_ERROR', 'Failed to cancel booking.');
    }

    const doctorTimezone = await safeGetDoctorTimezone(txState.booking.doctorId);

    await safeReleaseLock(
      txState.booking.doctorId.toString(),
      txState.booking.startTime.toISOString(),
      txState.booking.patientId.toString(),
    );
    try {
      await jobScheduler.removeHoldExpiry(bookingId);
    } catch (err) {
      logger.warn({ err, bookingId }, 'Failed to remove hold-expiry job');
    }
    try {
      await jobScheduler.removeReminders(txState.booking.reminderJobIds ?? {});
    } catch (err) {
      logger.warn({ err, bookingId }, 'Failed to remove reminder jobs');
    }
    try {
      await eventPublisher.publishSlotReleased({
        ...buildSlotEventBase(txState.booking, doctorTimezone, txState.now),
        reason: 'CANCELLED',
      });
    } catch (err) {
      logger.warn({ err, bookingId }, 'Failed to publish slot:released event');
    }

    return toBookingDto(txState.booking, doctorTimezone, txState.now);
  }

  async function closeBooking(
    doctorId: string,
    bookingId: string,
    targetStatus: 'COMPLETED' | 'NO_SHOW',
  ): Promise<BookingDto> {
    const doctorObjectId = new Types.ObjectId(doctorId);
    const bookingObjectId = new Types.ObjectId(bookingId);
    const auditAction = targetStatus === 'COMPLETED' ? 'BOOKING_COMPLETED' : 'BOOKING_NO_SHOW';

    const txState: { booking: IBooking | null; now: Date } = {
      booking: null,
      now: clock.now(),
    };

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(
        async () => {
          const now = clock.now();
          txState.now = now;

          const existing = await findBookingById(bookingObjectId, session);
          if (!existing) {
            throw new AppError(404, 'BOOKING_NOT_FOUND', 'Booking not found.');
          }
          const isOwner = existing.doctorId.toString() === doctorId;
          const decision = evaluateTransition({
            from: existing.status,
            to: targetStatus,
            actorRole: 'DOCTOR',
            isOwner,
            nowMs: now.getTime(),
            startTimeMs: existing.startTime.getTime(),
            endTimeMs: existing.endTime.getTime(),
            holdExpiresAtMs: existing.holdExpiresAt.getTime(),
            cancellationWindowMinutes: env.CANCELLATION_WINDOW_MINUTES,
          });
          if (!decision.allowed) {
            throw new AppError(decision.status, decision.code, decision.message);
          }

          const updated = await conditionalCloseBooking(
            bookingObjectId,
            doctorObjectId,
            targetStatus,
            now,
            session,
          );
          if (!updated) {
            throw new AppError(
              400,
              'INVALID_STATE_TRANSITION',
              `Booking could not be marked as ${targetStatus} in its current state.`,
            );
          }

          await writeAudit(
            {
              actorId: doctorObjectId,
              actorRole: 'DOCTOR',
              action: auditAction,
              entityType: 'Booking',
              entityId: updated._id,
              fromStatus: 'CONFIRMED',
              toStatus: targetStatus,
            },
            session,
          );

          txState.booking = updated;
        },
        {
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
        },
      );
    } finally {
      await session.endSession();
    }

    if (!txState.booking) {
      throw new AppError(500, 'INTERNAL_ERROR', 'Failed to close booking.');
    }
    const doctorTimezone = await safeGetDoctorTimezone(txState.booking.doctorId);
    return toBookingDto(txState.booking, doctorTimezone, txState.now);
  }

  async function listBookings(
    actorId: string,
    actorRole: Role,
    query: ListBookingsQuery,
  ): Promise<{ bookings: BookingDto[]; nextCursor: string | null }> {
    const cursor = decodeDateIdCursor(query.cursor);
    const docs = await listBookingsRepo({
      ...(actorRole === 'PATIENT' ? { patientId: new Types.ObjectId(actorId) } : {}),
      ...(actorRole === 'DOCTOR' ? { doctorId: new Types.ObjectId(actorId) } : {}),
      ...(query.status !== undefined ? { status: query.status } : {}),
      ...(query.from !== undefined ? { from: new Date(query.from) } : {}),
      ...(query.to !== undefined ? { to: new Date(query.to) } : {}),
      ...(cursor !== undefined ? { cursor } : {}),
      limit: query.limit + 1,
    });

    const { page, nextCursor } = paginateByDateId(docs, query.limit, (b) => b.startTime);
    const now = clock.now();
    const tzCache = new Map<string, string>();
    const results: BookingDto[] = [];
    for (const doc of page) {
      const docKey = doc.doctorId.toString();
      let tz = tzCache.get(docKey);
      if (!tz) {
        tz = await safeGetDoctorTimezone(doc.doctorId);
        tzCache.set(docKey, tz);
      }
      results.push(toBookingDto(doc, tz, now));
    }

    return { bookings: results, nextCursor };
  }

  async function getBookingById(
    actorId: string,
    actorRole: Role,
    bookingId: string,
  ): Promise<BookingDto> {
    const booking = await findBookingById(bookingId);
    if (!booking) {
      throw new AppError(404, 'BOOKING_NOT_FOUND', 'Booking not found.');
    }
    if (actorRole === 'PATIENT' && booking.patientId.toString() !== actorId) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to view this booking.');
    }
    if (actorRole === 'DOCTOR' && booking.doctorId.toString() !== actorId) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to view this booking.');
    }
    const doctorTimezone = await safeGetDoctorTimezone(booking.doctorId);
    return toBookingDto(booking, doctorTimezone, clock.now());
  }

  return {
    holdBooking,
    confirmBooking,
    expireHold,
    cancelBooking,
    completeBooking: (doctorId: string, bookingId: string) =>
      closeBooking(doctorId, bookingId, 'COMPLETED'),
    markNoShow: (doctorId: string, bookingId: string) =>
      closeBooking(doctorId, bookingId, 'NO_SHOW'),
    listBookings,
    getBookingById,
  };
}

export type BookingService = ReturnType<typeof createBookingService>;
