import { DateTime } from 'luxon';

export const DAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

export function getBrowserTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return tz && tz.length > 0 ? tz : 'UTC';
  } catch {
    return 'UTC';
  }
}

export function formatInTimezone(
  utcIso: string,
  timezone: string,
  format = 'ccc, dd LLL yyyy, HH:mm',
): string {
  const dt = DateTime.fromISO(utcIso, { zone: 'UTC' }).setZone(timezone);
  if (!dt.isValid) {
    return utcIso;
  }
  return `${dt.toFormat(format)} ${dt.toFormat('ZZZZ')}`;
}

export function formatTimeOnly(utcIso: string, timezone: string): string {
  const dt = DateTime.fromISO(utcIso, { zone: 'UTC' }).setZone(timezone);
  if (!dt.isValid) {
    return utcIso;
  }
  return dt.toFormat('HH:mm');
}

export function formatShortDate(utcIso: string, timezone: string): string {
  const dt = DateTime.fromISO(utcIso, { zone: 'UTC' }).setZone(timezone);
  if (!dt.isValid) {
    return utcIso;
  }
  return dt.toFormat('ccc, dd LLL yyyy');
}

export function computeServerOffsetMs(serverTimeIso: string, clientNowMs = Date.now()): number {
  const serverMs = Date.parse(serverTimeIso);
  if (Number.isNaN(serverMs)) {
    return 0;
  }
  return serverMs - clientNowMs;
}

export function getRemainingMs(
  expiresAtIso: string,
  clientNowMs: number,
  serverOffsetMs = 0,
): number {
  const expiresMs = Date.parse(expiresAtIso);
  if (Number.isNaN(expiresMs)) {
    return 0;
  }
  const adjustedNow = clientNowMs + serverOffsetMs;
  return Math.max(0, expiresMs - adjustedNow);
}

export function formatCountdown(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function getLocalDayRangeUtc(
  localDate: string,
  timezone: string,
): { from: string; to: string } {
  const start = DateTime.fromISO(localDate, { zone: timezone }).startOf('day').toUTC();
  const end = start.plus({ days: 1 });
  return {
    from: start.toISO({ suppressMilliseconds: false }) ?? '',
    to: end.toISO({ suppressMilliseconds: false }) ?? '',
  };
}

export function getNextDaysLocalRangeUtc(
  timezone: string,
  days = 7,
): { from: string; to: string } {
  const start = DateTime.now().setZone(timezone).startOf('day').toUTC();
  const end = start.plus({ days });
  return {
    from: start.toISO({ suppressMilliseconds: false }) ?? '',
    to: end.toISO({ suppressMilliseconds: false }) ?? '',
  };
}
