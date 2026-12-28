import type { ActorRole, BookingStatus } from '../types/domain.js';
import type { ErrorCode } from './AppError.js';

export const TERMINAL_BOOKING_STATUSES: readonly BookingStatus[] = [
  'EXPIRED',
  'CANCELLED',
  'COMPLETED',
  'NO_SHOW',
];

export interface TransitionContext {
  from: BookingStatus;
  to: BookingStatus;
  actorRole: ActorRole;
  isOwner: boolean; // PATIENT owns booking OR DOCTOR is assigned doctor
  nowMs: number;
  startTimeMs: number;
  endTimeMs: number;
  holdExpiresAtMs: number;
  cancellationWindowMinutes: number;
  cancellationReason?: string;
}

export type TransitionDecision =
  | { allowed: true }
  | { allowed: false; status: number; code: ErrorCode; message: string };

function deny(status: number, code: ErrorCode, message: string): TransitionDecision {
  return { allowed: false, status, code, message };
}

export function isTerminalStatus(status: BookingStatus): boolean {
  return TERMINAL_BOOKING_STATUSES.includes(status);
}

export function evaluateTransition(ctx: TransitionContext): TransitionDecision {
  const {
    from,
    to,
    actorRole,
    isOwner,
    nowMs,
    startTimeMs,
    endTimeMs,
    holdExpiresAtMs,
    cancellationWindowMinutes,
    cancellationReason,
  } = ctx;

  if (isTerminalStatus(from)) {
    return deny(
      400,
      'INVALID_STATE_TRANSITION',
      `Cannot transition booking from terminal status ${from} to ${to}.`,
    );
  }

  if (from === 'HELD' && to === 'CONFIRMED') {
    if (actorRole !== 'PATIENT' || !isOwner) {
      return deny(403, 'FORBIDDEN', 'Only the owning patient can confirm a held booking.');
    }
    if (nowMs >= holdExpiresAtMs) {
      return deny(400, 'HOLD_EXPIRED', 'This hold has expired. Please select a slot again.');
    }
    return { allowed: true };
  }

  if (from === 'HELD' && to === 'EXPIRED') {
    if (actorRole !== 'SYSTEM') {
      return deny(403, 'FORBIDDEN', 'Only the system can expire a held booking.');
    }
    if (nowMs < holdExpiresAtMs) {
      return deny(400, 'INVALID_STATE_TRANSITION', 'Hold has not reached its expiry time yet.');
    }
    return { allowed: true };
  }

  if (from === 'HELD' && to === 'CANCELLED') {
    if (actorRole === 'ADMIN') {
      return { allowed: true };
    }
    if ((actorRole === 'PATIENT' || actorRole === 'DOCTOR') && isOwner) {
      return { allowed: true };
    }
    return deny(403, 'FORBIDDEN', 'You do not have permission to cancel this booking.');
  }

  if (from === 'CONFIRMED' && to === 'CANCELLED') {
    if (actorRole === 'ADMIN') {
      if (!cancellationReason || cancellationReason.trim().length === 0) {
        return deny(
          400,
          'VALIDATION_ERROR',
          'A cancellation reason is required when an admin cancels a confirmed booking.',
        );
      }
      return { allowed: true };
    }
    if (actorRole === 'PATIENT') {
      if (!isOwner) {
        return deny(403, 'FORBIDDEN', 'Only the owning patient can cancel this booking.');
      }
      const windowMs = cancellationWindowMinutes * 60_000;
      if (startTimeMs - nowMs <= windowMs) {
        return deny(
          400,
          'CANCELLATION_WINDOW_CLOSED',
          `Bookings cannot be cancelled within ${cancellationWindowMinutes} minutes of start time.`,
        );
      }
      return { allowed: true };
    }
    if (actorRole === 'DOCTOR') {
      if (!isOwner) {
        return deny(403, 'FORBIDDEN', 'Only the assigned doctor can cancel this booking.');
      }
      if (nowMs >= startTimeMs) {
        return deny(
          400,
          'INVALID_STATE_TRANSITION',
          'A doctor cannot cancel a booking after its start time.',
        );
      }
      return { allowed: true };
    }
    return deny(403, 'FORBIDDEN', 'You do not have permission to cancel this booking.');
  }

  if (from === 'CONFIRMED' && (to === 'COMPLETED' || to === 'NO_SHOW')) {
    if (actorRole !== 'DOCTOR' || !isOwner) {
      return deny(403, 'FORBIDDEN', `Only the assigned doctor can mark a booking as ${to}.`);
    }
    if (nowMs < endTimeMs) {
      return deny(
        400,
        'APPOINTMENT_NOT_ENDED',
        'An appointment can only be closed after its end time has passed.',
      );
    }
    return { allowed: true };
  }

  return deny(400, 'INVALID_STATE_TRANSITION', `Cannot transition booking from ${from} to ${to}.`);
}
