import mongoose, { Types } from 'mongoose';
import { connectMongo, disconnectMongo } from '../src/config/db.js';
import { loadDotenvIfPresent } from '../src/config/env.js';
import { createLogger } from '../src/config/logger.js';
import { AuditLog } from '../src/models/auditLog.model.js';
import { ACTIVE_STATUSES, Booking, type BookingStatus } from '../src/models/booking.model.js';
import { assertLocalMongoUri, buildIsolatedLocalMongoUri } from './localGuard.js';

const BENCH_DB_NAME = 'pulsebook_bench';
const TARGET_BOOKINGS = 100_000;
const TARGET_AUDIT_LOGS = 20_000;
const BATCH_SIZE = 5_000;
const MAX_RATIO = 1.5;

interface ExplainPlanNode {
  stage?: string;
  indexName?: string;
  inputStage?: ExplainPlanNode;
  inputStages?: ExplainPlanNode[];
}

interface ExplainOutput {
  queryPlanner?: {
    winningPlan?: ExplainPlanNode;
  };
  executionStats?: {
    nReturned: number;
    totalKeysExamined: number;
    totalDocsExamined: number;
    executionTimeMillis: number;
  };
}

function collectStages(node: ExplainPlanNode | undefined, out: string[] = []): string[] {
  if (!node) {
    return out;
  }
  if (node.stage) {
    out.push(node.stage);
  }
  if (node.inputStage) {
    collectStages(node.inputStage, out);
  }
  if (node.inputStages) {
    for (const child of node.inputStages) {
      collectStages(child, out);
    }
  }
  return out;
}

function findIndexName(node: ExplainPlanNode | undefined): string {
  if (!node) {
    return 'NONE';
  }
  if (node.indexName) {
    return node.indexName;
  }
  if (node.inputStage) {
    return findIndexName(node.inputStage);
  }
  if (node.inputStages) {
    for (const child of node.inputStages) {
      const found = findIndexName(child);
      if (found !== 'NONE') {
        return found;
      }
    }
  }
  return 'NONE';
}

interface QueryBenchmarkResult {
  name: string;
  indexUsed: string;
  hasCollscan: boolean;
  keysExamined: number;
  docsExamined: number;
  returned: number;
  ratio: number;
  timeMs: number;
  passed: boolean;
}

async function seedBenchData(): Promise<{ doctorId: Types.ObjectId; patientId: Types.ObjectId }> {
  const doctorIds = Array.from({ length: 10 }, () => new Types.ObjectId());
  const patientIds = Array.from({ length: 100 }, () => new Types.ObjectId());
  const primaryDoctor = doctorIds[0]!;
  const primaryPatient = patientIds[0]!;

  const db = mongoose.connection.db;
  if (!db) {
    throw new Error('MongoDB db handle not initialized');
  }

  const bookingColl = db.collection('bookings');
  const auditColl = db.collection('auditlogs');

  const reseed = process.argv.includes('--reseed');
  if (reseed) {
    await bookingColl.deleteMany({});
    await auditColl.deleteMany({});
  }

  const existingBookings = await bookingColl.countDocuments({});
  if (existingBookings >= TARGET_BOOKINGS) {
    const sample = await bookingColl.findOne<{ doctorId: Types.ObjectId; patientId: Types.ObjectId }>(
      {},
      { projection: { doctorId: 1, patientId: 1 } },
    );
    return {
      doctorId: sample?.doctorId ?? primaryDoctor,
      patientId: sample?.patientId ?? primaryPatient,
    };
  }

  await bookingColl.deleteMany({});
  await auditColl.deleteMany({});

  const baseMs = Date.now();
  const historicalStatuses: BookingStatus[] = ['COMPLETED', 'COMPLETED', 'CANCELLED', 'EXPIRED', 'NO_SHOW'];

  for (let offset = 0; offset < TARGET_BOOKINGS; offset += BATCH_SIZE) {
    const docs = [];
    for (let i = 0; i < BATCH_SIZE && offset + i < TARGET_BOOKINGS; i += 1) {
      const idx = offset + i;
      const doctorId = doctorIds[idx % doctorIds.length]!;
      const patientId = patientIds[idx % patientIds.length]!;
      const slotOffsetMin = Math.floor(idx / doctorIds.length) * 30;
      // Place most bookings in the past; place last 200 in the near future.
      const isFutureActive = idx >= TARGET_BOOKINGS - 150;
      const isOverdueHold = idx >= TARGET_BOOKINGS - 200 && idx < TARGET_BOOKINGS - 150;

      const startTime = isFutureActive
        ? new Date(baseMs + (idx - (TARGET_BOOKINGS - 150) + 1) * 30 * 60_000)
        : new Date(baseMs - (slotOffsetMin + 60) * 60_000);
      const endTime = new Date(startTime.getTime() + 30 * 60_000);
      const status: BookingStatus = isFutureActive
        ? 'CONFIRMED'
        : isOverdueHold
          ? 'HELD'
          : historicalStatuses[idx % historicalStatuses.length]!;
      const holdExpiresAt = isOverdueHold
        ? new Date(baseMs - 10 * 60_000)
        : new Date(startTime.getTime() - 5 * 60_000);

      docs.push({
        doctorId,
        patientId,
        startTime,
        endTime,
        status,
        holdExpiresAt,
        reminderJobIds: {},
        remindersSentAt: {},
        createdAt: new Date(startTime.getTime() - 60 * 60_000),
        updatedAt: new Date(startTime.getTime() - 30 * 60_000),
      });
    }
    await bookingColl.insertMany(docs, { ordered: false });
  }

  for (let offset = 0; offset < TARGET_AUDIT_LOGS; offset += BATCH_SIZE) {
    const logs = [];
    for (let i = 0; i < BATCH_SIZE && offset + i < TARGET_AUDIT_LOGS; i += 1) {
      const idx = offset + i;
      const createdAt = new Date(baseMs - idx * 10_000);
      logs.push({
        actorId: patientIds[idx % patientIds.length]!,
        actorRole: 'PATIENT',
        action: 'BOOKING_HELD',
        entityType: 'Booking',
        entityId: new Types.ObjectId(),
        toStatus: 'HELD',
        createdAt,
      });
    }
    await auditColl.insertMany(logs, { ordered: false });
  }

  return { doctorId: primaryDoctor, patientId: primaryPatient };
}

