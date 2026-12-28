import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { REFRESH_COOKIE_NAME, REFRESH_COOKIE_PATH } from '../../config/constants.js';
import { createLogger } from '../../config/logger.js';
import { createAuthenticateMiddleware } from '../../middlewares/authenticate.js';
import { createErrorHandler } from '../../middlewares/errorHandler.js';
import { requestIdMiddleware } from '../../middlewares/requestId.js';
import { requireRole } from '../../middlewares/requireRole.js';
import { AuditLog } from '../../models/auditLog.model.js';
import { DoctorProfile } from '../../models/doctorProfile.model.js';
import { RefreshToken } from '../../models/refreshToken.model.js';
import { User } from '../../models/user.model.js';
import type { AuthDto, UserDto } from '../../types/domain.js';
import type { ErrorEnvelope, SuccessEnvelope } from '../../utils/apiResponse.js';
import { sha256 } from '../../utils/hash.js';
import { makeDoctorPayload, makePatientPayload } from '../setup/factories.js';
import {
  TEST_ORIGIN,
  cleanDatabase,
  cleanRedisPrefix,
  createEphemeralTestApp,
  createTestContext,
  type TestContext,
} from '../setup/testContext.js';

function getSetCookies(header: unknown): string[] {
  if (Array.isArray(header)) {
    return header.filter((h): h is string => typeof h === 'string');
  }
  if (typeof header === 'string') {
    return [header];
  }
  return [];
}

function extractCookieValue(setCookieHeader: unknown): string | undefined {
  const match = getSetCookies(setCookieHeader).find((h) => h.startsWith(`${REFRESH_COOKIE_NAME}=`));
  if (!match) {
    return undefined;
  }
  return match.split(';')[0]?.slice(`${REFRESH_COOKIE_NAME}=`.length);
}

function findRefreshCookieHeader(setCookieHeader: unknown): string | undefined {
  return getSetCookies(setCookieHeader).find((h) => h.startsWith(`${REFRESH_COOKIE_NAME}=`));
}

