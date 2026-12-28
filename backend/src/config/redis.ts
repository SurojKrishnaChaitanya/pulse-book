import { Redis } from 'ioredis';
import type { AppLogger } from './logger.js';

export function createRedisClient(redisUrl: string, logger?: AppLogger): Redis {
  // Never pass keyPrefix to ioredis (BullMQ rejects it). Use redisKeys.ts instead.
  const client = new Redis(redisUrl, {
    maxRetriesPerRequest: 2,
    enableReadyCheck: true,
    lazyConnect: true,
  });

  client.on('error', (err: Error) => {
    logger?.warn({ err: err.message }, 'Redis client error');
  });

  return client;
}

export async function connectRedis(client: Redis, logger?: AppLogger): Promise<void> {
  await client.connect();
  const pong: string = await client.ping();
  if (pong !== 'PONG') {
    throw new Error(`Unexpected Redis PING response: ${pong}`);
  }
  logger?.info('Connected to Redis');
}

export async function pingRedis(client: Redis): Promise<boolean> {
  try {
    const pong = await client.ping();
    return pong === 'PONG';
  } catch {
    return false;
  }
}

export async function disconnectRedis(client: Redis): Promise<void> {
  if (client.status === 'end') {
    return;
  }
  try {
    await client.quit();
  } catch {
    client.disconnect();
  }
}
