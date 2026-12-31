import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import mongoose from 'mongoose';
import { connectMongo, disconnectMongo } from '../src/config/db.js';
import { loadDotenvIfPresent } from '../src/config/env.js';
import { createLogger } from '../src/config/logger.js';
import { connectRedis, createRedisClient, disconnectRedis } from '../src/config/redis.js';
import '../src/models/auditLog.model.js';
import { AvailabilityRule, type DayOfWeek } from '../src/models/availabilityRule.model.js';
import '../src/models/booking.model.js';
import { DoctorProfile } from '../src/models/doctorProfile.model.js';
import '../src/models/refreshToken.model.js';
import '../src/models/scheduleOverride.model.js';
import { User } from '../src/models/user.model.js';
import { hashPassword } from '../src/utils/hash.js';
import { signAccessToken } from '../src/utils/tokens.js';
import { assertLocalMongoUri, buildIsolatedLocalMongoUri } from './localGuard.js';

const LOAD_DB_NAME = 'pulsebook_load';
const LOAD_REDIS_PREFIX = 'pb:load:';
const LOAD_API_URL = process.env.LOAD_BASE_URL ?? 'http://127.0.0.1:4020';
const PATIENT_COUNT = 100;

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
  loadDotenvIfPresent();
  const baseUri = process.env.MONGODB_URI ?? 'mongodb://localhost:27017/pulsebook?replicaSet=rs0';
  assertLocalMongoUri(baseUri);

  const loadUri = buildIsolatedLocalMongoUri(baseUri, LOAD_DB_NAME);
  const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
  const jwtSecret =
    process.env.LOAD_JWT_ACCESS_SECRET ?? 'load-test-only-local-jwt-secret-min-32-chars';

  const logger = createLogger({ level: 'info', nodeEnv: 'development' });
  await connectMongo({ uri: loadUri, autoIndex: false, logger });

  const dbName = mongoose.connection.name;
  if (dbName !== LOAD_DB_NAME) {
    throw new Error(`Safety abort: expected database "${LOAD_DB_NAME}", got "${dbName}"`);
  }

  const redis = createRedisClient(redisUrl, logger);
  await connectRedis(redis, logger);

  try {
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
    await cleanRedisByPrefix(redis, LOAD_REDIS_PREFIX);

    const sharedHash = await hashPassword('LoadTestPassword123!');
    const doctorUser = await User.create({
      email: 'doctor@load.pulsebook.local',
      passwordHash: sharedHash,
      fullName: 'Dr. Load Benchmark',
      role: 'DOCTOR',
      timezone: 'UTC',
      isActive: true,
    });

    await DoctorProfile.create({
      userId: doctorUser._id,
      timezone: 'UTC',
      specialty: 'Cardiology',
      bio: 'Verified load-test doctor',
      verificationStatus: 'VERIFIED',
      bookingSeq: 0,
    });

    // Daily 00:00-23:30 UTC availability so any future slot picked is valid.
    const daysOfWeek: DayOfWeek[] = [0, 1, 2, 3, 4, 5, 6];
    for (const dayOfWeek of daysOfWeek) {
      await AvailabilityRule.create({
        doctorId: doctorUser._id,
        dayOfWeek,
        startTime: '00:00',
        endTime: '23:30',
        slotDurationMinutes: 30,
        bufferMinutes: 0,
      });
    }

    const patientDocs = Array.from({ length: PATIENT_COUNT }, (_, idx) => ({
      email: `patient-${idx + 1}@load.pulsebook.local`,
      passwordHash: sharedHash,
      fullName: `Load Patient ${idx + 1}`,
      role: 'PATIENT' as const,
      timezone: 'UTC',
      isActive: true,
    }));
    const insertedPatients = await User.insertMany(patientDocs);

    const tokens = insertedPatients.map((patient) =>
      signAccessToken({ sub: patient._id.toString(), role: 'PATIENT' }, jwtSecret, '15m'),
    );

    // Pick a fresh bookable slot 5 days ahead at 09:00 UTC.
    const slotDate = new Date();
    slotDate.setUTCDate(slotDate.getUTCDate() + 5);
    slotDate.setUTCHours(9, 0, 0, 0);
    const startTime = slotDate.toISOString();

    const rangeFrom = new Date(slotDate.getTime() - 24 * 60 * 60_000);
    rangeFrom.setUTCHours(0, 0, 0, 0);
    const rangeTo = new Date(rangeFrom.getTime() + 7 * 24 * 60 * 60_000);

    const fixturesPath = resolve(import.meta.dirname, '../../load-tests/.data/fixtures.json');
    mkdirSync(dirname(fixturesPath), { recursive: true });
    writeFileSync(
      fixturesPath,
      JSON.stringify(
        {
          baseUrl: LOAD_API_URL,
          doctorId: doctorUser._id.toString(),
          startTime,
          from: rangeFrom.toISOString(),
          to: rangeTo.toISOString(),
          tokens,
        },
        null,
        2,
      ),
      'utf8',
    );

    // Never print access tokens or secrets.
    logger.info(
      {
        database: LOAD_DB_NAME,
        doctorId: doctorUser._id.toString(),
        startTime,
        patients: insertedPatients.length,
        fixturesPath,
      },
      'Load-test fixtures seeded successfully',
    );
  } finally {
    await disconnectRedis(redis);
    await disconnectMongo();
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.stack ?? err.message : String(err);
  process.stderr.write(`seed:load failed: ${message}\n`);
  process.exit(1);
});
