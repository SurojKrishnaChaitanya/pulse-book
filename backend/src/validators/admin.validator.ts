import { z } from 'zod';
import { AUDIT_ACTIONS, AUDIT_ENTITY_TYPES, VERIFICATION } from '../types/domain.js';
import { objectIdSchema } from './doctor.validator.js';

const utcIsoDatetimeSchema = z
  .string()
  .trim()
  .refine((val) => val.endsWith('Z') && !Number.isNaN(Date.parse(val)), {
    message: 'Must be a valid UTC ISO-8601 timestamp ending with Z',
  });

export const adminListDoctorsQuerySchema = z.object({
  status: z.enum(VERIFICATION).optional(),
  cursor: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const adminVerifyDoctorBodySchema = z.strictObject({
  status: z.enum(VERIFICATION),
  reason: z.string().trim().max(500).optional(),
});

export const adminAuditLogsQuerySchema = z.object({
  entityType: z.enum(AUDIT_ENTITY_TYPES).optional(),
  entityId: objectIdSchema.optional(),
  action: z.enum(AUDIT_ACTIONS).optional(),
  actorId: objectIdSchema.optional(),
  cursor: z.string().trim().max(400).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const adminMetricsQuerySchema = z
  .object({
    from: utcIsoDatetimeSchema.optional(),
    to: utcIsoDatetimeSchema.optional(),
  })
  .superRefine((data, ctx) => {
    if (data.from && data.to && Date.parse(data.to) < Date.parse(data.from)) {
      ctx.addIssue({
        code: 'custom',
        path: ['to'],
        message: '"to" must be on or after "from"',
      });
    }
  });

export type AdminListDoctorsQuery = z.infer<typeof adminListDoctorsQuerySchema>;
export type AdminVerifyDoctorBody = z.infer<typeof adminVerifyDoctorBodySchema>;
export type AdminAuditLogsQuery = z.infer<typeof adminAuditLogsQuerySchema>;
export type AdminMetricsQuery = z.infer<typeof adminMetricsQuerySchema>;
