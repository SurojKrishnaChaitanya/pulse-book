import { createServer } from 'node:http';
import mongoose from 'mongoose';
import { createApp } from '../src/app.js';
import { connectMongo, disconnectMongo, pingMongo } from '../src/config/db.js';
import { loadDotenvIfPresent, loadEnv } from '../src/config/env.js';
import { createLogger } from '../src/config/logger.js';
import { connectRedis, createRedisClient, disconnectRedis, pingRedis } from '../src/config/redis.js';
import '../src/models/auditLog.model.js';
import '../src/models/availabilityRule.model.js';
import '../src/models/booking.model.js';
import '../src/models/doctorProfile.model.js';
import '../src/models/refreshToken.model.js';
import '../src/models/scheduleOverride.model.js';
import { User } from '../src/models/user.model.js';
import { createBookingService } from '../src/services/booking.service.js';
import { createRedisSlotLockService } from '../src/services/lock.service.js';
import {
  createInMemoryEmailTransport,
  createNotificationService,
} from '../src/services/notification.service.js';
import { createSocketEventPublisher } from '../src/sockets/eventPublisher.js';
import { createSocketServer } from '../src/sockets/io.js';
import { systemClock } from '../src/utils/clock.js';
import { hashPassword } from '../src/utils/hash.js';
import { createHoldExpiryWorker } from '../src/workers/holdExpiry.worker.js';
import { createBullJobScheduler } from '../src/workers/jobScheduler.js';
import {
  createMaintenanceWorker,
  registerSweeperScheduler,
} from '../src/workers/maintenance.worker.js';
import { createQueues } from '../src/workers/queues.js';
import { createReminderWorker } from '../src/workers/reminder.worker.js';

const E2E_DB_NAME = 'pulsebook_e2e_test';
const E2E_REDIS_PREFIX = 'pb:e2e_test:';
const E2E_PORT = 4010;
const E2E_WEB_ORIGIN = 'http://localhost:5174';

function buildE2eMongoUri(): string {
  loadDotenvIfPresent();
  const base = process.env.MONGODB_URI ?? 'mongodb://localhost:27017/pulsebook?replicaSet=rs0';
  const parsed = new URL(base);
  parsed.pathname = `/${E2E_DB_NAME}`;
  return parsed.toString();
}

async function cleanRedisByPrefix(
  redis: ReturnType<typeof createRedisClient>,
  prefix: string,
): Promise<void> {
  let cursor = '0';
  do {
    const [nextCursor, keys] = await redis.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', '200');
    cursor = nextCursor;
    if (keys.length > 0) {
      await redis.del(...keys);
    }
  } while (cursor !== '0');
}

async function main(): Promise<void> {
  const mongoUri = buildE2eMongoUri();
  const env = loadEnv({
    NODE_ENV: 'test',
    PORT: String(E2E_PORT),
    MONGODB_URI: mongoUri,
    REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
    REDIS_KEY_PREFIX: E2E_REDIS_PREFIX,
    JWT_ACCESS_SECRET: 'e2e-test-only-jwt-access-secret-key-min-32-chars',
    JWT_ACCESS_TTL: '15m',
    REFRESH_TOKEN_TTL_DAYS: '7',
    COOKIE_SECURE: 'false',
    CORS_ORIGINS: E2E_WEB_ORIGIN,
    TRUST_PROXY: '0',
    LOG_LEVEL: 'warn',
    HOLD_TTL_SECONDS: '4',
    CANCELLATION_WINDOW_MINUTES: '120',
    BOOKING_MIN_LEAD_MINUTES: '1',
    BOOKING_MAX_ADVANCE_DAYS: '60',
    SWEEPER_INTERVAL_MS: '5000',
    RATE_LIMIT_WINDOW_MS: '60000',
    RATE_LIMIT_GLOBAL_MAX: '2000',
    RATE_LIMIT_AUTH_MAX: '500',
    RATE_LIMIT_BOOKING_MAX: '500',
  });

  const logger = createLogger({ level: env.LOG_LEVEL, nodeEnv: 'test' });
  await connectMongo({ uri: env.MONGODB_URI, autoIndex: false, logger });
  const dbName = mongoose.connection.name;
  if (dbName !== E2E_DB_NAME || !dbName.endsWith('_e2e_test')) {
    throw new Error(`Refusing to run E2E server against non-E2E database "${dbName}"`);
  }

  // Clean E2E database and create indexes fresh.
  const db = mongoose.connection.db;
  if (db) {
    const collections = await db.collections();
    for (const collection of collections) {
      await collection.deleteMany({});
    }
  }
  for (const modelName of mongoose.modelNames()) {
    await mongoose.model(modelName).createIndexes();
  }

  // Seed dedicated E2E admin account (no real secrets used).
  const adminEmail = process.env.E2E_ADMIN_EMAIL ?? 'admin@e2e.pulsebook.local';
  const adminPassword = process.env.E2E_ADMIN_PASSWORD ?? 'E2eAdminPass123!';
  await User.create({
    email: adminEmail,
    passwordHash: await hashPassword(adminPassword),
    fullName: 'E2E Admin',
    role: 'ADMIN',
    timezone: 'UTC',
    isActive: true,
  });

  const redis = createRedisClient(env.REDIS_URL, logger);
  await connectRedis(redis, logger);
  await cleanRedisByPrefix(redis, E2E_REDIS_PREFIX);

  const server = createServer();
  const socketHandle = await createSocketServer({ httpServer: server, env, logger });
  const eventPublisher = createSocketEventPublisher(socketHandle.io);

  const queues = createQueues(env.REDIS_URL, E2E_REDIS_PREFIX);
  const jobScheduler = createBullJobScheduler(queues, systemClock, logger);
  const lockService = createRedisSlotLockService(redis, E2E_REDIS_PREFIX);
  const bookingService = createBookingService({
    env,
    clock: systemClock,
    logger,
    lockService,
    eventPublisher,
    jobScheduler,
  });

  const emailTransport = createInMemoryEmailTransport();
  const notificationService = createNotificationService({ transport: emailTransport, logger });

  const holdExpiryWorker = createHoldExpiryWorker({
    queues,
    bookingService,
    clock: systemClock,
    logger,
  });
  const reminderWorker = createReminderWorker({
    queues,
    notificationService,
    clock: systemClock,
    logger,
  });
  const maintenanceWorker = createMaintenanceWorker({
    queues,
    bookingService,
    clock: systemClock,
    logger,
  });
  await registerSweeperScheduler(queues, env.SWEEPER_INTERVAL_MS, logger);

  const app = createApp({
    env,
    logger,
    redis,
    checkMongo: pingMongo,
    checkRedis: () => pingRedis(redis),
    clock: systemClock,
    lockService,
    eventPublisher,
    jobScheduler,
    bookingService,
  });
  server.on('request', app);

  const shutdown = async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    await socketHandle.close();
    await Promise.all([
      holdExpiryWorker.close(),
      reminderWorker.close(),
      maintenanceWorker.close(),
    ]);
    await queues.close();
    await disconnectRedis(redis);
    await disconnectMongo();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());

  server.listen(E2E_PORT, '127.0.0.1');
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.stack ?? err.message : String(err);
  process.stderr.write(`e2e-server failed: ${message}\n`);
  process.exit(1);
});
