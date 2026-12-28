import mongoose from 'mongoose';
import { connectMongo, disconnectMongo } from '../../config/db.js';
import { loadDotenvIfPresent } from '../../config/env.js';
// Register all models so globalSetup creates all indexes.
import '../../models/user.model.js';
import '../../models/refreshToken.model.js';
import '../../models/doctorProfile.model.js';
import '../../models/availabilityRule.model.js';
import '../../models/scheduleOverride.model.js';
import '../../models/booking.model.js';
import '../../models/auditLog.model.js';

export function resolveTestMongoUri(): string {
  loadDotenvIfPresent();
  const explicit = process.env.TEST_MONGODB_URI;
  if (explicit && explicit.length > 0) {
    return explicit;
  }
  const base = process.env.MONGODB_URI ?? 'mongodb://localhost:27017/pulsebook?replicaSet=rs0';
  const parsed = new URL(base);
  const currentDb = parsed.pathname.replace(/^\//, '');
  if (!currentDb.endsWith('_test')) {
    parsed.pathname = '/pulsebook_test';
  }
  return parsed.toString();
}

export function assertTestDatabaseName(uri: string): string {
  const parsed = new URL(uri);
  const dbName = parsed.pathname.replace(/^\//, '');
  if (!dbName || !dbName.endsWith('_test')) {
    throw new Error(
      `Refusing to run integration tests against non-test database "${dbName}". Database name must end with "_test".`,
    );
  }
  return dbName;
}

export default async function globalSetup(): Promise<void> {
  const uri = resolveTestMongoUri();
  const dbName = assertTestDatabaseName(uri);

  await connectMongo({ uri, autoIndex: false, primaryWaitMs: 15000 });
  try {
    const connectedName = mongoose.connection.name;
    if (connectedName !== dbName || !connectedName.endsWith('_test')) {
      throw new Error(`Connected to unexpected database "${connectedName}" (expected "${dbName}").`);
    }

    for (const modelName of mongoose.modelNames()) {
      const model = mongoose.model(modelName);
      await model.createIndexes();
    }
  } finally {
    await disconnectMongo();
  }
}
