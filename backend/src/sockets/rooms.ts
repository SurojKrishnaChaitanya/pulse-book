import { DateTime } from 'luxon';
import { z } from 'zod';
import { DATE_REGEX } from '../models/scheduleOverride.model.js';
import { objectIdSchema } from '../validators/doctor.validator.js';

export const MAX_ROOMS_PER_SOCKET = 10;

const calendarDateSchema = z
  .string()
  .trim()
  .regex(DATE_REGEX, 'Date must be formatted as YYYY-MM-DD')
  .refine((val) => {
    const dt = DateTime.fromISO(val, { zone: 'UTC' });
    return dt.isValid && dt.toISODate() === val;
  }, 'Must be a valid calendar date');

export const slotRoomPayloadSchema = z.strictObject({
  doctorId: objectIdSchema,
  date: calendarDateSchema,
});

export type SlotRoomPayload = z.infer<typeof slotRoomPayloadSchema>;

export function buildSlotRoom(doctorId: string, date: string): string {
  return `doctor:${doctorId}:${date}`;
}

export function countJoinedSlotRooms(rooms: ReadonlySet<string>, socketId: string): number {
  let count = 0;
  for (const room of rooms) {
    if (room !== socketId && room.startsWith('doctor:')) {
      count += 1;
    }
  }
  return count;
}
