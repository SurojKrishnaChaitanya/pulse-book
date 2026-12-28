import { describe, expect, it } from 'vitest';
import type { ActorRole, BookingStatus } from '../../types/domain.js';
import { evaluateTransition, isTerminalStatus } from '../../utils/bookingStateMachine.js';

const START = Date.parse('2026-06-01T10:00:00.000Z');
const END = Date.parse('2026-06-01T10:30:00.000Z');
const HOLD_EXP = Date.parse('2026-06-01T07:05:00.000Z');
const WINDOW_MIN = 120;

function check(overrides: {
  from: BookingStatus;
  to: BookingStatus;
  actorRole: ActorRole;
  isOwner?: boolean;
  nowMs?: number;
  cancellationReason?: string;
}) {
  return evaluateTransition({
    from: overrides.from,
    to: overrides.to,
    actorRole: overrides.actorRole,
    isOwner: overrides.isOwner ?? true,
    nowMs: overrides.nowMs ?? Date.parse('2026-06-01T07:00:00.000Z'),
    startTimeMs: START,
    endTimeMs: END,
    holdExpiresAtMs: HOLD_EXP,
    cancellationWindowMinutes: WINDOW_MIN,
    ...(overrides.cancellationReason !== undefined
      ? { cancellationReason: overrides.cancellationReason }
      : {}),
  });
}

