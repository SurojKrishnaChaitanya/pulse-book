import type { Express } from 'express';
import type { Redis } from 'ioredis';
import mongoose from 'mongoose';
import { createApp } from '../../app.js';
import { connectMongo, disconnectMongo, pingMongo } from '../../config/db.js';
import { loadEnv, type AppEnv } from '../../config/env.js';
import { createLogger } from '../../config/logger.js';
import { connectRedis, createRedisClient, disconnectRedis, pingRedis } from '../../config/redis.js';
import type { AuditWriter } from '../../services/booking.service.js';
import type { SlotLockService } from '../../services/lock.service.js';
import type { EventPublisher } from '../../sockets/eventPublisher.js';
import { type Clock, systemClock } from '../../utils/clock.js';
import type { JobScheduler } from '../../workers/jobScheduler.js';
import { assertTestDatabaseName, resolveTestMongoUri } from './globalSetup.js';

export const TEST_REDIS_PREFIX = 'pb:test:';
export const TEST_ORIGIN = 'http://localhost:5173';

export interface TestEnvOverrides {
  HOLD_TTL_SECONDS?: string;
  CANCELLATION_WINDOW_MINUTES?: string;
  RATE_LIMIT_GLOBAL_MAX?: string;
  RATE_LIMIT_AUTH_MAX?: string;
  RATE_LIMIT_BOOKING_MAX?: string;
  RATE_LIMIT_WINDOW_MS?: string;
  JWT_ACCESS_TTL?: string;
  REFRESH_TOKEN_TTL_DAYS?: string;
  CORS_ORIGINS?: string;
  COOKIE_SECURE?: string;
}

export function buildTestEnv(overrides: TestEnvOverrides = {}): AppEnv {
  const mongoUri = resolveTestMongoUri();
  assertTestDatabaseName(mongoUri);

  return loadEnv({
    NODE_ENV: 'test',
    PORT: '4000',
    MONGODB_URI: mongoUri,
    REDIS_URL: process.env.TEST_REDIS_URL ?? process.env.REDIS_URL ?? 'redis://localhost:6379',
    REDIS_KEY_PREFIX: TEST_REDIS_PREFIX,
    JWT_ACCESS_SECRET:
      process.env.JWT_ACCESS_SECRET && process.env.JWT_ACCESS_SECRET.length >= 32
        ? process.env.JWT_ACCESS_SECRET
        : 'test-only-jwt-access-secret-key-at-least-32-chars',
    JWT_ACCESS_TTL: overrides.JWT_ACCESS_TTL ?? '15m',
    REFRESH_TOKEN_TTL_DAYS: overrides.REFRESH_TOKEN_TTL_DAYS ?? '7',
    COOKIE_SECURE: overrides.COOKIE_SECURE ?? 'false',
    CORS_ORIGINS: overrides.CORS_ORIGINS ?? TEST_ORIGIN,
    TRUST_PROXY: '0',
    LOG_LEVEL: 'silent',
    HOLD_TTL_SECONDS: overrides.HOLD_TTL_SECONDS ?? '300',
    CANCELLATION_WINDOW_MINUTES: overrides.CANCELLATION_WINDOW_MINUTES ?? '120',
    RATE_LIMIT_WINDOW_MS: overrides.RATE_LIMIT_WINDOW_MS ?? '60000',
    RATE_LIMIT_GLOBAL_MAX: overrides.RATE_LIMIT_GLOBAL_MAX ?? '1000',
    RATE_LIMIT_AUTH_MAX: overrides.RATE_LIMIT_AUTH_MAX ?? '100',
    RATE_LIMIT_BOOKING_MAX: overrides.RATE_LIMIT_BOOKING_MAX ?? '200',
  });
}

export interface TestContext {
  env: AppEnv;
  redis: Redis;
  app: Express;
  close: () => Promise<void>;
}

