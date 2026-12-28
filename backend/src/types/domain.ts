export const ROLES = ['PATIENT', 'DOCTOR', 'ADMIN'] as const;
export type Role = (typeof ROLES)[number];

export const REGISTERABLE_ROLES = ['PATIENT', 'DOCTOR'] as const;
export type RegisterableRole = (typeof REGISTERABLE_ROLES)[number];

export const VERIFICATION = ['PENDING', 'VERIFIED', 'REJECTED', 'SUSPENDED'] as const;
export type VerificationStatus = (typeof VERIFICATION)[number];

export const BOOKING_STATUSES = [
  'HELD',
  'CONFIRMED',
  'EXPIRED',
  'CANCELLED',
  'COMPLETED',
  'NO_SHOW',
] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];
export const ACTIVE_STATUSES: BookingStatus[] = ['HELD', 'CONFIRMED'];

export const AUDIT_ACTIONS = [
  'USER_REGISTERED',
  'REFRESH_TOKEN_REUSE_DETECTED',
  'DOCTOR_VERIFICATION_CHANGED',
  'AVAILABILITY_RULE_CREATED',
  'AVAILABILITY_RULE_UPDATED',
  'AVAILABILITY_RULE_DELETED',
  'OVERRIDE_CREATED',
  'OVERRIDE_DELETED',
  'BOOKING_HELD',
  'BOOKING_CONFIRMED',
  'BOOKING_CANCELLED',
  'BOOKING_EXPIRED',
  'BOOKING_COMPLETED',
  'BOOKING_NO_SHOW',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const AUDIT_ENTITY_TYPES = [
  'User',
  'DoctorProfile',
  'AvailabilityRule',
  'ScheduleOverride',
  'Booking',
] as const;
export type AuditEntityType = (typeof AUDIT_ENTITY_TYPES)[number];

export type ActorRole = Role | 'SYSTEM';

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

export interface DoctorDto {
  doctorId: string;
  fullName: string;
  specialty: string;
  bio: string;
  timezone: string;
  verificationStatus: VerificationStatus;
}

export interface TimeWindowDto {
  startTime: string;
  endTime: string;
  slotDurationMinutes: number;
  bufferMinutes: number;
}

export interface RuleDto extends TimeWindowDto {
  id: string;
  dayOfWeek: number;
}

export interface OverrideDto {
  id: string;
  date: string;
  isUnavailable: boolean;
  windows: TimeWindowDto[];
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

export interface AccessTokenPayload {
  sub: string;
  role: Role;
  iat?: number;
  exp?: number;
}
