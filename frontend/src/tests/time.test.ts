import { describe, expect, it } from 'vitest';
import {
  computeServerOffsetMs,
  formatCountdown,
  formatInTimezone,
  formatTimeOnly,
  getRemainingMs,
} from '../lib/time';

describe('lib/time', () => {
  it('converts Asia/Kolkata 09:00 IST (03:30Z) to America/New_York correctly', () => {
    // 2026-06-01 is EDT (-04:00), so 03:30Z == 23:30 EDT on 2026-05-31.
    const ist = formatInTimezone('2026-06-01T03:30:00.000Z', 'Asia/Kolkata');
    const ny = formatInTimezone('2026-06-01T03:30:00.000Z', 'America/New_York');
    expect(ist).toContain('09:00');
    expect(ny).toContain('23:30');
    expect(formatTimeOnly('2026-06-01T03:30:00.000Z', 'America/New_York')).toBe('23:30');
  });

  it('computes server offset and adjusts remaining countdown milliseconds', () => {
    const clientNow = Date.parse('2026-06-01T10:00:00.000Z');
    const serverNow = '2026-06-01T10:01:00.000Z'; // server is 60s ahead of client
    const offset = computeServerOffsetMs(serverNow, clientNow);
    expect(offset).toBe(60_000);

    const remaining = getRemainingMs('2026-06-01T10:03:00.000Z', clientNow, offset);
    expect(remaining).toBe(120_000);
    expect(formatCountdown(remaining)).toBe('02:00');
  });

  it('clamps expired countdowns to 00:00', () => {
    expect(getRemainingMs('2026-06-01T09:00:00.000Z', Date.parse('2026-06-01T10:00:00.000Z'))).toBe(
      0,
    );
    expect(formatCountdown(0)).toBe('00:00');
    expect(formatCountdown(500)).toBe('00:01');
  });
});
