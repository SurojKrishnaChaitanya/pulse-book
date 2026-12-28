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

// No-op implementation used until Socket.io lands in Phase 4.
export const noopEventPublisher: EventPublisher = {
  publishSlotHeld: () => Promise.resolve(),
  publishSlotConfirmed: () => Promise.resolve(),
  publishSlotReleased: () => Promise.resolve(),
};
