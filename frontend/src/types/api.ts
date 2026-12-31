export const ROLES = ['PATIENT', 'DOCTOR', 'ADMIN'] as const;
export type Role = (typeof ROLES)[number];

export const VERIFICATION_STATUSES = ['PENDING', 'VERIFIED', 'REJECTED', 'SUSPENDED'] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export const BOOKING_STATUSES = [
  'HELD',
  'CONFIRMED',
  'EXPIRED',
  'CANCELLED',
  'COMPLETED',
  'NO_SHOW',
] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

export interface ErrorDetail {
  field?: string;
  message: string;
}

export interface ApiSuccess<T> {
  success: true;
  data: T;
  meta: {
    requestId: string;
    nextCursor?: string | null;
  };
}

export interface ApiErrorEnvelope {
  success: false;
  error: {
    code: string;
    message: string;
    details: ErrorDetail[];
  };
  meta: {
    requestId: string;
  };
}

export interface UserDto {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  timezone: string;
}

export interface AuthDto {
  user: UserDto;
  accessToken: string;
}

export interface RegisterInput {
  email: string;
  password: string;
  fullName: string;
  role: 'PATIENT' | 'DOCTOR';
  timezone: string;
  specialty?: string;
}

export interface DoctorDto {
  doctorId: string;
  fullName: string;
  specialty: string;
  bio: string;
  timezone: string;
  verificationStatus: VerificationStatus;
}

export interface TimeWindowInput {
  startTime: string;
  endTime: string;
  slotDurationMinutes: number;
  bufferMinutes: number;
}

export interface RuleInput extends TimeWindowInput {
  dayOfWeek: number;
}

export interface RuleDto extends RuleInput {
  id: string;
}

export interface OverrideInput {
  startDate: string;
  endDate?: string;
  isUnavailable: boolean;
  windows?: TimeWindowInput[];
  reason?: string;
}

export interface OverrideDto {
  id: string;
  date: string;
  isUnavailable: boolean;
  windows: TimeWindowInput[];
  reason?: string;
}

export interface BookingDto {
  id: string;
  doctorId: string;
  patientId: string;
  startTime: string;
  endTime: string;
  status: BookingStatus;
  holdExpiresAt: string;
  doctorDate: string;
  visitReason?: string;
  cancellationReason?: string;
  createdAt: string;
  serverTime: string;
}

export interface OverrideResultDto {
  overrides: OverrideDto[];
  conflictingBookings: BookingDto[];
}

export interface SlotItemDto {
  startTime: string;
  endTime: string;
  doctorDate: string;
}

export interface SlotsDto {
  doctorId: string;
  doctorTimezone: string;
  slots: SlotItemDto[];
}

export interface AuditLogDto {
  id: string;
  actorId: string | null;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string;
  fromStatus?: string;
  toStatus?: string;
  requestId?: string;
  createdAt: string;
}

export interface MetricsDto {
  bookingsByStatus: Record<BookingStatus, number>;
  holdConversionRate: number;
  cancellationRate: number;
  verifiedDoctors: number;
  pendingDoctors: number;
}

export interface SlotSocketEvent {
  eventId: string;
  doctorId: string;
  date: string;
  startTime: string;
  endTime: string;
  emittedAt: string;
  holdExpiresAt?: string;
  reason?: 'EXPIRED' | 'CANCELLED';
}
