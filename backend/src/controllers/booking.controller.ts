import type { RequestHandler } from 'express';
import type { BookingService } from '../services/booking.service.js';
import type { IdempotencyService } from '../services/idempotency.service.js';
import { AppError } from '../utils/AppError.js';
import { sendSuccess } from '../utils/apiResponse.js';
import type {
  BookingIdParams,
  CancelBookingBody,
  ConfirmBookingBody,
  HoldBookingBody,
  ListBookingsQuery,
} from '../validators/booking.validator.js';

export function createBookingController(
  bookingService: BookingService,
  idempotencyService: IdempotencyService,
) {
  const hold: RequestHandler = async (req, res) => {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.');
    }
    const body = req.validated?.body as HoldBookingBody;
    const rawKey = req.header('idempotency-key');

    const result = await idempotencyService.execute({
      userId: req.user.sub,
      method: 'POST',
      routePattern: '/api/v1/bookings/hold',
      idempotencyKey: rawKey,
      params: {},
      body,
      handler: async () => ({
        status: 201,
        data: await bookingService.holdBooking(req.user!.sub, body, rawKey!.trim()),
      }),
    });

    if (result.replayed) {
      res.setHeader('Idempotent-Replayed', 'true');
    }
    sendSuccess(res, result.status, result.data, { requestId: req.requestId });
  };

  const confirm: RequestHandler = async (req, res) => {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.');
    }
    const params = req.validated?.params as BookingIdParams;
    const body = req.validated?.body as ConfirmBookingBody;
    const rawKey = req.header('idempotency-key');

    const result = await idempotencyService.execute({
      userId: req.user.sub,
      method: 'POST',
      routePattern: '/api/v1/bookings/:id/confirm',
      idempotencyKey: rawKey,
      params,
      body,
      handler: async () => ({
        status: 200,
        data: await bookingService.confirmBooking(
          req.user!.sub,
          params.id,
          body,
          rawKey!.trim(),
        ),
      }),
    });

    if (result.replayed) {
      res.setHeader('Idempotent-Replayed', 'true');
    }
    sendSuccess(res, result.status, result.data, { requestId: req.requestId });
  };

  const cancel: RequestHandler = async (req, res) => {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.');
    }
    const params = req.validated?.params as BookingIdParams;
    const body = req.validated?.body as CancelBookingBody;
    const booking = await bookingService.cancelBooking(
      req.user.sub,
      req.user.role,
      params.id,
      body,
    );
    sendSuccess(res, 200, booking, { requestId: req.requestId });
  };

  const complete: RequestHandler = async (req, res) => {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.');
    }
    const params = req.validated?.params as BookingIdParams;
    const booking = await bookingService.completeBooking(req.user.sub, params.id);
    sendSuccess(res, 200, booking, { requestId: req.requestId });
  };

  const noShow: RequestHandler = async (req, res) => {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.');
    }
    const params = req.validated?.params as BookingIdParams;
    const booking = await bookingService.markNoShow(req.user.sub, params.id);
    sendSuccess(res, 200, booking, { requestId: req.requestId });
  };

  const list: RequestHandler = async (req, res) => {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.');
    }
    const query = req.validated?.query as ListBookingsQuery;
    const { bookings, nextCursor } = await bookingService.listBookings(
      req.user.sub,
      req.user.role,
      query,
    );
    sendSuccess(res, 200, bookings, { requestId: req.requestId, nextCursor });
  };

  const getById: RequestHandler = async (req, res) => {
    if (!req.user) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.');
    }
    const params = req.validated?.params as BookingIdParams;
    const booking = await bookingService.getBookingById(req.user.sub, req.user.role, params.id);
    sendSuccess(res, 200, booking, { requestId: req.requestId });
  };

  return { hold, confirm, cancel, complete, noShow, list, getById };
}
