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
