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
    // How long candidates who agree to be kept on file stay in the CV bank before automatic deletion.
    CV_BANK_MONTHS: z.coerce.number().int().min(1).max(36).default(12),
    // AI service that generates role skills profiles. When unset, "Generate & Review" returns 503.
    AI_SERVICE_URL: z.string().url().optional(),
    // Path of its profile generation endpoint, appended to AI_SERVICE_URL.
    AI_PROFILE_GENERATE_PATH: z.string().startsWith('/').default('/v1/role-profiles/generate'),
    // Only used when a call has no user token; the AI service expects the signed-in user's token.
    AI_SERVICE_KEY: z.string().optional(),
    AI_TIMEOUT_MS: z.coerce.number().int().positive().default(120000),
    // Tokens BCMS issues for the AI service (BE-001 … BE-006), signed with an EC P-256 key pair
    // separate from JWT_SECRET: people's sign-in does not use it. PEM, with "\n" for line breaks
    // allowed. Unset: the JWKS is empty and the token endpoints answer 503.
    AI_SIGNING_KEY: z.string().optional(),
    // The key used before the current one: its public half stays in the JWKS while tokens it
    // signed are still in use. It never signs.
    AI_SIGNING_KEY_PREVIOUS: z.string().optional(),
    AI_TOKEN_ISSUER: z.string().min(1).default('bcms'),
    // The AI service's own credentials at POST /api/ai/v1/oauth/token (BE-002, BE-003). Unset: 503.
    AI_CLIENT_ID: z.string().min(1).optional(),
    AI_CLIENT_SECRET: z.string().min(32, 'AI_CLIENT_SECRET must be at least 32 characters').optional(),
    // The audience of tokens BCMS issues for its own /api/ai/v1 (exchanged and service tokens).
    AI_API_AUDIENCE: z.string().min(1).default('bcms'),
    // The audience the AI service checks on tokens it is given directly: candidate role-play tokens
    // (BE-006) carry it as well as AI_API_AUDIENCE. Unset: AI_API_AUDIENCE only.
    AI_SERVICE_AUDIENCE: z.string().min(1).optional(),
    // Where BCMS sends events to the AI service (BE-080): its POST /v1/events URL, and the shared
    // secret each delivery is signed with (the AI service's WEBHOOK_SECRET). Unset: no events.
    AI_EVENTS_URL: z.url().optional(),
    AI_WEBHOOK_SECRET: z.string().min(32, 'AI_WEBHOOK_SECRET must be at least 32 characters').optional(),
    // Who makes the video avatar: heygen (HeyGen LiveAvatar) or simli. Unset = heygen.
    AVATAR_PROVIDER: z.enum(['heygen', 'simli']).default('heygen'),
    // Simli. Without the key and a face, POST /avatar/sessions returns 503. With both _FEMALE and
    // _MALE set, a coach session uses the face of the coach the person chose; otherwise SIMLI_FACE_ID.
    SIMLI_API_KEY: z.string().optional(),
    SIMLI_FACE_ID: z.string().optional(),
    SIMLI_FACE_ID_FEMALE: z.string().optional(),
    SIMLI_FACE_ID_MALE: z.string().optional(),
    // A background uploaded to Simli (POST /assets/backgrounds), shown behind every Simli face instead of
    // the face photo's own. Trinity-2 faces only; others ignore it. Unset: the photo's own background.
    SIMLI_BACKGROUND_ID: z
      .uuid('SIMLI_BACKGROUND_ID must be the id Simli gave the uploaded background')
      .optional(),
    SIMLI_URL: z.string().url().default('https://api.simli.ai'),
    // HeyGen LiveAvatar video avatar. When the key is unset, POST /avatar/sessions returns 503.
    LIVEAVATAR_API_KEY: z.string().optional(),
    LIVEAVATAR_AVATAR_ID: z.string().optional(),
    LIVEAVATAR_URL: z.string().url().default('https://api.liveavatar.com'),
    // Free test sessions of about a minute with HeyGen's test avatar.
    LIVEAVATAR_SANDBOX: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    // Video minutes each person may start per calendar month (UTC).
    AVATAR_MONTHLY_MINUTES: z.coerce.number().int().min(0).default(120),
    // Forgot-password links and sign-in codes.
    RESET_TTL_MINUTES: z.coerce.number().int().positive().default(60),
    MFA_CODE_TTL_MINUTES: z.coerce.number().int().positive().default(10),
    // Microsoft (Entra ID) sign-in: one multi-tenant app registration for BICMAS.
    MICROSOFT_CLIENT_ID: z.string().optional(),
    MICROSOFT_CLIENT_SECRET: z.string().optional(),
    // Where Microsoft sends the user back: a web app page that posts { code, state } to the API.
    // Default: APP_URL + /auth/microsoft/callback
    MICROSOFT_REDIRECT_URI: z.string().url().optional(),
    MICROSOFT_LOGIN_URL: z.string().url().default('https://login.microsoftonline.com'),
  })
  .refine((e) => Boolean(e.AI_CLIENT_ID) === Boolean(e.AI_CLIENT_SECRET), {
    path: ['AI_CLIENT_SECRET'],
    message: 'Set AI_CLIENT_ID and AI_CLIENT_SECRET together',
  })
  .refine((e) => Boolean(e.AI_EVENTS_URL) === Boolean(e.AI_WEBHOOK_SECRET), {
    path: ['AI_WEBHOOK_SECRET'],
    message: 'Set AI_EVENTS_URL and AI_WEBHOOK_SECRET together',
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
