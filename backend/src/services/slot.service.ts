import type { AppEnv } from '../config/env.js';
import { findRulesByDoctor } from '../repositories/availabilityRule.repository.js';
import { findActiveBookingsOverlappingRange } from '../repositories/booking.repository.js';
import { findVerifiedDoctorProfileByUserId } from '../repositories/doctorProfile.repository.js';
import { findOverridesByDoctorAndDates } from '../repositories/scheduleOverride.repository.js';
import type { SlotsDto } from '../types/domain.js';
import { AppError } from '../utils/AppError.js';
import type { Clock } from '../utils/clock.js';
import { generateAvailableSlots, getDoctorLocalDatesInRange } from '../utils/slotEngine.js';

export interface SlotServiceDeps {
  env: AppEnv;
  clock: Clock;
}

export function createSlotService(deps: SlotServiceDeps) {
  const { env, clock } = deps;

  async function getAvailableSlots(
    doctorId: string,
    rangeStart: Date,
    rangeEnd: Date,
  ): Promise<SlotsDto> {
    const doctor = await findVerifiedDoctorProfileByUserId(doctorId);
    if (!doctor) {
      throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Verified doctor not found.');
    }

    const now = clock.now();
    const doctorDates = getDoctorLocalDatesInRange(rangeStart, rangeEnd, doctor.timezone);

    const [rules, overrides, bookings] = await Promise.all([
      findRulesByDoctor(doctorId),
      findOverridesByDoctorAndDates(doctorId, doctorDates),
      findActiveBookingsOverlappingRange(doctorId, rangeStart, rangeEnd, now),
    ]);

    const slots = generateAvailableSlots({
      doctorTimezone: doctor.timezone,
      rangeStart,
      rangeEnd,
      rules,
      overrides,
      bookings,
      now,
      minLeadMinutes: env.BOOKING_MIN_LEAD_MINUTES,
      maxAdvanceDays: env.BOOKING_MAX_ADVANCE_DAYS,
    });

    return {
      doctorId,
      doctorTimezone: doctor.timezone,
      slots,
    };
  }

  return { getAvailableSlots };
}

export type SlotService = ReturnType<typeof createSlotService>;
