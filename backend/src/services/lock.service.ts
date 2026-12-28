import type { Redis } from 'ioredis';
import { createRedisKeys } from '../utils/redisKeys.js';

const COMPARE_AND_DELETE_LUA = `
if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end
return 0
`;

export interface SlotLockService {
  acquire(doctorId: string, startTimeIso: string, ownerId: string, ttlSeconds: number): Promise<boolean>;
  getOwner(doctorId: string, startTimeIso: string): Promise<string | null>;
  releaseIfOwner(doctorId: string, startTimeIso: string, ownerId: string): Promise<boolean>;
}

export function createRedisSlotLockService(redis: Redis, prefix: string): SlotLockService {
  const keys = createRedisKeys(prefix);

  return {
    async acquire(doctorId, startTimeIso, ownerId, ttlSeconds) {
      const key = keys.slotLock(doctorId, startTimeIso);
      const result = await redis.set(key, ownerId, 'EX', ttlSeconds, 'NX');
      return result === 'OK';
    },

    async getOwner(doctorId, startTimeIso) {
      const key = keys.slotLock(doctorId, startTimeIso);
      return redis.get(key);
    },

    async releaseIfOwner(doctorId, startTimeIso, ownerId) {
      const key = keys.slotLock(doctorId, startTimeIso);
      const deleted = await redis.eval(COMPARE_AND_DELETE_LUA, 1, key, ownerId);
      return deleted === 1;
    },
  };
}

// Used in tests to prove MongoDB correctness when the Redis lock optimization is bypassed.
export const bypassSlotLockService: SlotLockService = {
  acquire: () => Promise.resolve(true),
  getOwner: () => Promise.resolve(null),
  releaseIfOwner: () => Promise.resolve(true),
};
