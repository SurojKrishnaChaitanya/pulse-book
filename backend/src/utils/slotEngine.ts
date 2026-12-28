import { DateTime } from 'luxon';
import type { BookingStatus, SlotItemDto, TimeWindowDto } from '../types/domain.js';

export interface SlotEngineRule extends TimeWindowDto {
  dayOfWeek: number; // 0 = Sunday .. 6 = Saturday
}

export interface SlotEngineOverride {
  date: string; // "YYYY-MM-DD" doctor-local
  isUnavailable: boolean;
  windows: TimeWindowDto[];
}

export interface SlotEngineBooking {
  startTime: Date;
  endTime: Date;
  status: BookingStatus;
  holdExpiresAt: Date;
}

export interface GenerateSlotsInput {
  doctorTimezone: string;
  rangeStart: Date; // inclusive UTC instant
  rangeEnd: Date; // exclusive UTC instant
  rules: SlotEngineRule[];
  overrides: SlotEngineOverride[];
  bookings: SlotEngineBooking[];
  now: Date;
  minLeadMinutes: number;
  maxAdvanceDays: number;
}

export function timeToMinutes(hhmm: string): number {
  const [hourStr, minuteStr] = hhmm.split(':');
  const hours = Number(hourStr);
  const minutes = Number(minuteStr);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) {
    throw new Error(`Invalid HH:mm time string: ${hhmm}`);
  }
  return hours * 60 + minutes;
}

export function windowsOverlap(
  a: { startTime: string; endTime: string },
  b: { startTime: string; endTime: string },
): boolean {
  const aStart = timeToMinutes(a.startTime);
  const aEnd = timeToMinutes(a.endTime);
  const bStart = timeToMinutes(b.startTime);
  const bEnd = timeToMinutes(b.endTime);
  return aStart < bEnd && aEnd > bStart;
}

export function getDoctorLocalDate(instant: Date, doctorTimezone: string): string {
  const isoDate = DateTime.fromJSDate(instant, { zone: doctorTimezone }).toISODate();
  if (!isoDate) {
    throw new Error(`Failed to compute doctor-local date in zone ${doctorTimezone}`);
  }
  return isoDate;
}

export function getDoctorLocalDatesInRange(
  rangeStart: Date,
  rangeEnd: Date,
  doctorTimezone: string,
): string[] {
  if (rangeEnd.getTime() <= rangeStart.getTime()) {
    return [];
  }
  const startLocal = DateTime.fromJSDate(rangeStart, { zone: doctorTimezone }).startOf('day');
  // rangeEnd is exclusive, so inspect the last millisecond inside the range.
  const endLocal = DateTime.fromJSDate(new Date(rangeEnd.getTime() - 1), {
    zone: doctorTimezone,
  }).startOf('day');

  const dates: string[] = [];
  let cursor = startLocal;
  while (cursor.toMillis() <= endLocal.toMillis()) {
    const iso = cursor.toISODate();
    if (iso) {
      dates.push(iso);
    }
    cursor = cursor.plus({ days: 1 });
  }
  return dates;
}

export function enumerateCalendarDates(startDate: string, endDate: string): string[] {
  const start = DateTime.fromISO(startDate, { zone: 'UTC' }).startOf('day');
  const end = DateTime.fromISO(endDate, { zone: 'UTC' }).startOf('day');
  if (!start.isValid || !end.isValid || end.toMillis() < start.toMillis()) {
    return [];
  }
  const dates: string[] = [];
  let cursor = start;
  while (cursor.toMillis() <= end.toMillis()) {
    const iso = cursor.toISODate();
    if (iso) {
      dates.push(iso);
    }
    cursor = cursor.plus({ days: 1 });
  }
  return dates;
}

export function getUtcSpanForDoctorDates(
  dates: readonly string[],
  doctorTimezone: string,
): { start: Date; end: Date } | null {
  if (dates.length === 0) {
    return null;
  }
  const sorted = [...dates].sort();
  const firstDate = sorted[0];
  const lastDate = sorted[sorted.length - 1];
  if (!firstDate || !lastDate) {
    return null;
  }
  const start = DateTime.fromISO(firstDate, { zone: doctorTimezone }).startOf('day').toUTC();
  const end = DateTime.fromISO(lastDate, { zone: doctorTimezone })
    .plus({ days: 1 })
    .startOf('day')
    .toUTC();
  if (!start.isValid || !end.isValid) {
    return null;
  }
  return { start: start.toJSDate(), end: end.toJSDate() };
}

function isBookingActive(booking: SlotEngineBooking, nowMs: number): boolean {
  if (booking.status === 'CONFIRMED') {
    return true;
  }
  if (booking.status === 'HELD') {
    return booking.holdExpiresAt.getTime() > nowMs;
  }
  return false;
}

