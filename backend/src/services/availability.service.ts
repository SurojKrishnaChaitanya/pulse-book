import mongoose, { Types } from 'mongoose';
import type { DayOfWeek, IAvailabilityRule } from '../models/availabilityRule.model.js';
import type { IBooking } from '../models/booking.model.js';
import type { IScheduleOverride } from '../models/scheduleOverride.model.js';
import {
  createAvailabilityRule,
  deleteAvailabilityRuleById,
  findRuleById,
  findRulesByDoctor,
  findRulesByDoctorAndDay,
  updateAvailabilityRuleById,
} from '../repositories/availabilityRule.repository.js';
import { findActiveBookingsOverlappingRange } from '../repositories/booking.repository.js';
import { bumpDoctorBookingSeq } from '../repositories/doctorProfile.repository.js';
import {
  createScheduleOverride,
  deleteScheduleOverrideById,
  findOverrideById,
  findOverridesByDoctorInRange,
} from '../repositories/scheduleOverride.repository.js';
import type {
  BookingDto,
  OverrideDto,
  OverrideResultDto,
  RuleDto,
} from '../types/domain.js';
import { AppError } from '../utils/AppError.js';
import type { Clock } from '../utils/clock.js';
import {
  enumerateCalendarDates,
  getDoctorLocalDate,
  getUtcSpanForDoctorDates,
  timeToMinutes,
  windowsOverlap,
} from '../utils/slotEngine.js';
import type {
  CreateOverrideBody,
  CreateRuleBody,
  ListOverridesQuery,
  UpdateRuleBody,
} from '../validators/availability.validator.js';
import { recordAudit } from './audit.service.js';

function toRuleDto(rule: IAvailabilityRule): RuleDto {
  return {
    id: rule._id.toString(),
    dayOfWeek: rule.dayOfWeek,
    startTime: rule.startTime,
    endTime: rule.endTime,
    slotDurationMinutes: rule.slotDurationMinutes,
    bufferMinutes: rule.bufferMinutes,
  };
}

function toOverrideDto(override: IScheduleOverride): OverrideDto {
  const dto: OverrideDto = {
    id: override._id.toString(),
    date: override.date,
    isUnavailable: override.isUnavailable,
    windows: override.windows.map((w) => ({
      startTime: w.startTime,
      endTime: w.endTime,
      slotDurationMinutes: w.slotDurationMinutes,
      bufferMinutes: w.bufferMinutes,
    })),
  };
  if (override.reason !== undefined) {
    dto.reason = override.reason;
  }
  return dto;
}

function toBookingDto(booking: IBooking, doctorTimezone: string, nowIso: string): BookingDto {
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
    serverTime: nowIso,
  };
  if (booking.visitReason !== undefined) {
    dto.visitReason = booking.visitReason;
  }
  if (booking.cancellationReason !== undefined) {
    dto.cancellationReason = booking.cancellationReason;
  }
  return dto;
}

export interface AvailabilityServiceDeps {
  clock: Clock;
}

