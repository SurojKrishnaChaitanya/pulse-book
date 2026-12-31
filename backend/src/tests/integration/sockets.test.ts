import { randomUUID } from 'node:crypto';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Redis } from 'ioredis';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../app.js';
import { connectMongo, disconnectMongo, pingMongo } from '../../config/db.js';
import { createLogger } from '../../config/logger.js';
import { connectRedis, createRedisClient, disconnectRedis, pingRedis } from '../../config/redis.js';
import { User } from '../../models/user.model.js';
import { createSocketEventPublisher } from '../../sockets/eventPublisher.js';
import { createSocketServer, type SocketAck, type SocketServerHandle } from '../../sockets/io.js';
import type { AuthDto, BookingDto } from '../../types/domain.js';
import type { SuccessEnvelope } from '../../utils/apiResponse.js';
import { hashPassword } from '../../utils/hash.js';
import { makeDoctorPayload, makePatientPayload } from '../setup/factories.js';
import { buildTestEnv, cleanDatabase, cleanRedisPrefix } from '../setup/testContext.js';

const SOCKET_REDIS_PREFIX = 'pb:test:sockets:';

function connectClient(url: string, token?: string): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const client = ioClient(url, {
      transports: ['websocket'],
      autoConnect: true,
      reconnection: false,
      ...(token !== undefined ? { auth: { token } } : {}),
    });
    const onConnect = () => {
      client.off('connect_error', onError);
      resolve(client);
    };
    const onError = (err: Error) => {
      client.off('connect', onConnect);
      client.close();
      reject(err);
    };
    client.once('connect', onConnect);
    client.once('connect_error', onError);
  });
}

function emitWithAck<T>(socket: ClientSocket, event: string, payload: unknown): Promise<T> {
  return new Promise((resolve) => {
    socket.emit(event, payload, (ack: T) => resolve(ack));
  });
}

