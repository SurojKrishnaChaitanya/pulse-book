import mongoose from 'mongoose';
import { connectMongo, disconnectMongo } from '../src/config/db.js';
import { getEnv } from '../src/config/env.js';
import { createLogger } from '../src/config/logger.js';
// Import all models so Mongoose registers their schemas and indexes.
import '../src/models/user.model.js';
import '../src/models/refreshToken.model.js';
import '../src/models/doctorProfile.model.js';
import '../src/models/availabilityRule.model.js';
import '../src/models/scheduleOverride.model.js';
import '../src/models/booking.model.js';
import '../src/models/auditLog.model.js';

async function main(): Promise<void> {
  const env = getEnv();
  const logger = createLogger({ level: env.LOG_LEVEL, nodeEnv: env.NODE_ENV });

  await connectMongo({ uri: env.MONGODB_URI, autoIndex: false, logger });

  try {
    const modelNames = mongoose.modelNames();
    for (const modelName of modelNames) {
      const model = mongoose.model(modelName);
      await model.createIndexes();
      logger.info({ model: modelName }, 'Indexes synced');
    }
    logger.info({ models: modelNames }, 'All database indexes created successfully');
  } finally {
    await disconnectMongo();
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.stack ?? err.message : String(err);
  process.stderr.write(`db:indexes failed: ${message}\n`);
  process.exit(1);
});