export async function createTestContext(
  options: {
    envOverrides?: TestEnvOverrides;
    clock?: Clock;
    checkMongo?: () => Promise<boolean>;
    checkRedis?: () => Promise<boolean>;
  } = {},
): Promise<TestContext> {
  const env = buildTestEnv(options.envOverrides);
  const logger = createLogger({ level: 'silent', nodeEnv: 'test' });

  await connectMongo({ uri: env.MONGODB_URI, autoIndex: false, logger, primaryWaitMs: 15000 });
  const connectedName = mongoose.connection.name;
  if (!connectedName.endsWith('_test')) {
    await disconnectMongo();
    throw new Error(`Safety abort: connected to non-test DB "${connectedName}"`);
  }

  const redis = createRedisClient(env.REDIS_URL, logger);
  await connectRedis(redis, logger);

  const app = createApp({
    env,
    logger,
    redis,
    checkMongo: options.checkMongo ?? pingMongo,
    checkRedis: options.checkRedis ?? (() => pingRedis(redis)),
    clock: options.clock ?? systemClock,
  });

  const close = async () => {
    await disconnectRedis(redis);
    await disconnectMongo();
  };

  return { env, redis, app, close };
}

export async function createEphemeralTestApp(options: {
  envOverrides?: TestEnvOverrides;
  clock?: Clock;
  checkMongo?: () => Promise<boolean>;
  checkRedis?: () => Promise<boolean>;
  lockService?: SlotLockService;
  eventPublisher?: EventPublisher;
  jobScheduler?: JobScheduler;
  auditWriter?: AuditWriter;
  skipRedisConnect?: boolean;
}): Promise<{ env: AppEnv; redis: Redis; app: Express; close: () => Promise<void> }> {
  const env = buildTestEnv(options.envOverrides);
  const logger = createLogger({ level: 'silent', nodeEnv: 'test' });
  const redis = createRedisClient(env.REDIS_URL, logger);
  if (!options.skipRedisConnect) {
    await connectRedis(redis, logger);
  }

  const app = createApp({
    env,
    logger,
    redis,
    checkMongo: options.checkMongo ?? pingMongo,
    checkRedis: options.checkRedis ?? (() => pingRedis(redis)),
    clock: options.clock ?? systemClock,
    ...(options.lockService !== undefined ? { lockService: options.lockService } : {}),
    ...(options.eventPublisher !== undefined ? { eventPublisher: options.eventPublisher } : {}),
    ...(options.jobScheduler !== undefined ? { jobScheduler: options.jobScheduler } : {}),
    ...(options.auditWriter !== undefined ? { auditWriter: options.auditWriter } : {}),
  });

  // Only closes the ephemeral Redis client so the shared suite MongoDB connection stays alive.
  const close = async () => {
    await disconnectRedis(redis);
  };

  return { env, redis, app, close };
}

export async function cleanDatabase(): Promise<void> {
  const db = mongoose.connection.db;
  if (!db) {
    throw new Error('MongoDB connection not initialized');
  }
  const dbName = mongoose.connection.name;
  if (!dbName.endsWith('_test')) {
    throw new Error(`Safety abort: refusing to clean non-test DB "${dbName}"`);
  }
  const collections = await db.collections();
  for (const collection of collections) {
    // Raw driver deleteMany bypasses AuditLog immutability Mongoose hooks in tests.
    await collection.deleteMany({});
  }
}

export async function cleanRedisPrefix(
  redis: Redis,
  prefix: string = TEST_REDIS_PREFIX,
): Promise<void> {
  if (!prefix.includes('test')) {
    throw new Error(`Safety abort: refusing to clean non-test Redis prefix "${prefix}"`);
  }
  let cursor = '0';
  do {
    const [nextCursor, keys] = await redis.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', '100');
    cursor = nextCursor;
    if (keys.length > 0) {
      await redis.del(...keys);
    }
  } while (cursor !== '0');
}
