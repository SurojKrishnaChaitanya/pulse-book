import { Queue, type ConnectionOptions, type RedisOptions } from 'bullmq';
import { createRedisKeys } from '../utils/redisKeys.js';

export const QUEUE_NAMES = {
  HOLD_EXPIRY: 'hold-expiry',
  REMINDERS: 'reminders',
  MAINTENANCE: 'maintenance',
} as const;

export const SWEEPER_SCHEDULER_ID = 'sweep';

export interface HoldExpiryJobData {
  bookingId: string;
}

export interface ReminderJobData {
  bookingId: string;
  kind: 't24h' | 't1h';
}

export interface MaintenanceJobData {
  triggeredBy: 'scheduler';
}

// BullMQ custom job IDs must not contain ':'.
export function holdExpireJobId(bookingId: string): string {
  return `hold-expire-${bookingId}`;
}

export function reminderJobId(kind: 't24h' | 't1h', bookingId: string): string {
  return `reminder-${kind}-${bookingId}`;
}

export function parseBullRedisOptions(redisUrl: string): RedisOptions {
  const parsed = new URL(redisUrl);
  const options: RedisOptions = {
    host: parsed.hostname || 'localhost',
    port: parsed.port ? Number(parsed.port) : 6379,
    // Required by BullMQ workers for blocking commands.
    maxRetriesPerRequest: null,
  };
  if (parsed.username) {
    options.username = decodeURIComponent(parsed.username);
  }
  if (parsed.password) {
    options.password = decodeURIComponent(parsed.password);
  }
  const dbPath = parsed.pathname.replace(/^\//, '');
  if (dbPath.length > 0) {
    const dbNum = Number(dbPath);
    if (Number.isInteger(dbNum) && dbNum >= 0) {
      options.db = dbNum;
    }
  }
  if (parsed.protocol === 'rediss:') {
    options.tls = {};
  }
  return options;
}

export interface AppQueues {
  holdExpiryQueue: Queue<HoldExpiryJobData>;
  remindersQueue: Queue<ReminderJobData>;
  maintenanceQueue: Queue<MaintenanceJobData>;
  connectionOptions: ConnectionOptions;
  prefix: string;
  close: () => Promise<void>;
}

export function createQueues(redisUrl: string, keyPrefix: string): AppQueues {
  const connectionOptions: ConnectionOptions = parseBullRedisOptions(redisUrl);
  const prefix = createRedisKeys(keyPrefix).bullPrefix();

  const holdExpiryQueue = new Queue<HoldExpiryJobData>(QUEUE_NAMES.HOLD_EXPIRY, {
    connection: connectionOptions,
    prefix,
  });
  const remindersQueue = new Queue<ReminderJobData>(QUEUE_NAMES.REMINDERS, {
    connection: connectionOptions,
    prefix,
  });
  const maintenanceQueue = new Queue<MaintenanceJobData>(QUEUE_NAMES.MAINTENANCE, {
    connection: connectionOptions,
    prefix,
  });

  const close = async () => {
    await Promise.all([
      holdExpiryQueue.close(),
      remindersQueue.close(),
      maintenanceQueue.close(),
    ]);
  };

  return {
    holdExpiryQueue,
    remindersQueue,
    maintenanceQueue,
    connectionOptions,
    prefix,
    close,
  };
}
