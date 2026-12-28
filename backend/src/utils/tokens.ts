import jwt from 'jsonwebtoken';
import type { SignOptions } from 'jsonwebtoken';
import type { AccessTokenPayload, Role } from '../types/domain.js';
import { ROLES } from '../types/domain.js';
import { AppError } from './AppError.js';

const UNIT_SECONDS: Record<string, number> = {
  s: 1,
  m: 60,
  h: 3600,
  d: 86400,
};

export function parseDurationToSeconds(duration: string): number {
  const match = /^(\d+)([smhd])$/.exec(duration.trim());
  if (!match) {
    throw new Error(`Invalid duration format: ${duration}`);
  }
  const value = Number(match[1]);
  const unit = match[2];
  if (!unit || !(unit in UNIT_SECONDS) || !Number.isFinite(value) || value <= 0) {
    throw new Error(`Invalid duration value: ${duration}`);
  }
  const multiplier = UNIT_SECONDS[unit];
  if (multiplier === undefined) {
    throw new Error(`Unsupported duration unit: ${unit}`);
  }
  return value * multiplier;
}

export function signAccessToken(
  payload: { sub: string; role: Role },
  secret: string,
  expiresIn: string,
): string {
  const options: SignOptions = {
    algorithm: 'HS256',
    expiresIn: parseDurationToSeconds(expiresIn),
  };
  return jwt.sign({ sub: payload.sub, role: payload.role }, secret, options);
}

export function verifyAccessToken(token: string, secret: string): AccessTokenPayload {
  try {
    const decoded = jwt.verify(token, secret, {
      algorithms: ['HS256'],
    });
    if (typeof decoded !== 'object' || decoded === null) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Invalid authentication token.');
    }
    const sub = decoded.sub;
    const role = (decoded as Record<string, unknown>).role;
    if (typeof sub !== 'string' || sub.length === 0) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Invalid authentication token.');
    }
    if (typeof role !== 'string' || !(ROLES as readonly string[]).includes(role)) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Invalid authentication token.');
    }
    const result: AccessTokenPayload = {
      sub,
      role: role as Role,
    };
    if (typeof decoded.iat === 'number') {
      result.iat = decoded.iat;
    }
    if (typeof decoded.exp === 'number') {
      result.exp = decoded.exp;
    }
    return result;
  } catch (err) {
    if (err instanceof AppError) {
      throw err;
    }
    if (err instanceof jwt.TokenExpiredError) {
      throw new AppError(401, 'TOKEN_EXPIRED', 'Access token has expired.');
    }
    throw new AppError(401, 'UNAUTHENTICATED', 'Invalid authentication token.');
  }
}
