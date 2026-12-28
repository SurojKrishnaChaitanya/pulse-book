import { describe, expect, it } from 'vitest';
import {
  generateAvailableSlots,
  getDoctorLocalDatesInRange,
  windowsOverlap,
} from '../../utils/slotEngine.js';

describe('utils/slotEngine', () => {
  it('generates exact IST slots with 30 min duration and 10 min buffer', () => {
    // 2026-06-01 is a Monday.
    const slots = generateAvailableSlots({
      doctorTimezone: 'Asia/Kolkata',
      rangeStart: new Date('2026-05-31T18:30:00.000Z'), // Mon 00:00 IST
      rangeEnd: new Date('2026-06-01T18:30:00.000Z'), // Tue 00:00 IST
      rules: [
        {
          dayOfWeek: 1,
          startTime: '09:00',
          endTime: '12:00',
          slotDurationMinutes: 30,
          bufferMinutes: 10,
        },
      ],
      overrides: [],
      bookings: [],
      now: new Date('2026-05-30T00:00:00.000Z'),
      minLeadMinutes: 10,
      maxAdvanceDays: 60,
    });

    expect(slots).toEqual([
      {
        startTime: '2026-06-01T03:30:00.000Z',
        endTime: '2026-06-01T04:00:00.000Z',
        doctorDate: '2026-06-01',
      },
      {
        startTime: '2026-06-01T04:10:00.000Z',
        endTime: '2026-06-01T04:40:00.000Z',
        doctorDate: '2026-06-01',
      },
      {
        startTime: '2026-06-01T04:50:00.000Z',
        endTime: '2026-06-01T05:20:00.000Z',
        doctorDate: '2026-06-01',
      },
      {
        startTime: '2026-06-01T05:30:00.000Z',
        endTime: '2026-06-01T06:00:00.000Z',
        doctorDate: '2026-06-01',
      },
    ]);
  });

  it('drops partial trailing slots and handles zero buffer', () => {
    const slots = generateAvailableSlots({
      doctorTimezone: 'UTC',
      rangeStart: new Date('2026-06-01T00:00:00.000Z'),
      rangeEnd: new Date('2026-06-02T00:00:00.000Z'),
      rules: [
        {
          dayOfWeek: 1,
          startTime: '09:00',
          endTime: '10:20',
          slotDurationMinutes: 30,
          bufferMinutes: 0,
        },
      ],
      overrides: [],
      bookings: [],
      now: new Date('2026-05-30T00:00:00.000Z'),
      minLeadMinutes: 0,
      maxAdvanceDays: 60,
    });

    expect(slots).toHaveLength(2);
    expect(slots.map((s) => s.startTime)).toEqual([
      '2026-06-01T09:00:00.000Z',
      '2026-06-01T09:30:00.000Z',
    ]);
  });

  it('supports multiple windows per day and sorts chronologically', () => {
    const slots = generateAvailableSlots({
      doctorTimezone: 'UTC',
      rangeStart: new Date('2026-06-01T00:00:00.000Z'),
      rangeEnd: new Date('2026-06-02T00:00:00.000Z'),
      rules: [
        {
          dayOfWeek: 1,
          startTime: '14:00',
          endTime: '15:00',
          slotDurationMinutes: 30,
          bufferMinutes: 0,
        },
        {
          dayOfWeek: 1,
          startTime: '09:00',
          endTime: '10:00',
          slotDurationMinutes: 30,
          bufferMinutes: 0,
        },
      ],
      overrides: [],
      bookings: [],
      now: new Date('2026-05-30T00:00:00.000Z'),
      minLeadMinutes: 0,
      maxAdvanceDays: 60,
    });

    expect(slots.map((s) => s.startTime)).toEqual([
      '2026-06-01T09:00:00.000Z',
      '2026-06-01T09:30:00.000Z',
      '2026-06-01T14:00:00.000Z',
      '2026-06-01T14:30:00.000Z',
    ]);
  });

  it('replaces weekly rules when an override exists and yields nothing when unavailable', () => {
    const replaced = generateAvailableSlots({
      doctorTimezone: 'UTC',
      rangeStart: new Date('2026-06-01T00:00:00.000Z'),
      rangeEnd: new Date('2026-06-02T00:00:00.000Z'),
      rules: [
        {
          dayOfWeek: 1,
          startTime: '09:00',
          endTime: '12:00',
          slotDurationMinutes: 30,
          bufferMinutes: 0,
        },
      ],
      overrides: [
        {
          date: '2026-06-01',
          isUnavailable: false,
          windows: [
            { startTime: '16:00', endTime: '17:00', slotDurationMinutes: 30, bufferMinutes: 0 },
          ],
        },
      ],
      bookings: [],
      now: new Date('2026-05-30T00:00:00.000Z'),
      minLeadMinutes: 0,
      maxAdvanceDays: 60,
    });

    expect(replaced.map((s) => s.startTime)).toEqual([
      '2026-06-01T16:00:00.000Z',
      '2026-06-01T16:30:00.000Z',
    ]);

    const empty = generateAvailableSlots({
      doctorTimezone: 'UTC',
      rangeStart: new Date('2026-06-01T00:00:00.000Z'),
      rangeEnd: new Date('2026-06-02T00:00:00.000Z'),
      rules: [
        {
          dayOfWeek: 1,
          startTime: '09:00',
          endTime: '12:00',
          slotDurationMinutes: 30,
          bufferMinutes: 0,
        },
      ],
      overrides: [{ date: '2026-06-01', isUnavailable: true, windows: [] }],
      bookings: [],
      now: new Date('2026-05-30T00:00:00.000Z'),
      minLeadMinutes: 0,
      maxAdvanceDays: 60,
    });

    expect(empty).toEqual([]);
  });

  it('subtracts active bookings only (not CANCELLED, EXPIRED, or overdue HELD)', () => {
    const now = new Date('2026-06-01T08:00:00.000Z');
    const slots = generateAvailableSlots({
      doctorTimezone: 'UTC',
      rangeStart: new Date('2026-06-01T00:00:00.000Z'),
      rangeEnd: new Date('2026-06-02T00:00:00.000Z'),
      rules: [
        {
          dayOfWeek: 1,
          startTime: '09:00',
          endTime: '12:00',
          slotDurationMinutes: 30,
          bufferMinutes: 0,
        },
      ],
      overrides: [],
      bookings: [
        // Active CONFIRMED -> blocks 09:00
        {
          startTime: new Date('2026-06-01T09:00:00.000Z'),
          endTime: new Date('2026-06-01T09:30:00.000Z'),
          status: 'CONFIRMED',
          holdExpiresAt: new Date('2026-06-01T08:05:00.000Z'),
        },
        // Active non-expired HELD -> blocks 09:30
        {
          startTime: new Date('2026-06-01T09:30:00.000Z'),
          endTime: new Date('2026-06-01T10:00:00.000Z'),
          status: 'HELD',
          holdExpiresAt: new Date('2026-06-01T08:01:00.000Z'),
        },
        // Overdue HELD (holdExpiresAt === now) -> NOT subtracted
        {
          startTime: new Date('2026-06-01T10:00:00.000Z'),
          endTime: new Date('2026-06-01T10:30:00.000Z'),
          status: 'HELD',
          holdExpiresAt: now,
        },
        // CANCELLED -> NOT subtracted
        {
          startTime: new Date('2026-06-01T10:30:00.000Z'),
          endTime: new Date('2026-06-01T11:00:00.000Z'),
          status: 'CANCELLED',
          holdExpiresAt: new Date('2026-06-01T09:00:00.000Z'),
        },
        // EXPIRED -> NOT subtracted
        {
          startTime: new Date('2026-06-01T11:00:00.000Z'),
          endTime: new Date('2026-06-01T11:30:00.000Z'),
          status: 'EXPIRED',
          holdExpiresAt: new Date('2026-06-01T07:59:00.000Z'),
        },
      ],
      now,
      minLeadMinutes: 0,
      maxAdvanceDays: 60,
    });

    expect(slots.map((s) => s.startTime)).toEqual([
      '2026-06-01T10:00:00.000Z',
      '2026-06-01T10:30:00.000Z',
      '2026-06-01T11:00:00.000Z',
      '2026-06-01T11:30:00.000Z',
    ]);
  });

  it('skips nonexistent DST times on America/New_York spring-forward', () => {
    // 2026-03-08 (Sunday): clocks jump 02:00 EST -> 03:00 EDT.
    const slots = generateAvailableSlots({
      doctorTimezone: 'America/New_York',
      rangeStart: new Date('2026-03-08T05:00:00.000Z'), // 00:00 EST
      rangeEnd: new Date('2026-03-08T10:00:00.000Z'), // 06:00 EDT
      rules: [
        {
          dayOfWeek: 0,
          startTime: '01:00',
          endTime: '04:00',
          slotDurationMinutes: 30,
          bufferMinutes: 0,
        },
      ],
      overrides: [],
      bookings: [],
      now: new Date('2026-03-01T00:00:00.000Z'),
      minLeadMinutes: 0,
      maxAdvanceDays: 60,
    });

    // 02:00 and 02:30 do not exist; only 01:00, 01:30 (EST -05:00), 03:00, 03:30 (EDT -04:00).
    expect(slots.map((s) => s.startTime)).toEqual([
      '2026-03-08T06:00:00.000Z',
      '2026-03-08T06:30:00.000Z',
      '2026-03-08T07:00:00.000Z',
      '2026-03-08T07:30:00.000Z',
    ]);
  });

  it('produces no duplicates and picks earlier offset on America/New_York fall-back', () => {
    // 2026-11-01 (Sunday): clocks fall back 02:00 EDT -> 01:00 EST.
    const slots = generateAvailableSlots({
      doctorTimezone: 'America/New_York',
      rangeStart: new Date('2026-11-01T04:00:00.000Z'), // 00:00 EDT
      rangeEnd: new Date('2026-11-01T10:00:00.000Z'), // 05:00 EST
      rules: [
        {
          dayOfWeek: 0,
          startTime: '01:00',
          endTime: '03:00',
          slotDurationMinutes: 30,
          bufferMinutes: 0,
        },
      ],
      overrides: [],
      bookings: [],
      now: new Date('2026-10-20T00:00:00.000Z'),
      minLeadMinutes: 0,
      maxAdvanceDays: 60,
    });

    // 01:00 and 01:30 use earlier EDT (-04:00) -> 05:00Z, 05:30Z.
    // 02:00 and 02:30 are EST (-05:00) -> 07:00Z, 07:30Z.
    expect(slots.map((s) => s.startTime)).toEqual([
      '2026-11-01T05:00:00.000Z',
      '2026-11-01T05:30:00.000Z',
      '2026-11-01T07:00:00.000Z',
      '2026-11-01T07:30:00.000Z',
    ]);
  });

  it('handles a doctor-local date spanning two UTC dates', () => {
    // Mon 2026-06-01 00:00 IST == Sun 2026-05-31 18:30Z.
    const dates = getDoctorLocalDatesInRange(
      new Date('2026-05-31T18:00:00.000Z'),
      new Date('2026-06-01T02:00:00.000Z'),
      'Asia/Kolkata',
    );
    expect(dates).toEqual(['2026-05-31', '2026-06-01']);

    const slots = generateAvailableSlots({
      doctorTimezone: 'Asia/Kolkata',
      rangeStart: new Date('2026-05-31T18:00:00.000Z'),
      rangeEnd: new Date('2026-06-01T02:00:00.000Z'),
      rules: [
        {
          dayOfWeek: 1, // Monday IST
          startTime: '00:00',
          endTime: '01:00',
          slotDurationMinutes: 30,
          bufferMinutes: 0,
        },
      ],
      overrides: [],
      bookings: [],
      now: new Date('2026-05-30T00:00:00.000Z'),
      minLeadMinutes: 0,
      maxAdvanceDays: 60,
    });

    expect(slots).toEqual([
      {
        startTime: '2026-05-31T18:30:00.000Z',
        endTime: '2026-05-31T19:00:00.000Z',
        doctorDate: '2026-06-01',
      },
      {
        startTime: '2026-05-31T19:00:00.000Z',
        endTime: '2026-05-31T19:30:00.000Z',
        doctorDate: '2026-06-01',
      },
    ]);
  });

  it('enforces min lead time and max advance horizon', () => {
    const now = new Date('2026-06-01T09:20:00.000Z');
    const slots = generateAvailableSlots({
      doctorTimezone: 'UTC',
      rangeStart: new Date('2026-06-01T00:00:00.000Z'),
      rangeEnd: new Date('2026-06-04T00:00:00.000Z'),
      rules: [
        {
          dayOfWeek: 1, // June 1
          startTime: '09:00',
          endTime: '11:00',
          slotDurationMinutes: 30,
          bufferMinutes: 0,
        },
        {
          dayOfWeek: 3, // June 3
          startTime: '09:00',
          endTime: '10:00',
          slotDurationMinutes: 30,
          bufferMinutes: 0,
        },
      ],
      overrides: [],
      bookings: [],
      now,
      minLeadMinutes: 15, // earliest allowed = 09:35Z -> skips 09:00 and 09:30
      maxAdvanceDays: 2, // latest allowed = 2026-06-03T09:20:00Z -> drops June 3 09:30Z
    });

    expect(slots.map((s) => s.startTime)).toEqual([
      '2026-06-01T10:00:00.000Z',
      '2026-06-01T10:30:00.000Z',
      '2026-06-03T09:00:00.000Z',
    ]);
  });

  it('handles Feb 29 leap day and year boundaries', () => {
    // 2028 is a leap year; 2028-02-29 is a Tuesday (dayOfWeek = 2).
    const leapSlots = generateAvailableSlots({
      doctorTimezone: 'UTC',
      rangeStart: new Date('2028-02-28T00:00:00.000Z'),
      rangeEnd: new Date('2028-03-01T00:00:00.000Z'),
      rules: [
        {
          dayOfWeek: 2,
          startTime: '10:00',
          endTime: '10:30',
          slotDurationMinutes: 30,
          bufferMinutes: 0,
        },
      ],
      overrides: [],
      bookings: [],
      now: new Date('2028-02-20T00:00:00.000Z'),
      minLeadMinutes: 0,
      maxAdvanceDays: 60,
    });
    expect(leapSlots).toEqual([
      {
        startTime: '2028-02-29T10:00:00.000Z',
        endTime: '2028-02-29T10:30:00.000Z',
        doctorDate: '2028-02-29',
      },
    ]);

    // Year boundary: 2026-12-31 (Thu=4) -> 2027-01-01 (Fri=5)
    const boundarySlots = generateAvailableSlots({
      doctorTimezone: 'UTC',
      rangeStart: new Date('2026-12-31T23:00:00.000Z'),
      rangeEnd: new Date('2027-01-01T01:00:00.000Z'),
      rules: [
        {
          dayOfWeek: 4,
          startTime: '23:30',
          endTime: '23:59',
          slotDurationMinutes: 25,
          bufferMinutes: 0,
        },
        {
          dayOfWeek: 5,
          startTime: '00:00',
          endTime: '00:30',
          slotDurationMinutes: 30,
          bufferMinutes: 0,
        },
      ],
      overrides: [],
      bookings: [],
      now: new Date('2026-12-20T00:00:00.000Z'),
      minLeadMinutes: 0,
      maxAdvanceDays: 60,
    });
    expect(boundarySlots.map((s) => s.doctorDate)).toEqual(['2026-12-31', '2027-01-01']);
  });

  it('windowsOverlap treats touching boundaries as non-overlapping', () => {
    expect(
      windowsOverlap({ startTime: '09:00', endTime: '12:00' }, { startTime: '12:00', endTime: '15:00' }),
    ).toBe(false);
    expect(
      windowsOverlap({ startTime: '09:00', endTime: '12:00' }, { startTime: '11:59', endTime: '15:00' }),
    ).toBe(true);
  });
});
