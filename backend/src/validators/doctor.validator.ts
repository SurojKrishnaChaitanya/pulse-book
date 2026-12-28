import { IANAZone } from 'luxon';
import { Types } from 'mongoose';
import { z } from 'zod';

export const objectIdSchema = z
  .string()
  .trim()
  .refine((val) => Types.ObjectId.isValid(val), 'Must be a valid identifier');

export const ianaTimezoneSchema = z
  .string()
  .trim()
  .min(1, 'Timezone is required')
  .refine((tz) => IANAZone.isValidZone(tz), 'Must be a valid IANA timezone');

const utcIsoDatetimeSchema = z
  .string()
  .trim()
  .refine((val) => {
    if (!val.endsWith('Z')) {
      return false;
    }
    const parsed = Date.parse(val);
    return !Number.isNaN(parsed);
  }, 'Must be a valid UTC ISO-8601 timestamp ending with Z');

export const MAX_SLOT_RANGE_DAYS = 31;

export const doctorIdParamsSchema = z.object({
  doctorId: objectIdSchema,
});

export const updateDoctorProfileBodySchema = z.strictObject({
  timezone: ianaTimezoneSchema,
  specialty: z.string().trim().min(1, 'Specialty is required').max(80),
  bio: z.string().max(2000),
});

export const listDoctorsQuerySchema = z.object({
  specialty: z.string().trim().max(80).optional(),
  cursor: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const getDoctorSlotsQuerySchema = z
  .object({
    from: utcIsoDatetimeSchema,
    to: utcIsoDatetimeSchema,
  })
  .superRefine((data, ctx) => {
    const fromMs = Date.parse(data.from);
    const toMs = Date.parse(data.to);
    if (toMs <= fromMs) {
      ctx.addIssue({
        code: 'custom',
        path: ['to'],
        message: '"to" must be strictly after "from"',
      });
      return;
    }
    const maxRangeMs = MAX_SLOT_RANGE_DAYS * 86_400_000;
    if (toMs - fromMs > maxRangeMs) {
      ctx.addIssue({
        code: 'custom',
        path: ['to'],
        message: `Date range must not exceed ${MAX_SLOT_RANGE_DAYS} days`,
      });
    }
  });

export type DoctorIdParams = z.infer<typeof doctorIdParamsSchema>;
export type UpdateDoctorProfileBody = z.infer<typeof updateDoctorProfileBodySchema>;
export type ListDoctorsQuery = z.infer<typeof listDoctorsQuerySchema>;
export type GetDoctorSlotsQuery = z.infer<typeof getDoctorSlotsQuerySchema>;
