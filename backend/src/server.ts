import { createServer } from 'node:http';
import { createApp } from './app.js';
import { connectMongo, disconnectMongo, pingMongo } from './config/db.js';
import { getEnv } from './config/env.js';
import { createLogger } from './config/logger.js';
import { connectRedis, createRedisClient, disconnectRedis, pingRedis } from './config/redis.js';
import { createBookingService } from './services/booking.service.js';
import { createRedisSlotLockService } from './services/lock.service.js';
import {
  createNotificationService,
  createNodemailerTransport,
} from './services/notification.service.js';
import { createSocketEventPublisher } from './sockets/eventPublisher.js';
import { createSocketServer } from './sockets/io.js';
import { systemClock } from './utils/clock.js';
import { createHoldExpiryWorker } from './workers/holdExpiry.worker.js';
import { createBullJobScheduler } from './workers/jobScheduler.js';
import {
  createMaintenanceWorker,
  registerSweeperScheduler,
} from './workers/maintenance.worker.js';
import { createQueues } from './workers/queues.js';
import { createReminderWorker } from './workers/reminder.worker.js';

async function main(): Promise<void> {
  const env = getEnv();
  const logger = createLogger({ level: env.LOG_LEVEL, nodeEnv: env.NODE_ENV });

  const autoIndex = env.NODE_ENV === 'development';
  await connectMongo({ uri: env.MONGODB_URI, autoIndex, logger });

  const redis = createRedisClient(env.REDIS_URL, logger);
  await connectRedis(redis, logger);

  const server = createServer();
  const socketHandle = await createSocketServer({ httpServer: server, env, logger });
  const eventPublisher = createSocketEventPublisher(socketHandle.io);

  const queues = createQueues(env.REDIS_URL, env.REDIS_KEY_PREFIX);
  const jobScheduler = createBullJobScheduler(queues, systemClock, logger);
  const lockService = createRedisSlotLockService(redis, env.REDIS_KEY_PREFIX);

  const bookingService = createBookingService({
    env,
    clock: systemClock,
    logger,
    lockService,
    eventPublisher,
    jobScheduler,
  });

  const emailTransport = createNodemailerTransport(env, logger);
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

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info({ signal }, 'Graceful shutdown initiated');

    const forceTimer = setTimeout(() => {
      logger.error('Graceful shutdown timed out; exiting forcefully');
      process.exit(1);
    }, 10000);
    forceTimer.unref();

    try {
      // Shutdown order: HTTP -> sockets -> workers -> queues -> email -> Redis -> MongoDB.
      await new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) {
            reject(err);
            return;
          }
          resolve();
        });
      });
      await socketHandle.close();
      await Promise.all([
        holdExpiryWorker.close(),
        reminderWorker.close(),
        maintenanceWorker.close(),
      ]);
      await queues.close();
      await emailTransport.close?.();
      await disconnectRedis(redis);
      await disconnectMongo();
      clearTimeout(forceTimer);
      logger.info('Graceful shutdown completed');
      process.exit(0);
    } catch (err) {
      clearTimeout(forceTimer);
      logger.error({ err }, 'Error during graceful shutdown');
      process.exit(1);
    }
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  server.listen(env.PORT, () => {
    logger.info({ port: env.PORT, env: env.NODE_ENV }, 'PulseBook API server listening');
  });
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.stack ?? err.message : String(err);
  process.stderr.write(`Fatal startup error: ${message}\n`);
  process.exit(1);
});