describe('auth and RBAC integration', () => {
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

  it('registers a patient, writes audit log, and sets hardened refresh cookie', async () => {
    const payload = makePatientPayload({ email: '  NewPatient@Example.COM  ' });
    const res = await request(ctx.app).post('/api/v1/auth/register').send(payload);
    const body = res.body as SuccessEnvelope<AuthDto>;

    expect(res.status).toBe(201);
    expect(body.success).toBe(true);
    expect(body.data.user.email).toBe('newpatient@example.com');
    expect(body.data.user.role).toBe('PATIENT');
    expect(body.data.accessToken).toBeTypeOf('string');
    expect('passwordHash' in body.data.user).toBe(false);

    const cookieHeader = findRefreshCookieHeader(res.headers['set-cookie']);
    expect(cookieHeader).toBeDefined();
    expect(cookieHeader).toContain('HttpOnly');
    expect(cookieHeader).toContain('SameSite=Strict');
    expect(cookieHeader).toContain(`Path=${REFRESH_COOKIE_PATH}`);

    const user = await User.findOne({ email: 'newpatient@example.com' }).lean();
    expect(user).not.toBeNull();
    if (!user) {
      throw new Error('Expected user to exist');
    }
    expect(await AuditLog.countDocuments({ action: 'USER_REGISTERED', entityId: user._id })).toBe(
      1,
    );
    expect(await RefreshToken.countDocuments({ userId: user._id })).toBe(1);
  });

  it('registers a doctor and creates a PENDING DoctorProfile atomically', async () => {
    const payload = makeDoctorPayload({ timezone: 'Asia/Kolkata', specialty: 'Dermatology' });
    const res = await request(ctx.app).post('/api/v1/auth/register').send(payload);
    const body = res.body as SuccessEnvelope<AuthDto>;

    expect(res.status).toBe(201);
    const userId = body.data.user.id;
    const profile = await DoctorProfile.findOne({ userId }).lean();
    expect(profile).not.toBeNull();
    expect(profile?.verificationStatus).toBe('PENDING');
    expect(profile?.timezone).toBe('Asia/Kolkata');
    expect(profile?.specialty).toBe('Dermatology');
    expect(profile?.bookingSeq).toBe(0);
  });

  it('rejects registering as ADMIN with 400 VALIDATION_ERROR', async () => {
    const res = await request(ctx.app).post('/api/v1/auth/register').send({
      email: 'admin-attempt@example.com',
      password: 'StrongPassword123!',
      fullName: 'Bad Admin',
      role: 'ADMIN',
      timezone: 'UTC',
    });
    const body = res.body as ErrorEnvelope;

    expect(res.status).toBe(400);
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(await User.countDocuments({ email: 'admin-attempt@example.com' })).toBe(0);
  });

  it('returns 409 DUPLICATE_RESOURCE on duplicate email (case-insensitive)', async () => {
    const payload = makePatientPayload({ email: 'dup@example.com' });
    const first = await request(ctx.app).post('/api/v1/auth/register').send(payload);
    expect(first.status).toBe(201);

    const second = await request(ctx.app)
      .post('/api/v1/auth/register')
      .send({ ...payload, email: 'DUP@Example.COM' });
    const body = second.body as ErrorEnvelope;
    expect(second.status).toBe(409);
    expect(body.error.code).toBe('DUPLICATE_RESOURCE');
  });

  it('logs in with valid credentials and rejects wrong password or unknown email with 401', async () => {
    const payload = makePatientPayload({ email: 'login@example.com' });
    await request(ctx.app).post('/api/v1/auth/register').send(payload).expect(201);

    const ok = await request(ctx.app)
      .post('/api/v1/auth/login')
      .send({ email: '  LOGIN@example.com ', password: payload.password });
    const okBody = ok.body as SuccessEnvelope<AuthDto>;
    expect(ok.status).toBe(200);
    expect(okBody.data.accessToken).toBeTypeOf('string');
    expect(extractCookieValue(ok.headers['set-cookie'])).toBeDefined();

    const badPass = await request(ctx.app)
      .post('/api/v1/auth/login')
      .send({ email: 'login@example.com', password: 'WrongPassword123!' });
    expect(badPass.status).toBe(401);
    expect((badPass.body as ErrorEnvelope).error.code).toBe('INVALID_CREDENTIALS');

    const badEmail = await request(ctx.app)
      .post('/api/v1/auth/login')
      .send({ email: 'nobody@example.com', password: payload.password });
    expect(badEmail.status).toBe(401);
    expect((badEmail.body as ErrorEnvelope).error.code).toBe('INVALID_CREDENTIALS');
  });

  it('protects GET /auth/me against missing, invalid, and expired tokens', async () => {
    const payload = makePatientPayload();
    const reg = await request(ctx.app).post('/api/v1/auth/register').send(payload).expect(201);
    const regBody = reg.body as SuccessEnvelope<AuthDto>;
    const accessToken = regBody.data.accessToken;

    const ok = await request(ctx.app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(ok.status).toBe(200);
    expect((ok.body as SuccessEnvelope<UserDto>).data.email).toBe(payload.email);

    const missing = await request(ctx.app).get('/api/v1/auth/me');
    expect(missing.status).toBe(401);
    expect((missing.body as ErrorEnvelope).error.code).toBe('UNAUTHENTICATED');

    const expiredToken = jwt.sign(
      { sub: regBody.data.user.id, role: 'PATIENT' },
      ctx.env.JWT_ACCESS_SECRET,
      { algorithm: 'HS256', expiresIn: -60 },
    );
    const expired = await request(ctx.app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${expiredToken}`);
    expect(expired.status).toBe(401);
    expect((expired.body as ErrorEnvelope).error.code).toBe('TOKEN_EXPIRED');
  });

  it('requireRole returns 403 FORBIDDEN for unauthorized role', async () => {
    const payload = makePatientPayload();
    const reg = await request(ctx.app).post('/api/v1/auth/register').send(payload).expect(201);
    const accessToken = (reg.body as SuccessEnvelope<AuthDto>).data.accessToken;

    const roleApp = express();
    roleApp.use(requestIdMiddleware);
    roleApp.get(
      '/admin-only',
      createAuthenticateMiddleware(ctx.env.JWT_ACCESS_SECRET),
      requireRole('ADMIN'),
      (_req, res) => {
        res.status(200).json({ ok: true });
      },
    );
    roleApp.use(createErrorHandler(createLogger({ level: 'silent', nodeEnv: 'test' })));

    const res = await request(roleApp)
      .get('/admin-only')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(res.status).toBe(403);
    expect((res.body as ErrorEnvelope).error.code).toBe('FORBIDDEN');
  });

  it('rotates refresh token, detects reuse, revokes whole family, and audits it', async () => {
    const payload = makePatientPayload();
    const reg = await request(ctx.app).post('/api/v1/auth/register').send(payload).expect(201);
    const token1 = extractCookieValue(reg.headers['set-cookie']);
    expect(token1).toBeDefined();
    if (!token1) {
      throw new Error('Expected refresh cookie token');
    }

    // Rotate T1 -> T2
    const refresh1 = await request(ctx.app)
      .post('/api/v1/auth/refresh')
      .set('Origin', TEST_ORIGIN)
      .set('Cookie', `${REFRESH_COOKIE_NAME}=${token1}`);
    expect(refresh1.status).toBe(200);
    const token2 = extractCookieValue(refresh1.headers['set-cookie']);
    expect(token2).toBeDefined();
    if (!token2) {
      throw new Error('Expected rotated refresh cookie token');
    }
    expect(token2).not.toBe(token1);

    const t1Doc = await RefreshToken.findOne({ tokenHash: sha256(token1) }).lean();
    expect(t1Doc).not.toBeNull();
    if (!t1Doc) {
      throw new Error('Expected T1 doc');
    }
    expect(t1Doc.usedAt).not.toBeNull();
    expect(t1Doc.replacedByTokenHash).toBe(sha256(token2));

    // Reuse T1 -> 401 REFRESH_TOKEN_REUSED, whole family revoked, audit written
    const reuse = await request(ctx.app)
      .post('/api/v1/auth/refresh')
      .set('Origin', TEST_ORIGIN)
      .set('Cookie', `${REFRESH_COOKIE_NAME}=${token1}`);
    expect(reuse.status).toBe(401);
    expect((reuse.body as ErrorEnvelope).error.code).toBe('REFRESH_TOKEN_REUSED');

    const familyDocs = await RefreshToken.find({ familyId: t1Doc.familyId }).lean();
    expect(familyDocs.length).toBe(2);
    expect(familyDocs.every((doc) => doc.revokedAt !== null)).toBe(true);
    expect(await AuditLog.countDocuments({ action: 'REFRESH_TOKEN_REUSE_DETECTED' })).toBe(1);

    // T2 is now revoked and rejected
    const useT2 = await request(ctx.app)
      .post('/api/v1/auth/refresh')
      .set('Origin', TEST_ORIGIN)
      .set('Cookie', `${REFRESH_COOKIE_NAME}=${token2}`);
    expect(useT2.status).toBe(401);
  });

  it('allows only one success when two parallel refreshes use the same token', async () => {
    const payload = makePatientPayload();
    const reg = await request(ctx.app).post('/api/v1/auth/register').send(payload).expect(201);
    const token = extractCookieValue(reg.headers['set-cookie']);
    expect(token).toBeDefined();
    if (!token) {
      throw new Error('Expected refresh token');
    }

    const [r1, r2] = await Promise.all([
      request(ctx.app)
        .post('/api/v1/auth/refresh')
        .set('Origin', TEST_ORIGIN)
        .set('Cookie', `${REFRESH_COOKIE_NAME}=${token}`),
      request(ctx.app)
        .post('/api/v1/auth/refresh')
        .set('Origin', TEST_ORIGIN)
        .set('Cookie', `${REFRESH_COOKIE_NAME}=${token}`),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 401]);
  });

  it('rejects refresh with no cookie, unknown token, or expired token', async () => {
    const noCookie = await request(ctx.app)
      .post('/api/v1/auth/refresh')
      .set('Origin', TEST_ORIGIN);
    expect(noCookie.status).toBe(401);
    expect((noCookie.body as ErrorEnvelope).error.code).toBe('UNAUTHENTICATED');

    const unknown = await request(ctx.app)
      .post('/api/v1/auth/refresh')
      .set('Origin', TEST_ORIGIN)
      .set('Cookie', `${REFRESH_COOKIE_NAME}=does-not-exist`);
    expect(unknown.status).toBe(401);
    expect((unknown.body as ErrorEnvelope).error.code).toBe('UNAUTHENTICATED');

    const payload = makePatientPayload();
    const reg = await request(ctx.app).post('/api/v1/auth/register').send(payload).expect(201);
    const token = extractCookieValue(reg.headers['set-cookie']);
    expect(token).toBeDefined();
    if (!token) {
      throw new Error('Expected refresh token');
    }
    await RefreshToken.updateOne(
      { tokenHash: sha256(token) },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );

    const expired = await request(ctx.app)
      .post('/api/v1/auth/refresh')
      .set('Origin', TEST_ORIGIN)
      .set('Cookie', `${REFRESH_COOKIE_NAME}=${token}`);
    expect(expired.status).toBe(401);
    expect((expired.body as ErrorEnvelope).error.code).toBe('UNAUTHENTICATED');
  });

  it('rejects disallowed Origin on refresh and logout with 403', async () => {
    const resRefresh = await request(ctx.app)
      .post('/api/v1/auth/refresh')
      .set('Origin', 'https://evil.example.com');
    expect(resRefresh.status).toBe(403);
    expect((resRefresh.body as ErrorEnvelope).error.code).toBe('FORBIDDEN');

    const resLogout = await request(ctx.app)
      .post('/api/v1/auth/logout')
      .set('Origin', 'https://evil.example.com');
    expect(resLogout.status).toBe(403);
    expect((resLogout.body as ErrorEnvelope).error.code).toBe('FORBIDDEN');
  });

  it('logout revokes the refresh token family and clears the cookie', async () => {
    const payload = makePatientPayload();
    const reg = await request(ctx.app).post('/api/v1/auth/register').send(payload).expect(201);
    const token = extractCookieValue(reg.headers['set-cookie']);
    expect(token).toBeDefined();
    if (!token) {
      throw new Error('Expected refresh token');
    }

    const logoutRes = await request(ctx.app)
      .post('/api/v1/auth/logout')
      .set('Origin', TEST_ORIGIN)
      .set('Cookie', `${REFRESH_COOKIE_NAME}=${token}`);
    expect(logoutRes.status).toBe(204);

    const doc = await RefreshToken.findOne({ tokenHash: sha256(token) }).lean();
    expect(doc?.revokedAt).not.toBeNull();

    const afterLogout = await request(ctx.app)
      .post('/api/v1/auth/refresh')
      .set('Origin', TEST_ORIGIN)
      .set('Cookie', `${REFRESH_COOKIE_NAME}=${token}`);
    expect(afterLogout.status).toBe(401);
  });

  it('enforces Redis-backed auth rate limit and returns 429 RATE_LIMITED', async () => {
    const limitedCtx = await createEphemeralTestApp({
      envOverrides: { RATE_LIMIT_AUTH_MAX: '2', RATE_LIMIT_GLOBAL_MAX: '100' },
    });
    try {
      const r1 = await request(limitedCtx.app)
        .post('/api/v1/auth/login')
        .send({ email: 'a@example.com', password: 'wrong' });
      const r2 = await request(limitedCtx.app)
        .post('/api/v1/auth/login')
        .send({ email: 'a@example.com', password: 'wrong' });
      const r3 = await request(limitedCtx.app)
        .post('/api/v1/auth/login')
        .send({ email: 'a@example.com', password: 'wrong' });

      expect(r1.status).toBe(401);
      expect(r2.status).toBe(401);
      expect(r3.status).toBe(429);
      expect((r3.body as ErrorEnvelope).error.code).toBe('RATE_LIMITED');
    } finally {
      await limitedCtx.close();
    }
  });

  it('enforces AuditLog immutability via Mongoose hooks', async () => {
    const payload = makePatientPayload();
    await request(ctx.app).post('/api/v1/auth/register').send(payload).expect(201);

    await expect(AuditLog.deleteMany({})).rejects.toThrow(/AuditLog is immutable/);
    await expect(AuditLog.updateMany({}, { $set: { actorRole: 'ADMIN' } })).rejects.toThrow(
      /AuditLog is immutable/,
    );
  });
});
