import type { ErrorRequestHandler } from 'express';
import jwt from 'jsonwebtoken';
import { ZodError } from 'zod';
import type { AppLogger } from '../config/logger.js';
import { sendError } from '../utils/apiResponse.js';
import { AppError, type ErrorDetail } from '../utils/AppError.js';

interface MongoDuplicateKeyError {
  code: number;
  keyPattern?: Record<string, unknown>;
  keyValue?: Record<string, unknown>;
  message: string;
}

function isMongoDuplicateKeyError(err: unknown): err is MongoDuplicateKeyError {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 11000
  );
}

function isRedisConnectionError(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  const msg = err.message.toLowerCase();
  const code = (err as { code?: unknown }).code;
  return (
    err.name === 'ReplyError' && msg.includes('loading')
      ? true
      : code === 'ECONNREFUSED' ||
        code === 'ENOTFOUND' ||
        code === 'ETIMEDOUT' ||
        msg.includes('connection is closed') ||
        msg.includes('max retries per request') ||
        msg.includes('redis') && msg.includes('unavailable')
  );
}

function isJsonSyntaxError(err: unknown): boolean {
  return err instanceof SyntaxError && 'status' in err && (err as { status?: unknown }).status === 400;
}

function mapMongoDuplicateError(err: MongoDuplicateKeyError): AppError {
  const msg = err.message;
  if (msg.includes('uniq_active_doctor_slot')) {
    return new AppError(409, 'SLOT_UNAVAILABLE', 'That time slot is no longer available.');
  }
  if (msg.includes('uniq_user_email') || (err.keyPattern && 'email' in err.keyPattern)) {
    return new AppError(409, 'DUPLICATE_RESOURCE', 'An account with this email already exists.');
  }
  if (msg.includes('uniq_doctor_user')) {
    return new AppError(409, 'DUPLICATE_RESOURCE', 'A doctor profile already exists for this user.');
  }
  if (msg.includes('uniq_doctor_day_start')) {
    return new AppError(
      409,
      'AVAILABILITY_OVERLAP',
      'An availability rule already starts at this day and time.',
    );
  }
  if (msg.includes('uniq_doctor_override_date')) {
    return new AppError(
      409,
      'DUPLICATE_RESOURCE',
      'A schedule override already exists for one or more of these dates.',
    );
  }
  return new AppError(409, 'DUPLICATE_RESOURCE', 'A resource with the same unique key already exists.');
}

function mapZodError(err: ZodError): AppError {
  const details: ErrorDetail[] = err.issues.map((issue) => ({
    ...(issue.path.length > 0 ? { field: issue.path.join('.') } : {}),
    message: issue.message,
  }));
  return new AppError(400, 'VALIDATION_ERROR', 'Request validation failed.', details);
}

export function mapErrorToAppError(err: unknown): AppError {
  if (err instanceof AppError) {
    return err;
  }
  if (err instanceof ZodError) {
    return mapZodError(err);
  }
  if (isMongoDuplicateKeyError(err)) {
    return mapMongoDuplicateError(err);
  }
  if (err instanceof jwt.TokenExpiredError) {
    return new AppError(401, 'TOKEN_EXPIRED', 'Access token has expired.');
  }
  if (err instanceof jwt.JsonWebTokenError) {
    return new AppError(401, 'UNAUTHENTICATED', 'Invalid authentication token.');
  }
  if (isJsonSyntaxError(err)) {
    return new AppError(400, 'VALIDATION_ERROR', 'Malformed JSON request body.');
  }
  if (isRedisConnectionError(err)) {
    return new AppError(503, 'SERVICE_UNAVAILABLE', 'Required backing service is unavailable.');
  }
  return new AppError(500, 'INTERNAL_ERROR', 'An unexpected error occurred.');
}

export function createErrorHandler(logger: AppLogger): ErrorRequestHandler {
  return (err, req, res, _next) => {
    const appError = mapErrorToAppError(err);
    const requestId = req.requestId ?? 'unknown';

    if (appError.status >= 500) {
      logger.error(
        {
          err: err instanceof Error ? { name: err.name, message: err.message, stack: err.stack } : err,
          code: appError.code,
          method: req.method,
          path: req.originalUrl,
        },
        'Unhandled request error',
      );
    }

    if (res.headersSent) {
      return;
    }

    sendError(res, appError.status, appError.code, appError.message, requestId, appError.details);
  };
}
