import { prisma } from '../../lib/prisma.js';
import { hashPassword, verifyPassword, DUMMY_PASSWORD_HASH } from '../../lib/password.js';
import { signAccessToken, accessTokenTtlSeconds } from '../../lib/jwt.js';
import { hashToken } from '../../lib/invites.js';
import { effectivePermissions } from '../../lib/permissions.js';
import { AppError } from '../../utils/AppError.js';

// One message for every login failure, so callers cannot tell which emails exist.
const INVALID_CREDENTIALS = 'Invalid email or password';

const userSelect = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
  isSuperAdmin: true,
  isActive: true,
  passwordHash: true,
  organisationId: true,
  lastLoginAt: true,
  organisation: {
    select: { id: true, name: true, slug: true, isActive: true, subscriptionTier: true, features: true },
  },
  role: { select: { id: true, name: true, isSystem: true, permissions: true } },
  employee: { select: { id: true, removedAt: true } },
};

/** Shapes a user record for API responses (never includes the password hash). */
export function toPublicUser(user) {
  return {
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    isSuperAdmin: user.isSuperAdmin,
    lastLoginAt: user.lastLoginAt,
    organisation: user.organisation
      ? {
          id: user.organisation.id,
          name: user.organisation.name,
          slug: user.organisation.slug,
          subscriptionTier: user.organisation.subscriptionTier,
          // Feature keys switched on for this organisation, so the app can show or hide modules.
          features: user.organisation.features,
        }
      : null,
    role: user.role ? { id: user.role.id, name: user.role.name, isSystem: user.role.isSystem } : null,
    permissions: effectivePermissions(user.role),
    // The employee record this account belongs to (null if none): who the AI service is coaching.
    employeeId: user.employee && !user.employee.removedAt ? user.employee.id : null,
  };
}

function invalidTokenError() {
  return new AppError(
    400,
    'INVALID_TOKEN',
    'This link is invalid or has expired. Ask your administrator to send a new invite.',
  );
}

function isDisabled(user) {
  return !user.isActive || (user.organisation && !user.organisation.isActive);
}

export async function login({ email, password }) {
  const user = await prisma.user.findUnique({ where: { email }, select: userSelect });

  // Always run a bcrypt comparison so response time does not reveal whether the email exists.
  const passwordOk = await verifyPassword(password, user?.passwordHash ?? DUMMY_PASSWORD_HASH);

  // Invited users have no password until they use their email link, so they fail here too.
  if (!user || !user.passwordHash || !passwordOk) {
    throw new AppError(401, 'INVALID_CREDENTIALS', INVALID_CREDENTIALS);
  }

  if (isDisabled(user)) {
    throw new AppError(
      403,
      'ACCOUNT_DISABLED',
      'This account has been disabled. Contact your administrator.',
    );
  }

  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { lastLoginAt: new Date() },
    select: userSelect,
  });

  const accessToken = signAccessToken(updated);

  return {
    accessToken,
    tokenType: 'Bearer',
    expiresIn: accessTokenTtlSeconds(accessToken),
    user: toPublicUser(updated),
  };
}

/** Loads the signed-in user, re-checking that the account is still active. */
export async function getCurrentUser(userId) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: userSelect });
  if (!user || isDisabled(user)) {
    throw AppError.unauthorized('Account is no longer active');
  }
  return toPublicUser(user);
}

/** Sets a password from an invite link. The link works once and only until it expires. */
export async function setPassword({ token, password }) {
  const record = await prisma.passwordSetupToken.findUnique({
    where: { tokenHash: hashToken(token) },
    select: { id: true, userId: true, expiresAt: true, usedAt: true, user: { select: userSelect } },
  });

  if (!record || record.usedAt || record.expiresAt <= new Date()) throw invalidTokenError();
  if (isDisabled(record.user)) {
    throw new AppError(
      403,
      'ACCOUNT_DISABLED',
      'This account has been disabled. Contact your administrator.',
    );
  }

  const passwordHash = await hashPassword(password);
  await prisma.$transaction(async (tx) => {
    const now = new Date();
    // Claim the token atomically so two simultaneous submissions cannot both succeed.
    const claimed = await tx.passwordSetupToken.updateMany({
      where: { id: record.id, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (claimed.count === 0) throw invalidTokenError();

    await tx.user.update({ where: { id: record.userId }, data: { passwordHash } });
    // Any other outstanding links for this user stop working too.
    await tx.passwordSetupToken.updateMany({
      where: { userId: record.userId, usedAt: null },
      data: { usedAt: now },
    });
  });

  return { email: record.user.email };
}
