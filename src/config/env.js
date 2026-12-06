import 'dotenv/config';
import { z } from 'zod';

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(4000),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    DATABASE_URL: z.string().url(),
    JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
    JWT_EXPIRES_IN: z.string().default('1h'),
    // Base URL of the web app; invite emails link to `${APP_URL}/set-password?token=...`.
    APP_URL: z.string().url().default('http://localhost:3000'),
    // e.g. smtps://user:pass@smtp.example.com:465. When unset (local dev), emails are written to the log.
    SMTP_URL: z.string().url().optional(),
    MAIL_FROM: z.string().default('BICMAS <no-reply@bicmasinstitute.com>'),
    INVITE_TTL_HOURS: z.coerce.number().int().positive().default(72),
    // AI service that generates role skills profiles. When unset, "Generate & Review" returns 503.
    AI_SERVICE_URL: z.string().url().optional(),
    // Path of its profile generation endpoint, appended to AI_SERVICE_URL.
    AI_PROFILE_GENERATE_PATH: z.string().startsWith('/').default('/v1/role-profiles/generate'),
    // Sent as "Authorization: Bearer <key>" when set.
    AI_SERVICE_KEY: z.string().optional(),
    AI_TIMEOUT_MS: z.coerce.number().int().positive().default(120000),
  })
  .refine((e) => e.NODE_ENV !== 'production' || e.SMTP_URL, {
    path: ['SMTP_URL'],
    message: 'SMTP_URL is required in production so invite emails are delivered',
  });

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  // Fail fast at startup with a readable list of what is wrong.
  const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
  throw new Error(`Invalid environment configuration:\n${issues}`);
}

export const env = Object.freeze({
  ...parsed.data,
  isProduction: parsed.data.NODE_ENV === 'production',
  isTest: parsed.data.NODE_ENV === 'test',
});
