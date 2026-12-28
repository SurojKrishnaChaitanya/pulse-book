import { connectMongo, disconnectMongo } from '../src/config/db.js';
import { getEnv } from '../src/config/env.js';
import { createLogger } from '../src/config/logger.js';
import { User } from '../src/models/user.model.js';
import { hashPassword } from '../src/utils/hash.js';
import { recordAudit } from '../src/services/audit.service.js';

async function main(): Promise<void> {
  const env = getEnv();
  const logger = createLogger({ level: env.LOG_LEVEL, nodeEnv: env.NODE_ENV });

  const email = env.SEED_ADMIN_EMAIL.trim().toLowerCase();
  const password = env.SEED_ADMIN_PASSWORD;

  if (!email) {
    throw new Error('SEED_ADMIN_EMAIL must be set.');
  }
  if (!password || password.length < 10) {
    throw new Error('SEED_ADMIN_PASSWORD must be set and at least 10 characters long.');
  }

  await connectMongo({ uri: env.MONGODB_URI, autoIndex: false, logger });

  try {
    const existing = await User.findOne({ email }).lean().exec();
    if (existing) {
      logger.info({ email, role: existing.role }, 'Admin user already exists; skipping seed');
      return;
    }

    const passwordHash = await hashPassword(password);
    const created = await User.create({
      email,
      passwordHash,
      fullName: 'PulseBook Admin',
      role: 'ADMIN',
      timezone: 'UTC',
      isActive: true,
    });

    await recordAudit({
      actorId: null,
      actorRole: 'SYSTEM',
      action: 'USER_REGISTERED',
      entityType: 'User',
      entityId: created._id,
      metadata: { role: 'ADMIN', seeded: true },
    });

    logger.info({ email, id: created._id.toString() }, 'Seeded admin user successfully');
  } finally {
    await disconnectMongo();
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.stack ?? err.message : String(err);
  process.stderr.write(`seed:admin failed: ${message}\n`);
  process.exit(1);
});
