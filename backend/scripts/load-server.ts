import { createServer } from 'node:http';
import mongoose from 'mongoose';
import { createApp } from '../src/app.js';
import { connectMongo, disconnectMongo, pingMongo } from '../src/config/db.js';
import { loadDotenvIfPresent, loadEnv } from '../src/config/env.js';
import { createLogger } from '../src/config/logger.js';
import { connectRedis, createRedisClient, disconnectRedis, pingRedis } from '../src/config/redis.js';
import { createBookingService } from '../src/services/booking.service.js';
import { createRedisSlotLockService } from '../src/services/lock.service.js';
import { noopEventPublisher } from '../src/sockets/eventPublisher.js';
import { systemClock } from '../src/utils/clock.js';
import { noopJobScheduler } from '../src/workers/jobScheduler.js';
import { assertLocalMongoUri, buildIsolatedLocalMongoUri } from './localGuard.js';

const LOAD_DB_NAME = 'pulsebook_load';
const LOAD_REDIS_PREFIX = 'pb:load:';
const LOAD_PORT = Number(process.env.LOAD_PORT ?? '4020');

async function main(): Promise<void> {
  loadDotenvIfPresent();
  const baseUri = process.env.MONGODB_URI ?? 'mongodb://localhost:27017/pulsebook?replicaSet=rs0';
  assertLocalMongoUri(baseUri);

  const env = loadEnv({
    NODE_ENV: 'test',
    PORT: String(LOAD_PORT),
    MONGODB_URI: buildIsolatedLocalMongoUri(baseUri, LOAD_DB_NAME),
    REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
    REDIS_KEY_PREFIX: LOAD_REDIS_PREFIX,
    JWT_ACCESS_SECRET:
      process.env.LOAD_JWT_ACCESS_SECRET ?? 'load-test-only-local-jwt-secret-min-32-chars',
    JWT_ACCESS_TTL: '15m',
    REFRESH_TOKEN_TTL_DAYS: '7',
    COOKIE_SECURE: 'false',
    CORS_ORIGINS: 'http://localhost:5173',
    TRUST_PROXY: '0',
    LOG_LEVEL: 'warn',
    HOLD_TTL_SECONDS: '300',
    CANCELLATION_WINDOW_MINUTES: '120',
    BOOKING_MIN_LEAD_MINUTES: '10',
    BOOKING_MAX_ADVANCE_DAYS: '60',
    // Raised strictly via load-test config; rate-limit middleware stays active.
    RATE_LIMIT_WINDOW_MS: '60000',
    RATE_LIMIT_GLOBAL_MAX: '5000',
    RATE_LIMIT_AUTH_MAX: '1000',
    RATE_LIMIT_BOOKING_MAX: '1000',
  });

  const logger = createLogger({ level: env.LOG_LEVEL, nodeEnv: 'test' });
  await connectMongo({ uri: env.MONGODB_URI, autoIndex: false, logger });
  if (mongoose.connection.name !== LOAD_DB_NAME) {
    throw new Error(`Expected "${LOAD_DB_NAME}", got "${mongoose.connection.name}"`);
  }

  const redis = createRedisClient(env.REDIS_URL, logger);
  await connectRedis(redis, logger);

  const lockService = createRedisSlotLockService(redis, LOAD_REDIS_PREFIX);
  const bookingService = createBookingService({
    env,
    clock: systemClock,
    logger,
    lockService,
    eventPublisher: noopEventPublisher,
    jobScheduler: noopJobScheduler,
  });

  const app = createApp({
    env,
    logger,
    redis,
    checkMongo: pingMongo,
    checkRedis: () => pingRedis(redis),
    clock: systemClock,
    lockService,
    eventPublisher: noopEventPublisher,
    jobScheduler: noopJobScheduler,
    bookingService,
  });

  const server = createServer(app);
  const shutdown = async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    await disconnectRedis(redis);
    await disconnectMongo();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  server.listen(LOAD_PORT, '127.0.0.1', () => {
    process.stdout.write(`Load-test server listening on http://127.0.0.1:${LOAD_PORT} (DB: ${LOAD_DB_NAME})\n`);
  });
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.stack ?? err.message : String(err);
  process.stderr.write(`load-server failed: ${message}\n`);
  process.exit(1);
});
