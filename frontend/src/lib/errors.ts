import axios from 'axios';
import type { ApiErrorEnvelope, ErrorDetail } from '../types/api';

const ERROR_MESSAGES: Record<string, string> = {
  VALIDATION_ERROR: 'Please check the entered fields and try again.',
  IDEMPOTENCY_KEY_REQUIRED: 'Request was missing an idempotency key. Please retry.',
  INVALID_STATE_TRANSITION: 'This booking can no longer be updated in its current state.',
  HOLD_EXPIRED: 'Your hold expired before confirmation. Please pick another slot.',
  CANCELLATION_WINDOW_CLOSED: 'The cancellation window for this appointment has passed.',
  APPOINTMENT_NOT_ENDED: 'You can only close this appointment after its end time.',
  SLOT_NOT_BOOKABLE: 'That slot is no longer bookable. Please pick another time.',
  UNAUTHENTICATED: 'Please sign in to continue.',
  TOKEN_EXPIRED: 'Your session expired. Refreshing...',
  INVALID_CREDENTIALS: 'Incorrect email or password.',
  REFRESH_TOKEN_REUSED: 'Your session was invalidated for security. Please sign in again.',
  FORBIDDEN: 'You do not have permission to perform this action.',
  NOT_FOUND: 'The requested item could not be found.',
  DOCTOR_NOT_FOUND: 'This doctor is not available or has not been verified.',
  BOOKING_NOT_FOUND: 'This booking could not be found.',
  SLOT_LOCKED: 'Someone else is currently holding this time slot. Try another slot.',
  SLOT_UNAVAILABLE: 'That time slot was just taken. Please pick another time.',
  IDEMPOTENCY_IN_PROGRESS: 'Your previous request is still processing. Please wait a moment.',
  DUPLICATE_RESOURCE: 'This record already exists.',
  AVAILABILITY_OVERLAP: 'This availability rule overlaps with an existing window.',
  IDEMPOTENCY_KEY_REUSED: 'This request conflicted with a previous submission. Please retry.',
  RATE_LIMITED: 'Too many requests. Please wait a moment and try again.',
  SERVICE_UNAVAILABLE: 'The booking service is temporarily unavailable. Please try again.',
  INTERNAL_ERROR: 'Something went wrong on our end. Please try again.',
};

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details: ErrorDetail[];

  constructor(status: number, code: string, message: string, details: ErrorDetail[] = []) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function getFriendlyErrorMessage(code: string | undefined, fallback?: string): string {
  if (code && code in ERROR_MESSAGES) {
    const mapped = ERROR_MESSAGES[code];
    if (mapped) {
      return mapped;
    }
  }
  return fallback && fallback.trim().length > 0 ? fallback : 'An unexpected error occurred.';
}

export function toApiError(err: unknown): ApiError {
  if (err instanceof ApiError) {
    return err;
  }
  if (axios.isAxiosError(err)) {
    const status = err.response?.status ?? 0;
    const data = err.response?.data as Partial<ApiErrorEnvelope> | undefined;
    const code = data?.error?.code ?? (status === 0 ? 'SERVICE_UNAVAILABLE' : 'INTERNAL_ERROR');
    const serverMessage = data?.error?.message;
    const details = data?.error?.details ?? [];
    return new ApiError(status, code, getFriendlyErrorMessage(code, serverMessage), details);
  }
  if (err instanceof Error) {
    return new ApiError(0, 'INTERNAL_ERROR', err.message);
  }
  return new ApiError(0, 'INTERNAL_ERROR', 'An unexpected error occurred.');
}
