import { z } from 'zod';
import { BOOKING_STATUSES } from '../types/domain.js';
import { objectIdSchema } from './doctor.validator.js';

const utcIsoDatetimeSchema = z
  .string()
  .trim()
  .refine((val) => val.endsWith('Z') && !Number.isNaN(Date.parse(val)), {
    message: 'Must be a valid UTC ISO-8601 timestamp ending with Z',
  });

export const bookingIdParamsSchema = z.object({
  id: objectIdSchema,
});

export const holdBookingBodySchema = z.strictObject({
  doctorId: objectIdSchema,
  startTime: utcIsoDatetimeSchema,
});

export const confirmBookingBodySchema = z.strictObject({
  visitReason: z.string().trim().max(500).optional(),
});

export const cancelBookingBodySchema = z.strictObject({
  reason: z.string().trim().max(500).optional(),
});

export const listBookingsQuerySchema = z.object({
  status: z.enum(BOOKING_STATUSES).optional(),
  from: utcIsoDatetimeSchema.optional(),
  to: utcIsoDatetimeSchema.optional(),
  cursor: z.string().trim().max(400).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type BookingIdParams = z.infer<typeof bookingIdParamsSchema>;
export type HoldBookingBody = z.infer<typeof holdBookingBodySchema>;
export type ConfirmBookingBody = z.infer<typeof confirmBookingBodySchema>;
export type CancelBookingBody = z.infer<typeof cancelBookingBodySchema>;
export type ListBookingsQuery = z.infer<typeof listBookingsQuerySchema>;