export function createAvailabilityService(deps: AvailabilityServiceDeps) {
  const { clock } = deps;

  async function listRules(doctorId: string): Promise<RuleDto[]> {
    const rules = await findRulesByDoctor(doctorId);
    return rules.map(toRuleDto);
  }

  async function createRule(doctorId: string, input: CreateRuleBody): Promise<RuleDto> {
    const doctorObjectId = new Types.ObjectId(doctorId);
    const txState: { created: IAvailabilityRule | null } = { created: null };

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(
        async () => {
          // Bump doctor bookingSeq first to serialize concurrent schedule edits.
          const profile = await bumpDoctorBookingSeq(doctorObjectId, session);
          if (!profile) {
            throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor profile not found.');
          }

          const existingRules = await findRulesByDoctorAndDay(
            doctorObjectId,
            input.dayOfWeek as DayOfWeek,
            session,
          );
          const overlapping = existingRules.find((r) => windowsOverlap(r, input));
          if (overlapping) {
            throw new AppError(
              409,
              'AVAILABILITY_OVERLAP',
              `Rule overlaps with existing window ${overlapping.startTime}-${overlapping.endTime}.`,
            );
          }

          const created = await createAvailabilityRule(
            {
              doctorId: doctorObjectId,
              dayOfWeek: input.dayOfWeek as DayOfWeek,
              startTime: input.startTime,
              endTime: input.endTime,
              slotDurationMinutes: input.slotDurationMinutes,
              bufferMinutes: input.bufferMinutes,
            },
            session,
          );

          await recordAudit(
            {
              actorId: doctorObjectId,
              actorRole: 'DOCTOR',
              action: 'AVAILABILITY_RULE_CREATED',
              entityType: 'AvailabilityRule',
              entityId: created._id,
              metadata: {
                dayOfWeek: created.dayOfWeek,
                startTime: created.startTime,
                endTime: created.endTime,
              },
            },
            session,
          );

          txState.created = created;
        },
        {
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
        },
      );
    } finally {
      await session.endSession();
    }

    if (!txState.created) {
      throw new AppError(500, 'INTERNAL_ERROR', 'Failed to create availability rule.');
    }
    return toRuleDto(txState.created);
  }

  async function updateRule(
    doctorId: string,
    ruleId: string,
    input: UpdateRuleBody,
  ): Promise<RuleDto> {
    const doctorObjectId = new Types.ObjectId(doctorId);
    const txState: { updated: IAvailabilityRule | null } = { updated: null };

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(
        async () => {
          const profile = await bumpDoctorBookingSeq(doctorObjectId, session);
          if (!profile) {
            throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor profile not found.');
          }

          const existing = await findRuleById(ruleId, session);
          if (!existing) {
            throw new AppError(404, 'NOT_FOUND', 'Availability rule not found.');
          }
          if (existing.doctorId.toString() !== doctorId) {
            throw new AppError(403, 'FORBIDDEN', 'You do not own this availability rule.');
          }

          const merged = {
            dayOfWeek: (input.dayOfWeek ?? existing.dayOfWeek) as DayOfWeek,
            startTime: input.startTime ?? existing.startTime,
            endTime: input.endTime ?? existing.endTime,
            slotDurationMinutes: input.slotDurationMinutes ?? existing.slotDurationMinutes,
            bufferMinutes: input.bufferMinutes ?? existing.bufferMinutes,
          };

          if (timeToMinutes(merged.endTime) <= timeToMinutes(merged.startTime)) {
            throw new AppError(
              400,
              'VALIDATION_ERROR',
              'endTime must be strictly after startTime (overnight windows are not allowed).',
            );
          }

          const sameDayRules = await findRulesByDoctorAndDay(
            doctorObjectId,
            merged.dayOfWeek,
            session,
          );
          const overlapping = sameDayRules.find(
            (r) => r._id.toString() !== ruleId && windowsOverlap(r, merged),
          );
          if (overlapping) {
            throw new AppError(
              409,
              'AVAILABILITY_OVERLAP',
              `Rule overlaps with existing window ${overlapping.startTime}-${overlapping.endTime}.`,
            );
          }

          const updated = await updateAvailabilityRuleById(ruleId, merged, session);
          if (!updated) {
            throw new AppError(404, 'NOT_FOUND', 'Availability rule not found.');
          }

          await recordAudit(
            {
              actorId: doctorObjectId,
              actorRole: 'DOCTOR',
              action: 'AVAILABILITY_RULE_UPDATED',
              entityType: 'AvailabilityRule',
              entityId: updated._id,
              metadata: {
                dayOfWeek: updated.dayOfWeek,
                startTime: updated.startTime,
                endTime: updated.endTime,
              },
            },
            session,
          );

          txState.updated = updated;
        },
        {
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
        },
      );
    } finally {
      await session.endSession();
    }

    if (!txState.updated) {
      throw new AppError(500, 'INTERNAL_ERROR', 'Failed to update availability rule.');
    }
    return toRuleDto(txState.updated);
  }

  async function deleteRule(doctorId: string, ruleId: string): Promise<void> {
    const doctorObjectId = new Types.ObjectId(doctorId);

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(
        async () => {
          const profile = await bumpDoctorBookingSeq(doctorObjectId, session);
          if (!profile) {
            throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor profile not found.');
          }

          const existing = await findRuleById(ruleId, session);
          if (!existing) {
            throw new AppError(404, 'NOT_FOUND', 'Availability rule not found.');
          }
          if (existing.doctorId.toString() !== doctorId) {
            throw new AppError(403, 'FORBIDDEN', 'You do not own this availability rule.');
          }

          await deleteAvailabilityRuleById(ruleId, session);

          await recordAudit(
            {
              actorId: doctorObjectId,
              actorRole: 'DOCTOR',
              action: 'AVAILABILITY_RULE_DELETED',
              entityType: 'AvailabilityRule',
              entityId: existing._id,
              metadata: {
                dayOfWeek: existing.dayOfWeek,
                startTime: existing.startTime,
                endTime: existing.endTime,
              },
            },
            session,
          );
        },
        {
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
        },
      );
    } finally {
      await session.endSession();
    }
  }

  async function listOverrides(
    doctorId: string,
    query: ListOverridesQuery,
  ): Promise<OverrideDto[]> {
    const overrides = await findOverridesByDoctorInRange(doctorId, query.from, query.to);
    return overrides.map(toOverrideDto);
  }

  async function createOverrides(
    doctorId: string,
    input: CreateOverrideBody,
  ): Promise<OverrideResultDto> {
    const doctorObjectId = new Types.ObjectId(doctorId);
    const endDate = input.endDate ?? input.startDate;
    const dates = enumerateCalendarDates(input.startDate, endDate);
    const now = clock.now();
    const nowIso = now.toISOString();

    const txState: {
      created: IScheduleOverride[];
      conflicts: IBooking[];
      doctorTimezone: string;
    } = {
      created: [],
      conflicts: [],
      doctorTimezone: 'UTC',
    };

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(
        async () => {
          const profile = await bumpDoctorBookingSeq(doctorObjectId, session);
          if (!profile) {
            throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor profile not found.');
          }

          const createdList: IScheduleOverride[] = [];
          for (const date of dates) {
            const created = await createScheduleOverride(
              {
                doctorId: doctorObjectId,
                date,
                isUnavailable: input.isUnavailable,
                windows: input.isUnavailable ? [] : input.windows,
                ...(input.reason !== undefined ? { reason: input.reason } : {}),
              },
              session,
            );
            createdList.push(created);

            await recordAudit(
              {
                actorId: doctorObjectId,
                actorRole: 'DOCTOR',
                action: 'OVERRIDE_CREATED',
                entityType: 'ScheduleOverride',
                entityId: created._id,
                metadata: { date, isUnavailable: input.isUnavailable },
              },
              session,
            );
          }

          // Report overlapping active bookings without cancelling them.
          const utcSpan = getUtcSpanForDoctorDates(dates, profile.timezone);
          const conflicts = utcSpan
            ? await findActiveBookingsOverlappingRange(
                doctorObjectId,
                utcSpan.start,
                utcSpan.end,
                now,
                session,
              )
            : [];

          txState.created = createdList;
          txState.conflicts = conflicts;
          txState.doctorTimezone = profile.timezone;
        },
        {
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
        },
      );
    } finally {
      await session.endSession();
    }

    return {
      overrides: txState.created.map(toOverrideDto),
      conflictingBookings: txState.conflicts.map((b) =>
        toBookingDto(b, txState.doctorTimezone, nowIso),
      ),
    };
  }

  async function deleteOverride(doctorId: string, overrideId: string): Promise<void> {
    const doctorObjectId = new Types.ObjectId(doctorId);

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(
        async () => {
          const profile = await bumpDoctorBookingSeq(doctorObjectId, session);
          if (!profile) {
            throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor profile not found.');
          }

          const existing = await findOverrideById(overrideId, session);
          if (!existing) {
            throw new AppError(404, 'NOT_FOUND', 'Schedule override not found.');
          }
          if (existing.doctorId.toString() !== doctorId) {
            throw new AppError(403, 'FORBIDDEN', 'You do not own this schedule override.');
          }

          await deleteScheduleOverrideById(overrideId, session);

          await recordAudit(
            {
              actorId: doctorObjectId,
              actorRole: 'DOCTOR',
              action: 'OVERRIDE_DELETED',
              entityType: 'ScheduleOverride',
              entityId: existing._id,
              metadata: { date: existing.date },
            },
            session,
          );
        },
        {
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
        },
      );
    } finally {
      await session.endSession();
    }
  }

  return {
    listRules,
    createRule,
    updateRule,
    deleteRule,
    listOverrides,
    createOverrides,
    deleteOverride,
  };
}

export type AvailabilityService = ReturnType<typeof createAvailabilityService>;
