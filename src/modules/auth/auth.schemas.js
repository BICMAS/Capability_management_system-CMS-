import { z } from 'zod';

export const emailField = z
  .string({ error: 'Email is required' })
  .trim()
  .toLowerCase()
  .pipe(z.email({ error: 'Enter a valid email address' }));

export const loginSchema = z.object({
  email: emailField,
  password: z.string({ error: 'Password is required' }).min(1, 'Password is required').max(200),
});

export const setPasswordSchema = z.object({
  token: z.string({ error: 'Token is required' }).min(1, 'Token is required').max(200),
  password: z
    .string({ error: 'Password is required' })
    .min(12, 'Password must be at least 12 characters')
    .max(200),
});

export const forgotPasswordSchema = z.object({ email: emailField });

export const logoutSchema = z.object({ everywhere: z.boolean().optional() }).default({});

export const mfaVerifySchema = z
  .object({
    mfaToken: z.string({ error: 'mfaToken is required' }).min(1).max(200),
    code: z
      .string()
      .trim()
      .regex(/^\d{6}$/, 'The code is 6 digits')
      .optional(),
    // One of the user's backup codes, instead of the emailed code. Spaces and dashes are ignored.
    backupCode: z
      .string()
      .transform((v) => v.replace(/[\s-]/g, '').toUpperCase())
      .refine((v) => /^[A-Z0-9]{12}$/.test(v), 'A backup code is 12 letters and numbers')
      .optional(),
  })
  .refine((v) => Boolean(v.code) !== Boolean(v.backupCode), {
    path: ['code'],
    message: 'Enter the code (or one backup code)',
  });

export const backupCodesSchema = z.object({
  password: z.string({ error: 'Enter your password' }).min(1).max(200),
});

export const mfaResendSchema = z.object({
  mfaToken: z.string({ error: 'mfaToken is required' }).min(1).max(200),
});

export const microsoftStartQuery = z
  .object({
    org: z.string().trim().toLowerCase().min(1).max(60).optional(),
    email: emailField.optional(),
    redirect: z.enum(['true', 'false']).optional(),
  })
  .refine((q) => q.org || q.email, 'Give org (the tenant slug) or email');

export const microsoftCallbackSchema = z.object({
  code: z.string({ error: 'code is required' }).min(1).max(4000),
  state: z.string({ error: 'state is required' }).min(1).max(2000),
});

export const ssoSettingsSchema = z
  .object({
    microsoft: z
      .object({
        enabled: z.boolean().optional(),
        // The Directory (tenant) ID from Entra ID: a GUID.
        tenantId: z
          .uuid({ error: 'The Microsoft tenant ID is a GUID, e.g. 72f988bf-86f1-41af-91ab-2d7cd011db47' })
          .transform((v) => v.toLowerCase())
          .nullable()
          .optional(),
      })
      .optional(),
    mfaRequired: z.boolean().optional(),
  })
  .refine((v) => v.microsoft !== undefined || v.mfaRequired !== undefined, 'Provide at least one setting');
