import jwt from 'jsonwebtoken';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { mapErrorToAppError } from '../../middlewares/errorHandler.js';
import { AppError } from '../../utils/AppError.js';

describe('AppError mapping', () => {
  it('passes through AppError unchanged', () => {
    const err = new AppError(409, 'SLOT_LOCKED', 'Locked');
    expect(mapErrorToAppError(err)).toBe(err);
  });

  it('maps ZodError to 400 VALIDATION_ERROR with field details', () => {
    const schema = z.object({ email: z.email() });
    const parsed = schema.safeParse({ email: 'not-an-email' });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      const mapped = mapErrorToAppError(parsed.error);
      expect(mapped.status).toBe(400);
      expect(mapped.code).toBe('VALIDATION_ERROR');
      expect(mapped.details[0]?.field).toBe('email');
    }
  });

  it('maps Mongo 11000 on uniq_user_email to 409 DUPLICATE_RESOURCE', () => {
    const mongoErr = {
      code: 11000,
      message: 'E11000 duplicate key error collection: db.users index: uniq_user_email',
      keyPattern: { email: 1 },
    };
    const mapped = mapErrorToAppError(mongoErr);
    expect(mapped.status).toBe(409);
    expect(mapped.code).toBe('DUPLICATE_RESOURCE');
  });

  it('maps Mongo 11000 on uniq_active_doctor_slot to 409 SLOT_UNAVAILABLE', () => {
    const mongoErr = {
      code: 11000,
      message: 'E11000 duplicate key error index: uniq_active_doctor_slot',
    };
    const mapped = mapErrorToAppError(mongoErr);
    expect(mapped.status).toBe(409);
    expect(mapped.code).toBe('SLOT_UNAVAILABLE');
  });

  it('maps JWT errors to 401', () => {
    const expired = mapErrorToAppError(new jwt.TokenExpiredError('jwt expired', new Date()));
    expect(expired.status).toBe(401);
    expect(expired.code).toBe('TOKEN_EXPIRED');

    const invalid = mapErrorToAppError(new jwt.JsonWebTokenError('invalid signature'));
    expect(invalid.status).toBe(401);
    expect(invalid.code).toBe('UNAUTHENTICATED');
  });

  it('maps Redis connection refusal to 503 SERVICE_UNAVAILABLE', () => {
    const err = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:6379'), {
      code: 'ECONNREFUSED',
    });
    const mapped = mapErrorToAppError(err);
    expect(mapped.status).toBe(503);
    expect(mapped.code).toBe('SERVICE_UNAVAILABLE');
  });

  it('maps unknown error to 500 INTERNAL_ERROR without leaking message', () => {
    const mapped = mapErrorToAppError(new Error('secret db password exploded'));
    expect(mapped.status).toBe(500);
    expect(mapped.code).toBe('INTERNAL_ERROR');
    expect(mapped.message).not.toContain('secret');
  });
});
