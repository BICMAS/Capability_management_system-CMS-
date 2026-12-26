import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';

import { validate } from '../../middleware/validate.js';
import { authenticate } from '../../middleware/auth.js';
import { AppError } from '../../utils/AppError.js';
import { env } from '../../config/env.js';
import {
  loginSchema,
  setPasswordSchema,
  forgotPasswordSchema,
  logoutSchema,
  mfaVerifySchema,
  mfaResendSchema,
  backupCodesSchema,
  microsoftStartQuery,
  microsoftCallbackSchema,
  ssoSettingsSchema,
} from './auth.schemas.js';
import * as controller from './auth.controller.js';

export const authRouter = Router();

// Slow down password and token guessing: 10 attempts per 15 minutes per IP.
const attemptLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  skip: () => env.isTest,
  handler: (_req, _res, next) =>
    next(new AppError(429, 'TOO_MANY_REQUESTS', 'Too many attempts. Try again in a few minutes.')),
});

// POST /api/v1/auth/login  { email, password } -> { accessToken, tokenType, expiresIn, user }
//   or, when the organisation requires a code: { mfaRequired: true, mfaToken, expiresIn, delivery, resendAfter }
authRouter.post('/login', attemptLimiter, validate({ body: loginSchema }), controller.login);

// POST /api/v1/auth/set-password  { token, password } -> { message, email }  (token from the invite email)
authRouter.post(
  '/set-password',
  attemptLimiter,
  validate({ body: setPasswordSchema }),
  controller.setPassword,
);

// GET /api/v1/auth/me  (Authorization: Bearer <token>) -> { user }
authRouter.get('/me', authenticate, controller.me);

// POST /api/v1/auth/forgot-password  { email } -> { message }  (same answer whether or not the email exists)
authRouter.post(
  '/forgot-password',
  attemptLimiter,
  validate({ body: forgotPasswordSchema }),
  controller.forgotPassword,
);

// POST /api/v1/auth/reset-password  { token, password } -> { message, email }  (token from the reset email)
authRouter.post(
  '/reset-password',
  attemptLimiter,
  validate({ body: setPasswordSchema }),
  controller.resetPassword,
);

// POST /api/v1/auth/logout  { everywhere? } -> 204  (cancels this token; everywhere: all of the user's tokens)
authRouter.post('/logout', authenticate, validate({ body: logoutSchema }), controller.logout);

// POST /api/v1/auth/mfa/verify  { mfaToken, code } or { mfaToken, backupCode } -> same as a successful login
authRouter.post('/mfa/verify', attemptLimiter, validate({ body: mfaVerifySchema }), controller.verifyMfa);

// POST /api/v1/auth/mfa/resend  { mfaToken } -> { mfaRequired, mfaToken, expiresIn, delivery, resendAfter }
authRouter.post('/mfa/resend', attemptLimiter, validate({ body: mfaResendSchema }), controller.resendMfa);

// GET /api/v1/auth/mfa/backup-codes -> { total, remaining, createdAt }  (the codes are never shown again)
authRouter.get('/mfa/backup-codes', authenticate, controller.backupCodeStatus);

// POST /api/v1/auth/mfa/backup-codes  { password } -> 201 { codes: ["XXXX-XXXX-XXXX", ...10], createdAt }
//   Shown once; replaces any earlier codes. Each signs in once in place of the emailed code.
authRouter.post(
  '/mfa/backup-codes',
  attemptLimiter,
  authenticate,
  validate({ body: backupCodesSchema }),
  controller.createBackupCodes,
);

// GET /api/v1/auth/microsoft/start?org=<slug> | ?email=<email>  [&redirect=true] -> { url } or 302
authRouter.get(
  '/microsoft/start',
  attemptLimiter,
  validate({ query: microsoftStartQuery }),
  controller.microsoftStart,
);

// POST /api/v1/auth/microsoft/callback  { code, state } -> same as a successful login
authRouter.post(
  '/microsoft/callback',
  attemptLimiter,
  validate({ body: microsoftCallbackSchema }),
  controller.microsoftCallback,
);

// The organisation's sign-in settings, org admin only. Mounted at /api/v1/org/sso.
export const ssoRouter = Router();
ssoRouter.use(authenticate, (req, _res, next) =>
  next(req.auth.organisationId && req.auth.isOrgAdmin ? undefined : AppError.forbidden()),
);
// GET /api/v1/org/sso -> { settings: { microsoft: { enabled, tenantId, available, redirectUri }, mfaRequired } }
ssoRouter.get('/', controller.getSso);
// PUT /api/v1/org/sso  { microsoft?: { enabled?, tenantId? }, mfaRequired? } -> { settings }
ssoRouter.put('/', validate({ body: ssoSettingsSchema }), controller.updateSso);
