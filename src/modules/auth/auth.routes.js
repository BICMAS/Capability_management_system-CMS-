import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';

import { validate } from '../../middleware/validate.js';
import { authenticate } from '../../middleware/auth.js';
import { AppError } from '../../utils/AppError.js';
import { env } from '../../config/env.js';
import { loginSchema, setPasswordSchema } from './auth.schemas.js';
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
