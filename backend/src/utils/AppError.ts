export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'IDEMPOTENCY_KEY_REQUIRED'
  | 'INVALID_STATE_TRANSITION'
  | 'HOLD_EXPIRED'
  | 'CANCELLATION_WINDOW_CLOSED'
  | 'APPOINTMENT_NOT_ENDED'
  | 'SLOT_NOT_BOOKABLE'
  | 'UNAUTHENTICATED'
  | 'TOKEN_EXPIRED'
  | 'INVALID_CREDENTIALS'
  | 'REFRESH_TOKEN_REUSED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'DOCTOR_NOT_FOUND'
  | 'BOOKING_NOT_FOUND'
  | 'SLOT_LOCKED'
  | 'SLOT_UNAVAILABLE'
  | 'IDEMPOTENCY_IN_PROGRESS'
  | 'DUPLICATE_RESOURCE'
  | 'AVAILABILITY_OVERLAP'
  | 'IDEMPOTENCY_KEY_REUSED'
  | 'RATE_LIMITED'
  | 'INTERNAL_ERROR'
  | 'SERVICE_UNAVAILABLE';

export interface ErrorDetail {
  field?: string;
  message: string;
}

export class AppError extends Error {
  public readonly status: number;
  public readonly code: ErrorCode;
  public readonly details: ErrorDetail[];
  public readonly isOperational = true;

  constructor(status: number, code: ErrorCode, message: string, details: ErrorDetail[] = []) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
    Error.captureStackTrace(this, AppError);
  }
}
