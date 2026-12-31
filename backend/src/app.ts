import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { Redis } from 'ioredis';
import { pinoHttp } from 'pino-http';
import { API_V1_PREFIX } from './config/constants.js';
import type { AppEnv } from './config/env.js';
import type { AppLogger } from './config/logger.js';
import { createErrorHandler } from './middlewares/errorHandler.js';
import { notFoundMiddleware } from './middlewares/notFound.js';
import { createRateLimiters } from './middlewares/rateLimit.js';
import { requestIdMiddleware } from './middlewares/requestId.js';
import { createHealthRouter } from './routes/health.routes.js';
import { createApiRouter } from './routes/index.js';
import { createAdminService } from './services/admin.service.js';
import { createAuthService } from './services/auth.service.js';
import { createAvailabilityService } from './services/availability.service.js';
import { createBookingService, type AuditWriter, type BookingService } from './services/booking.service.js';
import { createDoctorService } from './services/doctor.service.js';
import { createIdempotencyService } from './services/idempotency.service.js';
import { createRedisSlotLockService, type SlotLockService } from './services/lock.service.js';
import { createSlotService } from './services/slot.service.js';
import { noopEventPublisher, type EventPublisher } from './sockets/eventPublisher.js';
import { type Clock, systemClock } from './utils/clock.js';
import { noopJobScheduler, type JobScheduler } from './workers/jobScheduler.js';

export interface AppDeps {
  env: AppEnv;
  logger: AppLogger;
  redis: Redis;
  checkMongo: () => Promise<boolean>;
  checkRedis: () => Promise<boolean>;
  clock?: Clock;
  lockService?: SlotLockService;
  eventPublisher?: EventPublisher;
  jobScheduler?: JobScheduler;
  auditWriter?: AuditWriter;
  bookingService?: BookingService;
}

export function createApp(deps: AppDeps): Express {
  const { env, logger, redis, checkMongo, checkRedis } = deps;
  const clock = deps.clock ?? systemClock;

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY);

  app.use(requestIdMiddleware);

  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as express.Request).requestId,
      autoLogging: env.NODE_ENV !== 'test',
    }),
  );

  app.use(helmet());

  app.use(
    cors({
      origin(origin, callback) {
        // Non-browser clients send no Origin header.
        if (!origin) {
          callback(null, true);
          return;
        }
        if (env.CORS_ORIGINS.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
    }),
  );

  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  // Unversioned public probes are exempt from rate limiting.
  app.use(createHealthRouter({ checkMongo, checkRedis }));

  const rateLimiters = createRateLimiters(redis, env);
  app.use(API_V1_PREFIX, rateLimiters.global);

  const authService = createAuthService({ env, clock });
  const doctorService = createDoctorService();
  const availabilityService = createAvailabilityService({ clock });
  const slotService = createSlotService({ env, clock });
  const adminService = createAdminService();
  const lockService = deps.lockService ?? createRedisSlotLockService(redis, env.REDIS_KEY_PREFIX);
  const idempotencyService = createIdempotencyService(redis, env);
  const bookingService =
    deps.bookingService ??
    createBookingService({
      env,
      clock,
      logger,
      lockService,
      eventPublisher: deps.eventPublisher ?? noopEventPublisher,
      jobScheduler: deps.jobScheduler ?? noopJobScheduler,
      ...(deps.auditWriter !== undefined ? { auditWriter: deps.auditWriter } : {}),
    });

  app.use(
    API_V1_PREFIX,
    createApiRouter({
      env,
      authService,
      doctorService,
      availabilityService,
      slotService,
      bookingService,
      adminService,
      idempotencyService,
      authRateLimiter: rateLimiters.auth,
      bookingRateLimiter: rateLimiters.booking,
    }),
  );

  app.use(notFoundMiddleware);
  app.use(createErrorHandler(logger));

  return app;
}
