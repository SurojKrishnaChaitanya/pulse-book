import { IANAZone } from 'luxon';
import { z } from 'zod';
import { REGISTERABLE_ROLES } from '../types/domain.js';

const ianaTimezoneSchema = z
  .string()
  .trim()
  .min(1, 'Timezone is required')
  .refine((tz) => IANAZone.isValidZone(tz), 'Must be a valid IANA timezone');

const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, 'Email must be at most 254 characters')
  .pipe(z.email('Must be a valid email address'));

export const registerBodySchema = z
  .strictObject({
    email: emailSchema,
    password: z
      .string()
      .min(10, 'Password must be at least 10 characters')
      .max(128, 'Password must be at most 128 characters'),
    fullName: z
      .string()
      .trim()
      .min(1, 'Full name is required')
      .max(120, 'Full name must be at most 120 characters'),
    role: z.enum(REGISTERABLE_ROLES),
    timezone: ianaTimezoneSchema,
    specialty: z.string().trim().min(1).max(80).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.role === 'DOCTOR' && !data.specialty) {
      ctx.addIssue({
        code: 'custom',
        path: ['specialty'],
        message: 'Specialty is required when registering as a DOCTOR',
      });
    }
  });

export const loginBodySchema = z.strictObject({
  email: emailSchema,
  password: z.string().min(1, 'Password is required').max(128),
});

export type RegisterBody = z.infer<typeof registerBodySchema>;
export type LoginBody = z.infer<typeof loginBodySchema>;
