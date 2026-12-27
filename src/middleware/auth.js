import { verifyAccessToken } from '../lib/jwt.js';
import { prisma } from '../lib/prisma.js';
import { effectivePermissions, PERMISSION_KEYS } from '../lib/permissions.js';
import { AppError } from '../utils/AppError.js';
import { recordRequest } from '../lib/usageMeter.js';

/**
 * Requires a valid "Authorization: Bearer <token>" header for an active account.
 * Loads the user's current role from the database so role changes and deactivations apply immediately.
 * Sets req.auth = { userId, organisationId, isSuperAdmin, isOrgAdmin, permissions, features }.
 */
export async function authenticate(req, _res, next) {
  const header = req.headers.authorization ?? '';
  const [scheme, token] = header.split(' ');

  if (scheme !== 'Bearer' || !token) {
    return next(AppError.unauthorized('Missing or malformed Authorization header'));
  }

  let payload;
  try {
    payload = verifyAccessToken(token);
  } catch (err) {
    const message = err.name === 'TokenExpiredError' ? 'Token has expired' : 'Invalid token';
    return next(AppError.unauthorized(message));
  }

  try {
    req.auth = await authFor(payload, req);
  } catch (err) {
    return next(err);
  }
  return next();
}

/**
 * The signed-in user of a verified token payload ({ sub, jti, iat, exp, sup }), as req.auth.
 * Throws 401 when the account is inactive, the token was signed out or predates a password change,
 * or its support session has ended. Also used for tokens exchanged for the AI service (BE-002).
 */
export async function authFor(payload, req) {
  const user = await prisma.user.findUnique({
    where: { id: payload.sub },
    select: {
      id: true,
      organisationId: true,
      isSuperAdmin: true,
      isActive: true,
      organisation: { select: { isActive: true, features: true } },
      role: { select: { isSystem: true, permissions: true } },
      tokensValidAfter: true,
      // Signed out? (Only this token's ID is looked up.)
      revokedTokens: payload.jti ? { where: { jti: payload.jti }, select: { jti: true }, take: 1 } : false,
    },
  });

  if (!user || !user.isActive || (user.organisation && !user.organisation.isActive)) {
    throw AppError.unauthorized('Account is no longer active');
  }
  if (user.revokedTokens?.length) throw AppError.unauthorized('You have signed out. Sign in again.');
  // Tokens issued before a password reset stop working (iat is in whole seconds).
  if (
    user.tokensValidAfter &&
    payload.iat * 1000 < Math.floor(user.tokensValidAfter.getTime() / 1000) * 1000
  ) {
    throw AppError.unauthorized('Your password was changed. Sign in again.');
  }

  // A super admin's support session token: acts inside one tenant until the session ends.
  if (payload.sup) return supportSession(req, payload, user);

  // Tenant usage for the super admin dashboard (super admins have no organisation and are not counted).
  recordRequest(user.organisationId);

  return {
    userId: user.id,
    token: { jti: payload.jti ?? null, exp: payload.exp },
    organisationId: user.organisationId,
    isSuperAdmin: user.isSuperAdmin,
    isOrgAdmin: Boolean(user.role?.isSystem),
    permissions: effectivePermissions(user.role),
    features: user.organisation?.features ?? [],
  };
}

const READ_METHODS = ['GET', 'HEAD', 'OPTIONS'];

/**
 * Support access (POST /platform/support/sessions): the super admin sees the tenant as its
 * organisation admin would. A read_only session can't change anything; every request is audited
 * with the session id. Ending or expiring the session stops the token.
 */
async function supportSession(req, payload, user) {
  const session = await prisma.supportSession.findUnique({
    where: { id: payload.sup },
    select: {
      id: true,
      organisationId: true,
      superAdminId: true,
      access: true,
      expiresAt: true,
      endedAt: true,
      organisation: { select: { isActive: true, features: true } },
    },
  });
  if (
    !session ||
    !user.isSuperAdmin ||
    session.superAdminId !== user.id ||
    session.endedAt ||
    session.expiresAt <= new Date()
  ) {
    throw AppError.unauthorized('This support session has ended');
  }
  const auth = {
    userId: user.id,
    token: { jti: payload.jti ?? null, exp: payload.exp },
    organisationId: session.organisationId,
    isSuperAdmin: false,
    isOrgAdmin: true,
    permissions: [...PERMISSION_KEYS],
    features: session.organisation.features,
    supportSessionId: session.id,
    supportAccess: session.access,
  };
  // Checked after req.auth is set, so the refused attempt is audited against the session.
  const path = req.originalUrl.split('?')[0];
  if (
    session.access === 'read_only' &&
    !READ_METHODS.includes(req.method) &&
    path !== '/api/v1/auth/logout'
  ) {
    req.auth = auth;
    throw new AppError(403, 'SUPPORT_READ_ONLY', 'This support session is read-only');
  }
  return auth;
}

/** Restricts a route to platform super admins. Use after authenticate. */
export function requireSuperAdmin(req, _res, next) {
  if (!req.auth) return next(AppError.unauthorized());
  if (!req.auth.isSuperAdmin) return next(AppError.forbidden());
  return next();
}

/**
 * Restricts a route to organisation users whose role grants every listed permission.
 * Example: router.post('/roles', authenticate, requirePermission('roles.manage'), ...)
 */
export function requirePermission(...permissions) {
  return (req, _res, next) => {
    if (!req.auth) return next(AppError.unauthorized());
    if (!req.auth.organisationId || !permissions.every((p) => req.auth.permissions.includes(p))) {
      return next(AppError.forbidden());
    }
    return next();
  };
}

/**
 * Restricts a route to organisations that have a feature switched on (see src/lib/subscriptionTiers.js).
 * Example: router.use(authenticate, requireFeature('ai_coaching'))
 */
export function requireFeature(feature) {
  return (req, _res, next) => {
    if (!req.auth) return next(AppError.unauthorized());
    if (!req.auth.features.includes(feature)) {
      return next(
        new AppError(403, 'FEATURE_NOT_ENABLED', "This feature is not part of your organisation's plan"),
      );
    }
    return next();
  };
}
