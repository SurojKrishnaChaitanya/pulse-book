import { describe, expect, it } from 'vitest';
import { loginBodySchema, registerBodySchema } from '../../validators/auth.validator.js';

describe('validators/auth', () => {
  it('normalizes email case and whitespace on register', () => {
    const parsed = registerBodySchema.parse({
      email: '  Alice.Smith@Example.COM  ',
      password: 'ValidPassword123',
      fullName: '  Alice Smith  ',
      role: 'PATIENT',
      timezone: 'America/New_York',
    });
    expect(parsed.email).toBe('alice.smith@example.com');
    expect(parsed.fullName).toBe('Alice Smith');
  });

  it('rejects registering as ADMIN', () => {
    const res = registerBodySchema.safeParse({
      email: 'admin@example.com',
      password: 'ValidPassword123',
      fullName: 'Evil Admin',
      role: 'ADMIN',
      timezone: 'UTC',
    });
    expect(res.success).toBe(false);
  });

  it('requires specialty when role is DOCTOR', () => {
    const res = registerBodySchema.safeParse({
      email: 'doc@example.com',
      password: 'ValidPassword123',
      fullName: 'Dr. No Specialty',
      role: 'DOCTOR',
      timezone: 'Asia/Kolkata',
    });
    expect(res.success).toBe(false);
  });

  it('accepts DOCTOR registration with specialty', () => {
    const parsed = registerBodySchema.parse({
      email: 'doc@example.com',
      password: 'ValidPassword123',
      fullName: 'Dr. Good',
      role: 'DOCTOR',
      timezone: 'Asia/Kolkata',
      specialty: 'Cardiology',
    });
    expect(parsed.specialty).toBe('Cardiology');
  });

  it('rejects invalid IANA timezone', () => {
    const res = registerBodySchema.safeParse({
      email: 'tz@example.com',
      password: 'ValidPassword123',
      fullName: 'Bad Zone',
      role: 'PATIENT',
      timezone: 'Mars/Olympus_Mons',
    });
    expect(res.success).toBe(false);
  });

  it('rejects short password (< 10 chars)', () => {
    const res = registerBodySchema.safeParse({
      email: 'short@example.com',
      password: 'short',
      fullName: 'Short Pass',
      role: 'PATIENT',
      timezone: 'UTC',
    });
    expect(res.success).toBe(false);
  });

  it('rejects unknown fields via strictObject', () => {
    const res = registerBodySchema.safeParse({
      email: 'extra@example.com',
      password: 'ValidPassword123',
      fullName: 'Extra Field',
      role: 'PATIENT',
      timezone: 'UTC',
      isAdmin: true,
    });
    expect(res.success).toBe(false);
  });

  it('normalizes email on login', () => {
    const parsed = loginBodySchema.parse({
      email: '  USER@Example.com ',
      password: 'pw',
    });
    expect(parsed.email).toBe('user@example.com');
  });
});
