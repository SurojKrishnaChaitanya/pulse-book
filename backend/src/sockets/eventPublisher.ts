import type { Server as SocketIOServer } from 'socket.io';
import { buildSlotRoom } from './rooms.js';

export interface SlotEvent {
  eventId: string;
  doctorId: string;
  date: string; // doctor-local YYYY-MM-DD
  startTime: string; // UTC ISO
  endTime: string; // UTC ISO
  emittedAt: string; // UTC ISO
}

export interface EventPublisher {
  publishSlotHeld(event: SlotEvent & { holdExpiresAt: string }): Promise<void>;
  publishSlotConfirmed(event: SlotEvent): Promise<void>;
  publishSlotReleased(event: SlotEvent & { reason: 'EXPIRED' | 'CANCELLED' }): Promise<void>;
}

export const noopEventPublisher: EventPublisher = {
  publishSlotHeld: () => Promise.resolve(),
  publishSlotConfirmed: () => Promise.resolve(),
  publishSlotReleased: () => Promise.resolve(),
};

// Explicitly pick allow-listed fields so patient/booking IDs are never broadcast.
function sanitizeBase(event: SlotEvent): SlotEvent {
  return {
    eventId: event.eventId,
    doctorId: event.doctorId,
    date: event.date,
    startTime: event.startTime,
    endTime: event.endTime,
    emittedAt: event.emittedAt,
  };
}

export function createSocketEventPublisher(io: SocketIOServer): EventPublisher {
  return {
    publishSlotHeld(event) {
      const payload = {
        ...sanitizeBase(event),
        holdExpiresAt: event.holdExpiresAt,
      };
      io.to(buildSlotRoom(event.doctorId, event.date)).emit('slot:held', payload);
      return Promise.resolve();
    },

    publishSlotConfirmed(event) {
      io.to(buildSlotRoom(event.doctorId, event.date)).emit('slot:confirmed', sanitizeBase(event));
      return Promise.resolve();
    },

    publishSlotReleased(event) {
      const payload = {
        ...sanitizeBase(event),
        reason: event.reason,
      };
      io.to(buildSlotRoom(event.doctorId, event.date)).emit('slot:released', payload);
      return Promise.resolve();
    },
  };
}