function evaluateExplain(name: string, raw: ExplainOutput): QueryBenchmarkResult {
  const plan = raw.queryPlanner?.winningPlan;
  const stats = raw.executionStats;
  if (!stats) {
    throw new Error(`Missing executionStats for "${name}"`);
  }
  const stages = collectStages(plan);
  const hasCollscan = stages.includes('COLLSCAN');
  const indexUsed = findIndexName(plan);
  const ratio =
    stats.nReturned > 0 ? stats.totalDocsExamined / stats.nReturned : stats.totalDocsExamined;
  const passed = !hasCollscan && ratio <= MAX_RATIO;

  return {
    name,
    indexUsed,
    hasCollscan,
    keysExamined: stats.totalKeysExamined,
    docsExamined: stats.totalDocsExamined,
    returned: stats.nReturned,
    ratio: Number(ratio.toFixed(2)),
    timeMs: stats.executionTimeMillis,
    passed,
  };
}

async function main(): Promise<void> {
  loadDotenvIfPresent();
  const baseUri = process.env.MONGODB_URI ?? 'mongodb://localhost:27017/pulsebook?replicaSet=rs0';
  assertLocalMongoUri(baseUri);

  const benchUri = buildIsolatedLocalMongoUri(baseUri, BENCH_DB_NAME);
  const logger = createLogger({ level: 'info', nodeEnv: 'development' });
  await connectMongo({ uri: benchUri, autoIndex: false, logger });

  if (mongoose.connection.name !== BENCH_DB_NAME) {
    throw new Error(`Safety abort: expected "${BENCH_DB_NAME}", got "${mongoose.connection.name}"`);
  }

  try {
    await Booking.createIndexes();
    await AuditLog.createIndexes();

    const { doctorId, patientId } = await seedBenchData();
    const now = new Date();
    const sevenDaysAhead = new Date(now.getTime() + 7 * 24 * 60 * 60_000);

    const q1 = (await Booking.find({
      doctorId,
      status: { $in: ACTIVE_STATUSES },
      startTime: { $gte: now, $lt: sevenDaysAhead },
    })
      .sort({ startTime: 1 })
      .explain('executionStats')) as ExplainOutput;

    const q2 = (await Booking.find({ patientId })
      .sort({ startTime: -1, _id: -1 })
      .limit(20)
      .explain('executionStats')) as ExplainOutput;

    const q3 = (await Booking.find({
      status: 'HELD',
      holdExpiresAt: { $lte: now },
    })
      .sort({ holdExpiresAt: 1 })
      .limit(100)
      .explain('executionStats')) as ExplainOutput;

    const q4 = (await AuditLog.find({})
      .sort({ createdAt: -1, _id: -1 })
      .limit(20)
      .explain('executionStats')) as ExplainOutput;

    const results = [
      evaluateExplain('Doctor active bookings in range', q1),
      evaluateExplain('Patient history page', q2),
      evaluateExplain('Overdue holds', q3),
      evaluateExplain('Admin audit log page', q4),
    ];

    logger.info(
      { database: BENCH_DB_NAME, bookings: TARGET_BOOKINGS, auditLogs: TARGET_AUDIT_LOGS, results },
      'bench:explain results',
    );

    const failed = results.filter((r) => !r.passed);
    if (failed.length > 0) {
      logger.error({ failed }, 'bench:explain FAILED threshold check (COLLSCAN or ratio > 1.5)');
      process.exitCode = 1;
    }
  } finally {
    await disconnectMongo();
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.stack ?? err.message : String(err);
  process.stderr.write(`bench:explain failed: ${message}\n`);
  process.exit(1);
});
