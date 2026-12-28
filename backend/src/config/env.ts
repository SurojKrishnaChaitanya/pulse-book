import dotenv from 'dotenv';
import { z } from 'zod';
import { PLACEHOLDER_JWT_SECRET } from './constants.js';

const booleanString = z.enum(['true', 'false']).transform((val) => val === 'true');

const corsOriginsSchema = z
  .string()
  .min(1, 'CORS_ORIGINS is required')
  .transform((val) =>
    val
      .split(',')
      .map((origin) => origin.trim())
      .filter((origin) => origin.length > 0),
  )
  .refine((origins) => origins.length > 0, 'CORS_ORIGINS must contain at least one origin')
  .refine((origins) => !origins.includes('*'), 'CORS_ORIGINS must never contain wildcard *');

const durationSchema = z
  .string()
  .regex(/^\d+[smhd]$/, 'Duration must match <positive-integer><s|m|h|d>');

const rawEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  MONGODB_URI: z.string().min(1, 'MONGODB_URI is required'),
  REDIS_URL: z.string().min(1, 'REDIS_URL is required'),
  REDIS_KEY_PREFIX: z.string().min(1).default('pb:dev:'),

  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_ACCESS_TTL: durationSchema.default('15m'),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(7),
  COOKIE_SECURE: booleanString.default(false),
  CORS_ORIGINS: corsOriginsSchema,
  TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(0),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),

  HOLD_TTL_SECONDS: z.coerce.number().int().min(1).default(300),
  CANCELLATION_WINDOW_MINUTES: z.coerce.number().int().min(0).default(120),
  BOOKING_MIN_LEAD_MINUTES: z.coerce.number().int().min(0).default(10),
  BOOKING_MAX_ADVANCE_DAYS: z.coerce.number().int().min(1).default(60),
  IDEMPOTENCY_TTL_SECONDS: z.coerce.number().int().min(1).default(86400),
  IDEMPOTENCY_LOCK_TTL_SECONDS: z.coerce.number().int().min(1).default(30),
  SWEEPER_INTERVAL_MS: z.coerce.number().int().min(1000).default(60000),

  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(60000),
  RATE_LIMIT_GLOBAL_MAX: z.coerce.number().int().min(1).default(300),
  RATE_LIMIT_AUTH_MAX: z.coerce.number().int().min(1).default(10),
  RATE_LIMIT_BOOKING_MAX: z.coerce.number().int().min(1).default(20),

  SMTP_HOST: z.string().default('smtp.ethereal.email'),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_USER: z.string().default(''),
  SMTP_PASS: z.string().default(''),
  EMAIL_FROM: z.string().default('PulseBook <no-reply@pulsebook.local>'),

  SEED_ADMIN_EMAIL: z.string().default('admin@pulsebook.local'),
  SEED_ADMIN_PASSWORD: z.string().default(''),
});

const envSchema = rawEnvSchema.superRefine((data, ctx) => {
  if (data.NODE_ENV === 'production') {
    if (!data.COOKIE_SECURE) {
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_SECURE'],
        message: 'COOKIE_SECURE must be true in production',
      });
    }
    if (data.JWT_ACCESS_SECRET === PLACEHOLDER_JWT_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['JWT_ACCESS_SECRET'],
        message: 'JWT_ACCESS_SECRET must not use the default placeholder in production',
      });
    }
  }
});

export type AppEnv = z.infer<typeof envSchema>;

export function loadEnv(raw: Record<string, string | undefined>): AppEnv {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    const formatted = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${formatted}`);
  }
  return result.data;
}

let cachedEnv: AppEnv | null = null;

export function loadDotenvIfPresent(): void {
  // Never override variables already injected by the process/test runner.
  dotenv.config({ path: '../.env', override: false });
  dotenv.config({ path: '.env', override: false });
}

export function getEnv(): AppEnv {
  if (!cachedEnv) {
    loadDotenvIfPresent();
    cachedEnv = loadEnv(process.env);
  }
  return cachedEnv;
}

export function resetEnvCache(): void {
  cachedEnv = null;
}
