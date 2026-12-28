import { DateTime } from 'luxon';
import { z } from 'zod';
import { HHMM_REGEX } from '../models/availabilityRule.model.js';
import { DATE_REGEX } from '../models/scheduleOverride.model.js';
import { timeToMinutes, windowsOverlap } from '../utils/slotEngine.js';
import { objectIdSchema } from './doctor.validator.js';

export const MAX_OVERRIDE_DAYS = 90;

const calendarDateSchema = z
  .string()
  .trim()
  .regex(DATE_REGEX, 'Date must be formatted as YYYY-MM-DD')
  .refine((val) => {
    const dt = DateTime.fromISO(val, { zone: 'UTC' });
    return dt.isValid && dt.toISODate() === val;
  }, 'Must be a valid calendar date');

const hhmmSchema = z.string().trim().regex(HHMM_REGEX, 'Time must be formatted as HH:mm');

export const timeWindowSchema = z
  .strictObject({
    startTime: hhmmSchema,
    endTime: hhmmSchema,
    slotDurationMinutes: z.number().int().min(5).max(240),
    bufferMinutes: z.number().int().min(0).max(120).default(0),
  })
  .superRefine((data, ctx) => {
    if (timeToMinutes(data.endTime) <= timeToMinutes(data.startTime)) {
      ctx.addIssue({
        code: 'custom',
        path: ['endTime'],
        message: 'endTime must be strictly after startTime (overnight windows are not allowed)',
      });
    }
  });

export const createRuleBodySchema = z
  .strictObject({
    dayOfWeek: z.number().int().min(0).max(6),
    startTime: hhmmSchema,
    endTime: hhmmSchema,
    slotDurationMinutes: z.number().int().min(5).max(240),
    bufferMinutes: z.number().int().min(0).max(120).default(0),
  })
  .superRefine((data, ctx) => {
    if (timeToMinutes(data.endTime) <= timeToMinutes(data.startTime)) {
      ctx.addIssue({
        code: 'custom',
        path: ['endTime'],
        message: 'endTime must be strictly after startTime (overnight windows are not allowed)',
      });
    }
  });

export const updateRuleBodySchema = z
  .strictObject({
    dayOfWeek: z.number().int().min(0).max(6).optional(),
    startTime: hhmmSchema.optional(),
    endTime: hhmmSchema.optional(),
    slotDurationMinutes: z.number().int().min(5).max(240).optional(),
    bufferMinutes: z.number().int().min(0).max(120).optional(),
  })
  .refine((data) => Object.values(data).some((v) => v !== undefined), {
    message: 'At least one field must be provided for update',
  });

export const ruleIdParamsSchema = z.object({
  ruleId: objectIdSchema,
});

export const overrideIdParamsSchema = z.object({
  overrideId: objectIdSchema,
});

export const listOverridesQuerySchema = z
  .object({
    from: calendarDateSchema,
    to: calendarDateSchema,
  })
  .superRefine((data, ctx) => {
    if (data.to < data.from) {
      ctx.addIssue({
        code: 'custom',
        path: ['to'],
        message: '"to" date must be on or after "from" date',
      });
    }
  });

export const createOverrideBodySchema = z
  .strictObject({
    startDate: calendarDateSchema,
    endDate: calendarDateSchema.optional(),
    isUnavailable: z.boolean(),
    windows: z.array(timeWindowSchema).default([]),
    reason: z.string().trim().max(200).optional(),
  })
  .superRefine((data, ctx) => {
    const endDate = data.endDate ?? data.startDate;
    if (endDate < data.startDate) {
      ctx.addIssue({
        code: 'custom',
        path: ['endDate'],
        message: 'endDate must be on or after startDate',
      });
    } else {
      const start = DateTime.fromISO(data.startDate, { zone: 'UTC' });
      const end = DateTime.fromISO(endDate, { zone: 'UTC' });
      const daySpan = Math.floor(end.diff(start, 'days').days) + 1;
      if (daySpan > MAX_OVERRIDE_DAYS) {
        ctx.addIssue({
          code: 'custom',
          path: ['endDate'],
          message: `Override date range cannot exceed ${MAX_OVERRIDE_DAYS} days`,
        });
      }
    }

    if (data.isUnavailable && data.windows.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['windows'],
        message: 'windows must be empty when isUnavailable is true',
      });
    }
    if (!data.isUnavailable && data.windows.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['windows'],
        message: 'At least one window is required when isUnavailable is false',
      });
    }

    // Reject overlapping windows within the same override payload.
    for (let i = 0; i < data.windows.length; i += 1) {
      const a = data.windows[i];
      if (!a) continue;
      for (let j = i + 1; j < data.windows.length; j += 1) {
        const b = data.windows[j];
        if (!b) continue;
        if (windowsOverlap(a, b)) {
          ctx.addIssue({
            code: 'custom',
            path: ['windows'],
            message: `Override windows ${a.startTime}-${a.endTime} and ${b.startTime}-${b.endTime} overlap`,
          });
          return;
        }
      }
    }
  });

export type CreateRuleBody = z.infer<typeof createRuleBodySchema>;
export type UpdateRuleBody = z.infer<typeof updateRuleBodySchema>;
export type RuleIdParams = z.infer<typeof ruleIdParamsSchema>;
export type OverrideIdParams = z.infer<typeof overrideIdParamsSchema>;
export type ListOverridesQuery = z.infer<typeof listOverridesQuerySchema>;
export type CreateOverrideBody = z.infer<typeof createOverrideBodySchema>;