export function generateAvailableSlots(input: GenerateSlotsInput): SlotItemDto[] {
  const {
    doctorTimezone,
    rangeStart,
    rangeEnd,
    rules,
    overrides,
    bookings,
    now,
    minLeadMinutes,
    maxAdvanceDays,
  } = input;

  const rangeStartMs = rangeStart.getTime();
  const rangeEndMs = rangeEnd.getTime();
  if (rangeEndMs <= rangeStartMs) {
    return [];
  }

  const nowMs = now.getTime();
  const minStartMs = nowMs + minLeadMinutes * 60_000;
  const maxStartMs = nowMs + maxAdvanceDays * 86_400_000;

  const overrideByDate = new Map<string, SlotEngineOverride>();
  for (const override of overrides) {
    overrideByDate.set(override.date, override);
  }

  const rulesByDay = new Map<number, SlotEngineRule[]>();
  for (const rule of rules) {
    const list = rulesByDay.get(rule.dayOfWeek) ?? [];
    list.push(rule);
    rulesByDay.set(rule.dayOfWeek, list);
  }

  const activeRanges = bookings
    .filter((b) => isBookingActive(b, nowMs))
    .map((b) => ({ startMs: b.startTime.getTime(), endMs: b.endTime.getTime() }));

  const doctorDates = getDoctorLocalDatesInRange(rangeStart, rangeEnd, doctorTimezone);
  const seenStarts = new Set<number>();
  const slots: { startMs: number; item: SlotItemDto }[] = [];

  for (const doctorDate of doctorDates) {
    const dayDt = DateTime.fromISO(doctorDate, { zone: doctorTimezone });
    if (!dayDt.isValid) {
      continue;
    }

    const override = overrideByDate.get(doctorDate);
    let windows: TimeWindowDto[];
    if (override) {
      if (override.isUnavailable) {
        continue;
      }
      windows = override.windows;
    } else {
      // Luxon weekday is 1 (Mon) .. 7 (Sun); schema uses 0 (Sun) .. 6 (Sat).
      const dayOfWeek = dayDt.weekday % 7;
      windows = rulesByDay.get(dayOfWeek) ?? [];
    }

    for (const window of windows) {
      const startMin = timeToMinutes(window.startTime);
      const endMin = timeToMinutes(window.endTime);
      const stepMin = window.slotDurationMinutes + window.bufferMinutes;
      if (endMin <= startMin || window.slotDurationMinutes <= 0 || stepMin <= 0) {
        continue;
      }

      for (
        let cursorMin = startMin;
        cursorMin + window.slotDurationMinutes <= endMin;
        cursorMin += stepMin
      ) {
        const hour = Math.floor(cursorMin / 60);
        const minute = cursorMin % 60;

        const localStart = DateTime.fromObject(
          { year: dayDt.year, month: dayDt.month, day: dayDt.day, hour, minute, second: 0, millisecond: 0 },
          { zone: doctorTimezone },
        );

        // Skip nonexistent DST spring-forward wall times where Luxon shifts the clock forward.
        if (
          !localStart.isValid ||
          localStart.year !== dayDt.year ||
          localStart.month !== dayDt.month ||
          localStart.day !== dayDt.day ||
          localStart.hour !== hour ||
          localStart.minute !== minute
        ) {
          continue;
        }

        // For ambiguous DST fall-back wall times, explicitly choose the earlier UTC offset.
        const possibleOffsets = localStart.getPossibleOffsets();
        const resolvedLocal =
          possibleOffsets.length > 1
            ? possibleOffsets.reduce((earliest, candidate) =>
                candidate.toMillis() < earliest.toMillis() ? candidate : earliest,
              )
            : localStart;

        const startUtc = resolvedLocal.toUTC();
        const endUtc = startUtc.plus({ minutes: window.slotDurationMinutes });
        const slotStartMs = startUtc.toMillis();
        const slotEndMs = endUtc.toMillis();

        if (seenStarts.has(slotStartMs)) {
          continue;
        }

        if (slotStartMs < rangeStartMs || slotStartMs >= rangeEndMs) {
          continue;
        }
        if (slotStartMs < minStartMs || slotStartMs > maxStartMs) {
          continue;
        }

        const overlapsBooking = activeRanges.some(
          (b) => b.startMs < slotEndMs && b.endMs > slotStartMs,
        );
        if (overlapsBooking) {
          continue;
        }

        seenStarts.add(slotStartMs);
        const startIso = startUtc.toISO({ suppressMilliseconds: false });
        const endIso = endUtc.toISO({ suppressMilliseconds: false });
        if (!startIso || !endIso) {
          continue;
        }

        slots.push({
          startMs: slotStartMs,
          item: {
            startTime: startIso,
            endTime: endIso,
            doctorDate,
          },
        });
      }
    }
  }

  slots.sort((a, b) => a.startMs - b.startMs);
  return slots.map((entry) => entry.item);
}
