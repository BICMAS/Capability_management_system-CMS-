import { verifyAccessToken } from '../lib/jwt.js';
import { prisma } from '../lib/prisma.js';
import { effectivePermissions } from '../lib/permissions.js';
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

  const user = await prisma.user.findUnique({
    where: { id: payload.sub },
    select: {
      id: true,
      organisationId: true,
      isSuperAdmin: true,
      isActive: true,
      organisation: { select: { isActive: true, features: true } },
      role: { select: { isSystem: true, permissions: true } },
    },
  });

  if (!user || !user.isActive || (user.organisation && !user.organisation.isActive)) {
    return next(AppError.unauthorized('Account is no longer active'));
  }

  // Tenant usage for the super admin dashboard (super admins have no organisation and are not counted).
  recordRequest(user.organisationId);

  req.auth = {
    userId: user.id,
    organisationId: user.organisationId,
    isSuperAdmin: user.isSuperAdmin,
    isOrgAdmin: Boolean(user.role?.isSystem),
    permissions: effectivePermissions(user.role),
    features: user.organisation?.features ?? [],
  };
  return next();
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
