export interface ReminderJobIds {
  t24h?: string;
  t1h?: string;
}

export interface JobScheduler {
  scheduleHoldExpiry(bookingId: string, holdExpiresAt: Date): Promise<void>;
  removeHoldExpiry(bookingId: string): Promise<void>;
  scheduleReminders(booking: { id: string; startTime: Date }): Promise<ReminderJobIds>;
  removeReminders(jobIds: ReminderJobIds): Promise<void>;
}

// No-op implementation used until BullMQ workers land in Phase 4.
export const noopJobScheduler: JobScheduler = {
  scheduleHoldExpiry: () => Promise.resolve(),
  removeHoldExpiry: () => Promise.resolve(),
  scheduleReminders: () => Promise.resolve({}),
  removeReminders: () => Promise.resolve(),
};
