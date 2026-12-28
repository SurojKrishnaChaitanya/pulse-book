import type { RequestHandler } from 'express';
import { Router } from 'express';
import type { AppEnv } from '../config/env.js';
import { createBookingController } from '../controllers/booking.controller.js';
import { createAuthenticateMiddleware } from '../middlewares/authenticate.js';
import { requireRole } from '../middlewares/requireRole.js';
import { validate } from '../middlewares/validate.js';
import type { BookingService } from '../services/booking.service.js';
import type { IdempotencyService } from '../services/idempotency.service.js';
import {
  bookingIdParamsSchema,
  cancelBookingBodySchema,
  confirmBookingBodySchema,
  holdBookingBodySchema,
  listBookingsQuerySchema,
} from '../validators/booking.validator.js';

export interface BookingRouterDeps {
  env: AppEnv;
  bookingService: BookingService;
  idempotencyService: IdempotencyService;
  bookingRateLimiter: RequestHandler;
}

export function createBookingRouter(deps: BookingRouterDeps): Router {
  const router = Router();
  const authenticate = createAuthenticateMiddleware(deps.env.JWT_ACCESS_SECRET);
  const controller = createBookingController(deps.bookingService, deps.idempotencyService);

  router.use(authenticate);

  router.post(
    '/hold',
    requireRole('PATIENT'),
    deps.bookingRateLimiter,
    validate({ body: holdBookingBodySchema }),
    controller.hold,
  );
  router.post(
    '/:id/confirm',
    requireRole('PATIENT'),
    deps.bookingRateLimiter,
    validate({ params: bookingIdParamsSchema, body: confirmBookingBodySchema }),
    controller.confirm,
  );
  router.post(
    '/:id/cancel',
    requireRole('PATIENT', 'DOCTOR', 'ADMIN'),
    validate({ params: bookingIdParamsSchema, body: cancelBookingBodySchema }),
    controller.cancel,
  );
  router.post(
    '/:id/complete',
    requireRole('DOCTOR'),
    validate({ params: bookingIdParamsSchema }),
    controller.complete,
  );
  router.post(
    '/:id/no-show',
    requireRole('DOCTOR'),
    validate({ params: bookingIdParamsSchema }),
    controller.noShow,
  );
  router.get('/', validate({ query: listBookingsQuerySchema }), controller.list);
  router.get('/:id', validate({ params: bookingIdParamsSchema }), controller.getById);

  return router;
}
