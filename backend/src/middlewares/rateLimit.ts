import type { RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import type { Redis } from 'ioredis';
import { RedisStore, type RedisReply } from 'rate-limit-redis';
import type { AppEnv } from '../config/env.js';
import { createRedisKeys } from '../utils/redisKeys.js';
import { sendError } from '../utils/apiResponse.js';

function createRedisStore(redis: Redis, prefix: string): RedisStore {
  return new RedisStore({
    prefix,
    sendCommand: (...args: string[]) => {
      const [command, ...rest] = args;
      if (!command) {
        return Promise.reject(new Error('Empty Redis command'));
      }
      return redis.call(command, ...rest) as Promise<RedisReply>;
    },
  });
}

function rateLimitHandler(): RequestHandler {
  return (req, res) => {
    sendError(
      res,
      429,
      'RATE_LIMITED',
      'Too many requests. Please try again later.',
      req.requestId,
    );
  };
}

export interface RateLimiters {
  global: RequestHandler;
  auth: RequestHandler;
  booking: RequestHandler;
}

export function createRateLimiters(redis: Redis, env: AppEnv): RateLimiters {
  const keys = createRedisKeys(env.REDIS_KEY_PREFIX);

  const global = rateLimit({
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    limit: env.RATE_LIMIT_GLOBAL_MAX,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    passOnStoreError: false,
    store: createRedisStore(redis, keys.rateLimit('global')),
    handler: rateLimitHandler(),
  });

  const auth = rateLimit({
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    limit: env.RATE_LIMIT_AUTH_MAX,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    passOnStoreError: false,
    store: createRedisStore(redis, keys.rateLimit('auth')),
    handler: rateLimitHandler(),
  });

  const booking = rateLimit({
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    limit: env.RATE_LIMIT_BOOKING_MAX,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    passOnStoreError: false,
    keyGenerator: (req) => req.user?.sub ?? ipKeyGenerator(req.ip ?? '127.0.0.1'),
    store: createRedisStore(redis, keys.rateLimit('booking')),
    handler: rateLimitHandler(),
  });

  return { global, auth, booking };
}
