import { describe, expect, it } from 'vitest';
import { PLACEHOLDER_JWT_SECRET } from '../../config/constants.js';
import { loadEnv } from '../../config/env.js';

const validBase = {
  NODE_ENV: 'development',
  PORT: '4000',
  MONGODB_URI: 'mongodb://localhost:27017/pulsebook?replicaSet=rs0',
  REDIS_URL: 'redis://localhost:6379',
  REDIS_KEY_PREFIX: 'pb:dev:',
  JWT_ACCESS_SECRET: 'a-very-long-development-secret-key-123456',
  JWT_ACCESS_TTL: '15m',
  REFRESH_TOKEN_TTL_DAYS: '7',
  COOKIE_SECURE: 'false',
  CORS_ORIGINS: 'http://localhost:5173, https://app.example.com',
  TRUST_PROXY: '0',
  LOG_LEVEL: 'info',
};

describe('config/env', () => {
  it('parses valid development environment and splits CORS origins', () => {
    const env = loadEnv(validBase);
    expect(env.PORT).toBe(4000);
    expect(env.COOKIE_SECURE).toBe(false);
    expect(env.CORS_ORIGINS).toEqual(['http://localhost:5173', 'https://app.example.com']);
    expect(env.HOLD_TTL_SECONDS).toBe(300);
  });

  it('rejects missing MONGODB_URI', () => {
    expect(() => loadEnv({ ...validBase, MONGODB_URI: '' })).toThrow(/MONGODB_URI/);
  });

  it('rejects JWT_ACCESS_SECRET shorter than 32 characters', () => {
    expect(() => loadEnv({ ...validBase, JWT_ACCESS_SECRET: 'too-short' })).toThrow(
      /JWT_ACCESS_SECRET/,
    );
  });

  it('rejects wildcard CORS origin', () => {
    expect(() => loadEnv({ ...validBase, CORS_ORIGINS: '*' })).toThrow(/wildcard/);
  });

  it('rejects invalid duration format', () => {
    expect(() => loadEnv({ ...validBase, JWT_ACCESS_TTL: '15min' })).toThrow(/Duration/);
  });

  it('rejects COOKIE_SECURE=false in production', () => {
    expect(() =>
      loadEnv({
        ...validBase,
        NODE_ENV: 'production',
        COOKIE_SECURE: 'false',
      }),
    ).toThrow(/COOKIE_SECURE/);
  });

  it('rejects default placeholder secret in production', () => {
    expect(() =>
      loadEnv({
        ...validBase,
        NODE_ENV: 'production',
        COOKIE_SECURE: 'true',
        JWT_ACCESS_SECRET: PLACEHOLDER_JWT_SECRET,
      }),
    ).toThrow(/placeholder/);
  });

  it('accepts valid production config', () => {
    const env = loadEnv({
      ...validBase,
      NODE_ENV: 'production',
      COOKIE_SECURE: 'true',
    });
    expect(env.NODE_ENV).toBe('production');
    expect(env.COOKIE_SECURE).toBe(true);
  });
});
