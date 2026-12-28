import { prisma } from '../lib/prisma.js';
import { logger } from '../lib/logger.js';
import { env } from '../config/env.js';

/** Sign-in requests are audited even though nobody is signed in yet (with the email given). */
const SIGN_IN_PATHS = new Set([
  '/api/v1/auth/login',
  '/api/v1/auth/mfa/verify',
  '/api/v1/auth/microsoft/callback',
  '/api/v1/auth/forgot-password',
  '/api/v1/auth/reset-password',
  '/api/v1/auth/set-password',
  '/api/ai/v1/oauth/token', // tokens for the AI service (BE-002, BE-003)
]);
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Records every change made through the API by a signed-in user, everything a support session
 * does (reads included), and every sign-in attempt, once the response is sent. Never blocks or fails
 * the request. Request bodies are not stored.
 */
export function audit(req, res, next) {
  if (env.isTest) return next();
  const path = req.originalUrl.split('?')[0];
  res.on('finish', () => {
    const auth = req.auth;
    const signIn = SIGN_IN_PATHS.has(path);
    // Reads are recorded only for support sessions, so a tenant can see what support looked at.
    if (READ_METHODS.has(req.method) && !auth?.supportSessionId) return;
    if (!auth && !signIn) return;
    const email =
      typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase().slice(0, 254) : null;
    prisma.auditLog
      .create({
        data: {
          organisationId: auth?.organisationId ?? null,
          actorUserId: auth?.userId ?? null,
          actorEmail: auth ? null : email,
          supportSessionId: auth?.supportSessionId ?? null,
          method: req.method,
          path: path.slice(0, 500),
          status: res.statusCode,
          ip: req.ip ?? null,
          userAgent: req.headers['user-agent']?.slice(0, 300) ?? null,
        },
      })
      .catch((err) => logger.error({ err }, 'Failed to write the audit log'));
  });
  return next();
}