describe('utils/bookingStateMachine', () => {
  it('identifies terminal statuses', () => {
    expect(isTerminalStatus('HELD')).toBe(false);
    expect(isTerminalStatus('CONFIRMED')).toBe(false);
    expect(isTerminalStatus('EXPIRED')).toBe(true);
    expect(isTerminalStatus('CANCELLED')).toBe(true);
    expect(isTerminalStatus('COMPLETED')).toBe(true);
    expect(isTerminalStatus('NO_SHOW')).toBe(true);
  });

  it('rejects all transitions out of terminal statuses', () => {
    const terminals: BookingStatus[] = ['EXPIRED', 'CANCELLED', 'COMPLETED', 'NO_SHOW'];
    const targets: BookingStatus[] = [
      'HELD',
      'CONFIRMED',
      'EXPIRED',
      'CANCELLED',
      'COMPLETED',
      'NO_SHOW',
    ];
    for (const from of terminals) {
      for (const to of targets) {
        const res = check({ from, to, actorRole: 'ADMIN' });
        expect(res.allowed).toBe(false);
        if (!res.allowed) {
          expect(res.status).toBe(400);
          expect(res.code).toBe('INVALID_STATE_TRANSITION');
        }
      }
    }
  });

  it('handles HELD -> CONFIRMED rules and expiry boundary', () => {
    expect(check({ from: 'HELD', to: 'CONFIRMED', actorRole: 'PATIENT', nowMs: HOLD_EXP - 1 })).toEqual({
      allowed: true,
    });

    const atBoundary = check({ from: 'HELD', to: 'CONFIRMED', actorRole: 'PATIENT', nowMs: HOLD_EXP });
    expect(atBoundary).toMatchObject({ allowed: false, status: 400, code: 'HOLD_EXPIRED' });

    const otherPatient = check({ from: 'HELD', to: 'CONFIRMED', actorRole: 'PATIENT', isOwner: false });
    expect(otherPatient).toMatchObject({ allowed: false, status: 403, code: 'FORBIDDEN' });

    expect(check({ from: 'HELD', to: 'CONFIRMED', actorRole: 'DOCTOR' })).toMatchObject({
      allowed: false,
      status: 403,
    });
    expect(check({ from: 'HELD', to: 'CONFIRMED', actorRole: 'ADMIN' })).toMatchObject({
      allowed: false,
      status: 403,
    });
  });

  it('handles HELD -> EXPIRED boundary (mutually exclusive with confirm)', () => {
    expect(check({ from: 'HELD', to: 'EXPIRED', actorRole: 'SYSTEM', nowMs: HOLD_EXP - 1 })).toMatchObject({
      allowed: false,
      status: 400,
      code: 'INVALID_STATE_TRANSITION',
    });
    expect(check({ from: 'HELD', to: 'EXPIRED', actorRole: 'SYSTEM', nowMs: HOLD_EXP })).toEqual({
      allowed: true,
    });
    expect(check({ from: 'HELD', to: 'EXPIRED', actorRole: 'PATIENT', nowMs: HOLD_EXP })).toMatchObject({
      allowed: false,
      status: 403,
    });
  });

  it('handles HELD -> CANCELLED by owner patient, assigned doctor, or admin', () => {
    expect(check({ from: 'HELD', to: 'CANCELLED', actorRole: 'PATIENT', isOwner: true })).toEqual({
      allowed: true,
    });
    expect(check({ from: 'HELD', to: 'CANCELLED', actorRole: 'DOCTOR', isOwner: true })).toEqual({
      allowed: true,
    });
    expect(check({ from: 'HELD', to: 'CANCELLED', actorRole: 'ADMIN', isOwner: false })).toEqual({
      allowed: true,
    });
    expect(check({ from: 'HELD', to: 'CANCELLED', actorRole: 'PATIENT', isOwner: false })).toMatchObject({
      allowed: false,
      status: 403,
    });
    expect(check({ from: 'HELD', to: 'CANCELLED', actorRole: 'DOCTOR', isOwner: false })).toMatchObject({
      allowed: false,
      status: 403,
    });
  });

  it('enforces CONFIRMED -> CANCELLED window boundaries for patient, doctor, and admin', () => {
    const windowMs = WINDOW_MIN * 60_000;
    // Exactly 120 minutes before start -> closed (must be strictly greater than window).
    expect(
      check({ from: 'CONFIRMED', to: 'CANCELLED', actorRole: 'PATIENT', nowMs: START - windowMs }),
    ).toMatchObject({ allowed: false, status: 400, code: 'CANCELLATION_WINDOW_CLOSED' });

    // 1 ms before boundary -> allowed.
    expect(
      check({ from: 'CONFIRMED', to: 'CANCELLED', actorRole: 'PATIENT', nowMs: START - windowMs - 1 }),
    ).toEqual({ allowed: true });

    // Doctor can cancel strictly before startTime.
    expect(
      check({ from: 'CONFIRMED', to: 'CANCELLED', actorRole: 'DOCTOR', nowMs: START - 1 }),
    ).toEqual({ allowed: true });
    expect(
      check({ from: 'CONFIRMED', to: 'CANCELLED', actorRole: 'DOCTOR', nowMs: START }),
    ).toMatchObject({ allowed: false, status: 400, code: 'INVALID_STATE_TRANSITION' });

    // Admin can override anytime, but reason is required.
    expect(
      check({ from: 'CONFIRMED', to: 'CANCELLED', actorRole: 'ADMIN', nowMs: END + 1000 }),
    ).toMatchObject({ allowed: false, status: 400, code: 'VALIDATION_ERROR' });
    expect(
      check({
        from: 'CONFIRMED',
        to: 'CANCELLED',
        actorRole: 'ADMIN',
        nowMs: END + 1000,
        cancellationReason: 'Clinic emergency',
      }),
    ).toEqual({ allowed: true });
  });

  it('enforces CONFIRMED -> COMPLETED / NO_SHOW rules', () => {
    for (const target of ['COMPLETED', 'NO_SHOW'] as const) {
      expect(check({ from: 'CONFIRMED', to: target, actorRole: 'DOCTOR', nowMs: END - 1 })).toMatchObject({
        allowed: false,
        status: 400,
        code: 'APPOINTMENT_NOT_ENDED',
      });
      expect(check({ from: 'CONFIRMED', to: target, actorRole: 'DOCTOR', nowMs: END })).toEqual({
        allowed: true,
      });
      expect(
        check({ from: 'CONFIRMED', to: target, actorRole: 'DOCTOR', isOwner: false, nowMs: END }),
      ).toMatchObject({ allowed: false, status: 403 });
      expect(check({ from: 'CONFIRMED', to: target, actorRole: 'PATIENT', nowMs: END })).toMatchObject({
        allowed: false,
        status: 403,
      });
    }
  });
});
