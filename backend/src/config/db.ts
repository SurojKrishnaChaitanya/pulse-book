import mongoose from 'mongoose';
import type { AppLogger } from './logger.js';

export interface ConnectMongoOptions {
  uri: string;
  autoIndex: boolean;
  logger?: AppLogger;
  primaryWaitMs?: number;
}

export function configureMongoose(autoIndex: boolean): void {
  mongoose.set('strictQuery', true);
  mongoose.set('autoIndex', autoIndex);
}

export async function waitForWritablePrimary(timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;

  while (Date.now() < deadline) {
    try {
      const db = mongoose.connection.db;
      if (!db) {
        throw new Error('MongoDB connection db handle not initialized');
      }
      const hello = await db.admin().command({ hello: 1 });
      if (hello.isWritablePrimary === true && typeof hello.setName === 'string') {
        return;
      }
      if (typeof hello.setName !== 'string') {
        throw new Error(
          'MongoDB is not running as a replica set. Configure replSetName: rs0 and run rs.initiate().',
        );
      }
      lastError = new Error(
        `Replica set ${hello.setName} is not yet writable primary (isWritablePrimary=${String(hello.isWritablePrimary)})`,
      );
    } catch (err) {
      if (err instanceof Error && err.message.includes('not running as a replica set')) {
        throw err;
      }
      lastError = err;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  const detail = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(`Timed out waiting for MongoDB replica set primary: ${detail}`);
}

export async function connectMongo(options: ConnectMongoOptions): Promise<typeof mongoose> {
  configureMongoose(options.autoIndex);

  const conn = await mongoose.connect(options.uri, {
    serverSelectionTimeoutMS: 5000,
    autoIndex: options.autoIndex,
  });

  await waitForWritablePrimary(options.primaryWaitMs ?? 15000);
  options.logger?.info({ dbName: conn.connection.name }, 'Connected to MongoDB replica set primary');
  return conn;
}

export async function pingMongo(): Promise<boolean> {
  if (mongoose.connection.readyState !== mongoose.ConnectionStates.connected) {
    return false;
  }
  const db = mongoose.connection.db;
  if (!db) {
    return false;
  }
  try {
    const res = await db.admin().command({ ping: 1 });
    return res.ok === 1;
  } catch {
    return false;
  }
}

export async function disconnectMongo(): Promise<void> {
  if (mongoose.connection.readyState !== mongoose.ConnectionStates.disconnected) {
    await mongoose.disconnect();
  }
}
