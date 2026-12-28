import type { RegisterBody } from '../../validators/auth.validator.js';

let counter = 0;

export function makePatientPayload(overrides: Partial<RegisterBody> = {}): RegisterBody {
  counter += 1;
  return {
    email: overrides.email ?? `patient${counter}@example.com`,
    password: overrides.password ?? 'StrongPass123!',
    fullName: overrides.fullName ?? `Patient ${counter}`,
    role: overrides.role ?? 'PATIENT',
    timezone: overrides.timezone ?? 'UTC',
    ...(overrides.specialty !== undefined ? { specialty: overrides.specialty } : {}),
  };
}

export function makeDoctorPayload(overrides: Partial<RegisterBody> = {}): RegisterBody {
  counter += 1;
  return {
    email: overrides.email ?? `doctor${counter}@example.com`,
    password: overrides.password ?? 'StrongPass123!',
    fullName: overrides.fullName ?? `Dr. Test ${counter}`,
    role: 'DOCTOR',
    timezone: overrides.timezone ?? 'Asia/Kolkata',
    specialty: overrides.specialty ?? 'Cardiology',
  };
}
