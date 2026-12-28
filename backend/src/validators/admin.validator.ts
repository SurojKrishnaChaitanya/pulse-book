import { z } from 'zod';
import { VERIFICATION } from '../types/domain.js';

export const adminListDoctorsQuerySchema = z.object({
  status: z.enum(VERIFICATION).optional(),
  cursor: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const adminVerifyDoctorBodySchema = z.strictObject({
  status: z.enum(VERIFICATION),
  reason: z.string().trim().max(500).optional(),
});

export type AdminListDoctorsQuery = z.infer<typeof adminListDoctorsQuerySchema>;
export type AdminVerifyDoctorBody = z.infer<typeof adminVerifyDoctorBodySchema>;
