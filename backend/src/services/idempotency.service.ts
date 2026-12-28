import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { AppEnv } from '../config/env.js';
import { AppError } from '../utils/AppError.js';
import { fingerprintRequest } from '../utils/idempotency.js';
import { createRedisKeys } from '../utils/redisKeys.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const SAVE_DONE_IF_OWNER_LUA = `
local raw = redis.call('get', KEYS[1])
if not raw then return 0 end
local decoded = cjson.decode(raw)
if decoded.owner == ARGV[1] then
  redis.call('set', KEYS[1], ARGV[2], 'EX', tonumber(ARGV[3]))
  return 1
end
return 0
`;

const DELETE_IF_OWNER_LUA = `
local raw = redis.call('get', KEYS[1])
if not raw then return 0 end
local decoded = cjson.decode(raw)
if decoded.owner == ARGV[1] then
  return redis.call('del', KEYS[1])
end
return 0
`;

interface StoredInFlight {
  state: 'IN_FLIGHT';
  hash: string;
  owner: string;
}

interface StoredDone {
  state: 'DONE';
  hash: string;
  owner: string;
  status: number;
  kind: 'success' | 'error';
  payload: unknown;
}

type StoredRecord = StoredInFlight | StoredDone;

export interface IdempotentResult<T> {
  status: number;
  data: T;
  replayed: boolean;
}

export interface IdempotencyService {
  execute<T>(args: {
    userId: string;
    method: string;
    routePattern: string;
    idempotencyKey: string | undefined;
    params: unknown;
    body: unknown;
    handler: () => Promise<{ status: number; data: T }>;
  }): Promise<IdempotentResult<T>>;
}

function mapRedisFailure(err: unknown): never {
  if (err instanceof AppError) {
    throw err;
  }
  throw new AppError(503, 'SERVICE_UNAVAILABLE', 'Idempotency store is unavailable.');
}

export function createIdempotencyService(redis: Redis, env: AppEnv): IdempotencyService {
  const keys = createRedisKeys(env.REDIS_KEY_PREFIX);

  async function safeRelease(key: string, owner: string): Promise<void> {
    try {
      await redis.eval(DELETE_IF_OWNER_LUA, 1, key, owner);
    } catch {
      // TTL will clean up the in-flight marker if Redis died mid-request.
    }
  }

  return {
    async execute<T>(args: {
      userId: string;
      method: string;
      routePattern: string;
      idempotencyKey: string | undefined;
      params: unknown;
      body: unknown;
      handler: () => Promise<{ status: number; data: T }>;
    }): Promise<IdempotentResult<T>> {
      const rawKey = args.idempotencyKey?.trim();
      if (!rawKey || !UUID_REGEX.test(rawKey)) {
        throw new AppError(
          400,
          'IDEMPOTENCY_KEY_REQUIRED',
          'A valid UUID Idempotency-Key header is required.',
        );
      }

      const hash = fingerprintRequest(args.params, args.body);
      const redisKey = keys.idempotency(args.userId, args.method, args.routePattern, rawKey);
      const owner = randomUUID();
      const inFlightRecord: StoredInFlight = { state: 'IN_FLIGHT', hash, owner };

      let acquired: 'OK' | null;
      try {
        acquired = await redis.set(
          redisKey,
          JSON.stringify(inFlightRecord),
          'EX',
          env.IDEMPOTENCY_LOCK_TTL_SECONDS,
          'NX',
        );
      } catch (err) {
        mapRedisFailure(err);
      }

      if (acquired !== 'OK') {
        let existingRaw: string | null;
        try {
          existingRaw = await redis.get(redisKey);
        } catch (err) {
          mapRedisFailure(err);
        }

        if (!existingRaw) {
          throw new AppError(
            409,
            'IDEMPOTENCY_IN_PROGRESS',
            'A request with this Idempotency-Key is currently in progress.',
          );
        }

        const existing = JSON.parse(existingRaw) as StoredRecord;
        if (existing.hash !== hash) {
          throw new AppError(
            422,
            'IDEMPOTENCY_KEY_REUSED',
            'Idempotency-Key was already used with a different request payload.',
          );
        }

        if (existing.state === 'IN_FLIGHT') {
          throw new AppError(
            409,
            'IDEMPOTENCY_IN_PROGRESS',
            'A request with this Idempotency-Key is currently in progress.',
          );
        }

        if (existing.kind === 'error') {
          const errPayload = existing.payload as {
            code: AppError['code'];
            message: string;
            details: AppError['details'];
          };
          throw new AppError(existing.status, errPayload.code, errPayload.message, errPayload.details);
        }

        return {
          status: existing.status,
          data: existing.payload as T,
          replayed: true,
        };
      }

      try {
        const result = await args.handler();
        const doneRecord: StoredDone = {
          state: 'DONE',
          hash,
          owner,
          status: result.status,
          kind: 'success',
          payload: result.data,
        };
        // Persist completed result BEFORE returning/sending the response.
        await redis.eval(
          SAVE_DONE_IF_OWNER_LUA,
          1,
          redisKey,
          owner,
          JSON.stringify(doneRecord),
          String(env.IDEMPOTENCY_TTL_SECONDS),
        );
        return {
          status: result.status,
          data: result.data,
          replayed: false,
        };
      } catch (err) {
        if (err instanceof AppError && err.status >= 400 && err.status < 500 && err.status !== 429) {
          const doneError: StoredDone = {
            state: 'DONE',
            hash,
            owner,
            status: err.status,
            kind: 'error',
            payload: { code: err.code, message: err.message, details: err.details },
          };
          try {
            await redis.eval(
              SAVE_DONE_IF_OWNER_LUA,
              1,
              redisKey,
              owner,
              JSON.stringify(doneError),
              String(env.IDEMPOTENCY_TTL_SECONDS),
            );
          } catch {
            await safeRelease(redisKey, owner);
          }
          throw err;
        }

        // 429, 5xx, or unknown errors must NOT be cached.
        await safeRelease(redisKey, owner);
        throw err;
      }
    },
  };
}
