import type { Server as HttpServer } from 'node:http';
import { createAdapter } from '@socket.io/redis-adapter';
import { Server as SocketIOServer } from 'socket.io';
import type { AppEnv } from '../config/env.js';
import type { AppLogger } from '../config/logger.js';
import { connectRedis, createRedisClient, disconnectRedis } from '../config/redis.js';
import {
  buildSlotRoom,
  countJoinedSlotRooms,
  MAX_ROOMS_PER_SOCKET,
  slotRoomPayloadSchema,
} from './rooms.js';
import { createSocketAuthMiddleware } from './socketAuth.js';

export interface SocketAck {
  ok: boolean;
  error?: string;
}

export interface SocketServerHandle {
  io: SocketIOServer;
  close: () => Promise<void>;
}

export async function createSocketServer(deps: {
  httpServer: HttpServer;
  env: AppEnv;
  logger: AppLogger;
}): Promise<SocketServerHandle> {
  const { httpServer, env, logger } = deps;

  const pubClient = createRedisClient(env.REDIS_URL, logger);
  const subClient = createRedisClient(env.REDIS_URL, logger);
  await Promise.all([connectRedis(pubClient, logger), connectRedis(subClient, logger)]);

  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: env.CORS_ORIGINS,
      credentials: true,
    },
    adapter: createAdapter(pubClient, subClient, {
      key: `${env.REDIS_KEY_PREFIX}socket.io`,
    }),
  });

  io.use(createSocketAuthMiddleware(env.JWT_ACCESS_SECRET));

  io.on('connection', (socket) => {
    socket.on('slots:join', (rawPayload: unknown, ack?: (res: SocketAck) => void) => {
      const parsed = slotRoomPayloadSchema.safeParse(rawPayload);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'VALIDATION_ERROR' });
        return;
      }
      const room = buildSlotRoom(parsed.data.doctorId, parsed.data.date);
      if (!socket.rooms.has(room) && countJoinedSlotRooms(socket.rooms, socket.id) >= MAX_ROOMS_PER_SOCKET) {
        ack?.({ ok: false, error: 'MAX_ROOMS_EXCEEDED' });
        return;
      }
      void socket.join(room);
      ack?.({ ok: true });
    });

    socket.on('slots:leave', (rawPayload: unknown, ack?: (res: SocketAck) => void) => {
      const parsed = slotRoomPayloadSchema.safeParse(rawPayload);
      if (!parsed.success) {
        ack?.({ ok: false, error: 'VALIDATION_ERROR' });
        return;
      }
      const room = buildSlotRoom(parsed.data.doctorId, parsed.data.date);
      void socket.leave(room);
      ack?.({ ok: true });
    });
  });

  const close = async () => {
    await new Promise<void>((resolve) => {
      void io.close(() => {
        resolve();
      });
    });
    await Promise.all([disconnectRedis(pubClient), disconnectRedis(subClient)]);
  };

  return { io, close };
}
