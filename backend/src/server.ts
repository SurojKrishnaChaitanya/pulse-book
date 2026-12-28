import { createServer } from 'node:http';
import { createApp } from './app.js';
import { connectMongo, disconnectMongo, pingMongo } from './config/db.js';
import { getEnv } from './config/env.js';
import { createLogger } from './config/logger.js';
import { connectRedis, createRedisClient, disconnectRedis, pingRedis } from './config/redis.js';

async function main(): Promise<void> {
  const env = getEnv();
  const logger = createLogger({ level: env.LOG_LEVEL, nodeEnv: env.NODE_ENV });

  const autoIndex = env.NODE_ENV === 'development';
  await connectMongo({ uri: env.MONGODB_URI, autoIndex, logger });

  const redis = createRedisClient(env.REDIS_URL, logger);
  await connectRedis(redis, logger);

  const app = createApp({
    env,
    logger,
    redis,
    checkMongo: pingMongo,
    checkRedis: () => pingRedis(redis),
  });

  const server = createServer(app);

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
      await new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) {
            reject(err);
            return;
          }
          resolve();
        });
      });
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
