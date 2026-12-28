export const ROLES = ['PATIENT', 'DOCTOR', 'ADMIN'] as const;
export type Role = (typeof ROLES)[number];

export const REGISTERABLE_ROLES = ['PATIENT', 'DOCTOR'] as const;
export type RegisterableRole = (typeof REGISTERABLE_ROLES)[number];

export const VERIFICATION = ['PENDING', 'VERIFIED', 'REJECTED', 'SUSPENDED'] as const;
export type VerificationStatus = (typeof VERIFICATION)[number];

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

export interface AccessTokenPayload {
  sub: string;
  role: Role;
  iat?: number;
  exp?: number;
}