function waitForEvent<T>(socket: ClientSocket, event: string, timeoutMs = 5000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Timed out waiting for socket event "${event}"`));
    }, timeoutMs);
    const handler = (data: T) => {
      clearTimeout(timer);
      resolve(data);
    };
    socket.once(event, handler);
  });
}

function getNextMondayDate(): { date: string; startIso: string } {
  const d = new Date();
  d.setUTCHours(9, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + 3);
  while (d.getUTCDay() !== 1) {
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return {
    date: d.toISOString().slice(0, 10),
    startIso: d.toISOString(),
  };
}

describe('Phase 4 Socket.io real-time sync', () => {
  const logger = createLogger({ level: 'silent', nodeEnv: 'test' });
  const env = {
    ...buildTestEnv({ HOLD_TTL_SECONDS: '300' }),
    REDIS_KEY_PREFIX: SOCKET_REDIS_PREFIX,
  };

  let redis: Redis;
  let httpServer: HttpServer;
  let socketHandle: SocketServerHandle;
  let baseUrl: string;
  const clientsToClose: ClientSocket[] = [];

  function track(client: ClientSocket): ClientSocket {
    clientsToClose.push(client);
    return client;
  }

  async function seedDoctorAndPatient() {
    const password = 'AdminStrongPassword123!';
    const admin = await User.create({
      email: `admin-${randomUUID().slice(0, 6)}@example.com`,
      passwordHash: await hashPassword(password),
      fullName: 'Test Admin',
      role: 'ADMIN',
      timezone: 'UTC',
      isActive: true,
    });
    const adminLogin = await request(baseUrl)
      .post('/api/v1/auth/login')
      .send({ email: admin.email, password })
      .expect(200);
    const adminToken = (adminLogin.body as SuccessEnvelope<AuthDto>).data.accessToken;

    const docReg = await request(baseUrl)
      .post('/api/v1/auth/register')
      .send(makeDoctorPayload({ timezone: 'UTC' }))
      .expect(201);
    const docData = (docReg.body as SuccessEnvelope<AuthDto>).data;

    await request(baseUrl)
      .patch(`/api/v1/admin/doctors/${docData.user.id}/verification`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'VERIFIED' })
      .expect(200);

    await request(baseUrl)
      .post('/api/v1/doctors/me/availability-rules')
      .set('Authorization', `Bearer ${docData.accessToken}`)
      .send({
        dayOfWeek: 1,
        startTime: '09:00',
        endTime: '12:00',
        slotDurationMinutes: 30,
        bufferMinutes: 0,
      })
      .expect(201);

    const patReg = await request(baseUrl)
      .post('/api/v1/auth/register')
      .send(makePatientPayload({ timezone: 'UTC', fullName: 'Secret Patient Name' }))
      .expect(201);
    const patData = (patReg.body as SuccessEnvelope<AuthDto>).data;

    return {
      doctorId: docData.user.id,
      patientId: patData.user.id,
      patientToken: patData.accessToken,
      patientName: patData.user.fullName,
    };
  }

  beforeAll(async () => {
    await connectMongo({ uri: env.MONGODB_URI, autoIndex: false, logger });
    redis = createRedisClient(env.REDIS_URL, logger);
    await connectRedis(redis, logger);
    await cleanRedisPrefix(redis, SOCKET_REDIS_PREFIX);

    httpServer = createServer();
    socketHandle = await createSocketServer({ httpServer, env, logger });
    const eventPublisher = createSocketEventPublisher(socketHandle.io);

    const app = createApp({
      env,
      logger,
      redis,
      checkMongo: pingMongo,
      checkRedis: () => pingRedis(redis),
      eventPublisher,
    });
    httpServer.on('request', app);

    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = httpServer.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    for (const c of clientsToClose) {
      c.close();
    }
    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
    });
    await socketHandle.close();
    await cleanRedisPrefix(redis, SOCKET_REDIS_PREFIX);
    await disconnectRedis(redis);
    await disconnectMongo();
  });

  beforeEach(async () => {
    while (clientsToClose.length > 0) {
      clientsToClose.pop()?.close();
    }
    await cleanDatabase();
    await cleanRedisPrefix(redis, SOCKET_REDIS_PREFIX);
  });

  it('refuses unauthenticated, invalid, and expired socket handshakes', async () => {
    await expect(connectClient(baseUrl)).rejects.toThrow(/UNAUTHENTICATED/);
    await expect(connectClient(baseUrl, 'bad-token')).rejects.toThrow(/UNAUTHENTICATED/);

    const expired = jwt.sign(
      { sub: randomUUID(), role: 'PATIENT' },
      env.JWT_ACCESS_SECRET,
      { algorithm: 'HS256', expiresIn: -60 },
    );
    await expect(connectClient(baseUrl, expired)).rejects.toThrow(/TOKEN_EXPIRED/);
  });

  it('broadcasts slot:held to two clients in the matching room only with zero patient data', async () => {
    const { doctorId, patientId, patientToken, patientName } = await seedDoctorAndPatient();
    const { date, startIso } = getNextMondayDate();

    const c1 = track(await connectClient(baseUrl, patientToken));
    const c2 = track(await connectClient(baseUrl, patientToken));
    const outsider = track(await connectClient(baseUrl, patientToken));

    const otherDateObj = new Date(`${date}T00:00:00.000Z`);
    otherDateObj.setUTCDate(otherDateObj.getUTCDate() + 7);
    const otherDate = otherDateObj.toISOString().slice(0, 10);

    expect(await emitWithAck<SocketAck>(c1, 'slots:join', { doctorId, date })).toEqual({ ok: true });
    expect(await emitWithAck<SocketAck>(c2, 'slots:join', { doctorId, date })).toEqual({ ok: true });
    expect(
      await emitWithAck<SocketAck>(outsider, 'slots:join', {
        doctorId,
        date: otherDate,
      }),
    ).toEqual({ ok: true });

    let outsiderReceived = false;
    outsider.on('slot:held', () => {
      outsiderReceived = true;
    });

    const p1 = waitForEvent<Record<string, unknown>>(c1, 'slot:held');
    const p2 = waitForEvent<Record<string, unknown>>(c2, 'slot:held');

    const holdRes = await request(baseUrl)
      .post('/api/v1/bookings/hold')
      .set('Authorization', `Bearer ${patientToken}`)
      .set('Idempotency-Key', randomUUID())
      .send({ doctorId, startTime: startIso })
      .expect(201);
    const bookingId = (holdRes.body as SuccessEnvelope<BookingDto>).data.id;

    const [ev1, ev2] = await Promise.all([p1, p2]);
    for (const ev of [ev1, ev2]) {
      expect(ev.doctorId).toBe(doctorId);
      expect(ev.date).toBe(date);
      expect(ev.startTime).toBe(startIso);
      expect(typeof ev.eventId).toBe('string');
      expect(typeof ev.holdExpiresAt).toBe('string');

      const serialized = JSON.stringify(ev);
      expect(serialized).not.toContain(patientId);
      expect(serialized).not.toContain(patientName);
      expect(serialized).not.toContain(bookingId);
      expect(ev).not.toHaveProperty('patientId');
      expect(ev).not.toHaveProperty('bookingId');
    }

    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(outsiderReceived).toBe(false);
  });

  it('validates room payloads and enforces the 10-room limit per socket', async () => {
    const { doctorId, patientToken } = await seedDoctorAndPatient();
    const client = track(await connectClient(baseUrl, patientToken));

    const badAck = await emitWithAck<SocketAck>(client, 'slots:join', {
      doctorId: 'not-an-id',
      date: '2026-06-01',
    });
    expect(badAck.ok).toBe(false);
    expect(badAck.error).toBe('VALIDATION_ERROR');

    for (let i = 1; i <= 10; i += 1) {
      const date = `2026-06-${String(i).padStart(2, '0')}`;
      expect(await emitWithAck<SocketAck>(client, 'slots:join', { doctorId, date })).toEqual({
        ok: true,
      });
    }

    const eleventh = await emitWithAck<SocketAck>(client, 'slots:join', {
      doctorId,
      date: '2026-06-11',
    });
    expect(eleventh).toEqual({ ok: false, error: 'MAX_ROOMS_EXCEEDED' });

    // Leaving one room frees a slot to join another.
    expect(
      await emitWithAck<SocketAck>(client, 'slots:leave', { doctorId, date: '2026-06-01' }),
    ).toEqual({ ok: true });
    expect(
      await emitWithAck<SocketAck>(client, 'slots:join', { doctorId, date: '2026-06-11' }),
    ).toEqual({ ok: true });
  });
});
