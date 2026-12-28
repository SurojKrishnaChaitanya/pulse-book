import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditLog } from '../../models/auditLog.model.js';
import { User } from '../../models/user.model.js';
import type { ErrorEnvelope, SuccessEnvelope } from '../../utils/apiResponse.js';
import {
  cleanDatabase,
  cleanRedisPrefix,
  createEphemeralTestApp,
  createTestContext,
  type TestContext,
} from '../setup/testContext.js';

interface ReadyData {
  status: string;
  dependencies: { mongo: string; redis: string };
}

describe('health, readiness, and replica set transactions', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestContext();
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    await cleanDatabase();
    await cleanRedisPrefix(ctx.redis);
  });

  it('GET /health returns 200 and echoes a valid x-request-id', async () => {
    const reqId = '11111111-2222-4333-8444-555555555555';
    const res = await request(ctx.app).get('/health').set('x-request-id', reqId);

    expect(res.status).toBe(200);
    expect(res.headers['x-request-id']).toBe(reqId);
    expect(res.body).toEqual({
      success: true,
      data: { status: 'ok' },
      meta: { requestId: reqId },
    });
  });

  it('GET /health generates a UUID x-request-id when missing or invalid', async () => {
    const res = await request(ctx.app).get('/health').set('x-request-id', 'not-a-uuid');

    expect(res.status).toBe(200);
    expect(res.headers['x-request-id']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
  });

  it('GET /ready returns 200 when MongoDB and Redis are both up', async () => {
    const res = await request(ctx.app).get('/ready');
    const body = res.body as SuccessEnvelope<ReadyData>;

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.dependencies).toEqual({ mongo: 'up', redis: 'up' });
  });

  it('GET /ready returns 503 when a dependency check fails', async () => {
    const degradedCtx = await createEphemeralTestApp({
      checkRedis: () => Promise.resolve(false),
    });
    try {
      const res = await request(degradedCtx.app).get('/ready');
      const body = res.body as ErrorEnvelope;
      expect(res.status).toBe(503);
      expect(body.success).toBe(false);
      expect(body.error.code).toBe('SERVICE_UNAVAILABLE');
      expect(body.error.details).toEqual([{ field: 'redis', message: 'redis is unreachable' }]);
    } finally {
      await degradedCtx.close();
    }
  });

  it('commits a real multi-document transaction across User and AuditLog', async () => {
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(
        async () => {
          const [user] = await User.create(
            [
              {
                email: 'txn-smoke@example.com',
                passwordHash: 'hashed',
                fullName: 'Txn Smoke',
                role: 'PATIENT',
                timezone: 'UTC',
              },
            ],
            { session },
          );
          if (!user) {
            throw new Error('Expected user creation');
          }
          await AuditLog.create(
            [
              {
                actorId: user._id,
                actorRole: 'PATIENT',
                action: 'USER_REGISTERED',
                entityType: 'User',
                entityId: user._id,
              },
            ],
            { session },
          );
        },
        { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } },
      );
    } finally {
      await session.endSession();
    }

    expect(await User.countDocuments({ email: 'txn-smoke@example.com' })).toBe(1);
    expect(await AuditLog.countDocuments({ action: 'USER_REGISTERED' })).toBe(1);
  });

  it('returns 404 standard error envelope for unknown routes', async () => {
    const res = await request(ctx.app).get('/api/v1/does-not-exist');
    const body = res.body as ErrorEnvelope;

    expect(res.status).toBe(404);
    expect(body.success).toBe(false);
    expect(body.error.code).toBe('NOT_FOUND');
    expect(typeof body.meta.requestId).toBe('string');
  });
});
