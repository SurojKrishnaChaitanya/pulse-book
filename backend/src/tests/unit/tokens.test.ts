import jwt from 'jsonwebtoken';
import { describe, expect, it } from 'vitest';
import { AppError } from '../../utils/AppError.js';
import {
  parseDurationToSeconds,
  signAccessToken,
  verifyAccessToken,
} from '../../utils/tokens.js';

const SECRET = 'unit-test-secret-that-is-at-least-32-chars-long';

describe('utils/tokens', () => {
  it('parses valid duration strings', () => {
    expect(parseDurationToSeconds('15m')).toBe(900);
    expect(parseDurationToSeconds('2h')).toBe(7200);
    expect(parseDurationToSeconds('7d')).toBe(604800);
    expect(parseDurationToSeconds('30s')).toBe(30);
  });

  it('rejects invalid duration strings', () => {
    expect(() => parseDurationToSeconds('0m')).toThrow();
    expect(() => parseDurationToSeconds('15w')).toThrow();
  });

  it('signs and verifies a valid HS256 access token', () => {
    const token = signAccessToken({ sub: 'user-123', role: 'PATIENT' }, SECRET, '15m');
    const payload = verifyAccessToken(token, SECRET);
    expect(payload.sub).toBe('user-123');
    expect(payload.role).toBe('PATIENT');
    expect(typeof payload.exp).toBe('number');
  });

  it('throws TOKEN_EXPIRED for an expired token', () => {
    const expired = jwt.sign({ sub: 'user-123', role: 'PATIENT' }, SECRET, {
      algorithm: 'HS256',
      expiresIn: -10,
    });
    expect(() => verifyAccessToken(expired, SECRET)).toThrowError(AppError);
    try {
      verifyAccessToken(expired, SECRET);
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).status).toBe(401);
      expect((err as AppError).code).toBe('TOKEN_EXPIRED');
    }
  });

  it('throws UNAUTHENTICATED when signed with wrong secret', () => {
    const token = signAccessToken({ sub: 'user-123', role: 'PATIENT' }, SECRET, '15m');
    try {
      verifyAccessToken(token, 'a-completely-different-secret-32-chars-long');
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).status).toBe(401);
      expect((err as AppError).code).toBe('UNAUTHENTICATED');
    }
  });

  it('rejects tokens with invalid role claim', () => {
    const bad = jwt.sign({ sub: 'user-123', role: 'SUPERUSER' }, SECRET, {
      algorithm: 'HS256',
      expiresIn: 60,
    });
    try {
      verifyAccessToken(bad, SECRET);
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      expect((err as AppError).code).toBe('UNAUTHENTICATED');
    }
  });
});
