import { randomBytes, randomInt, randomUUID, createHash } from 'node:crypto';

import { prisma } from '../../lib/prisma.js';
import { sendMail } from '../../lib/mailer.js';
import { passwordResetEmail, signInCodeEmail } from '../../lib/emailTemplates.js';
import { logger } from '../../lib/logger.js';
import { env } from '../../config/env.js';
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
    select: {
      id: true,
      name: true,
      slug: true,
      isActive: true,
      subscriptionTier: true,
      features: true,
      mfaRequired: true,
    },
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
  return new AppError(400, 'INVALID_TOKEN', 'This link is invalid or has expired. Ask for a new one.');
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

  // The organisation asks for a code by email as well.
  if (user.organisation?.mfaRequired) return startMfa(user);
  return finishLogin(user.id);
}

/** Issues the access token: the end of every sign-in (password, code, or Microsoft). */
export async function finishLogin(userId, data = {}) {
  const updated = await prisma.user.update({
    where: { id: userId },
    data: { lastLoginAt: new Date(), ...data },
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

    // Sessions from before a password reset end.
    await tx.user.update({ where: { id: record.userId }, data: { passwordHash, tokensValidAfter: now } });
    // Any other outstanding links for this user stop working too.
    await tx.passwordSetupToken.updateMany({
      where: { userId: record.userId, usedAt: null },
      data: { usedAt: now },
    });
  });

  return { email: record.user.email };
}

// ---------------------------------------------------------------------------------------------
// Forgot password
// ---------------------------------------------------------------------------------------------

/**
 * Emails a reset link if the email belongs to an active account. The answer is the same either
 * way, and the email is sent in the background, so callers cannot tell which emails exist.
 */
export async function forgotPassword({ email }) {
  const user = await prisma.user.findUnique({ where: { email }, select: userSelect });
  if (!user || isDisabled(user)) return;
  const token = randomBytes(32).toString('base64url');
  await prisma.$transaction(async (tx) => {
    await tx.passwordSetupToken.updateMany({
      where: { userId: user.id, usedAt: null, purpose: 'reset' },
      data: { usedAt: new Date() },
    });
    await tx.passwordSetupToken.create({
      data: {
        userId: user.id,
        tokenHash: hashToken(token),
        purpose: 'reset',
        expiresAt: new Date(Date.now() + env.RESET_TTL_MINUTES * 60 * 1000),
      },
    });
  });
  const link = `${env.APP_URL}/reset-password?token=${encodeURIComponent(token)}`;
  const message = passwordResetEmail({ firstName: user.firstName, link, ttlMinutes: env.RESET_TTL_MINUTES });
  sendMail({ to: user.email, ...message }).catch((err) =>
    logger.error({ err, userId: user.id }, 'Failed to send password reset email'),
  );
}

// ---------------------------------------------------------------------------------------------
// Sign-out
// ---------------------------------------------------------------------------------------------

/** Cancels this token; with everywhere, every token the user holds. */
export async function logout(auth, { everywhere = false } = {}) {
  const now = new Date();
  if (auth.token?.jti) {
    await prisma.revokedToken.upsert({
      where: { jti: auth.token.jti },
      create: { jti: auth.token.jti, userId: auth.userId, expiresAt: new Date(auth.token.exp * 1000) },
      update: {},
    });
  }
  if (everywhere) await prisma.user.update({ where: { id: auth.userId }, data: { tokensValidAfter: now } });
  // Tidy up: cancelled tokens that have expired anyway.
  await prisma.revokedToken.deleteMany({ where: { expiresAt: { lt: now } } });
}

// ---------------------------------------------------------------------------------------------
// Sign-in codes (MFA by email)
// ---------------------------------------------------------------------------------------------

const MFA_MAX_ATTEMPTS = 5;
const MFA_MAX_SENDS = 5;
const MFA_RESEND_SECONDS = 30;

const codeHash = (challengeId, code) => createHash('sha256').update(`${challengeId}:${code}`).digest('hex');
const newCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');

// Backup codes: 12 characters from 32 with no look-alikes (60 random bits), so a fast hash is safe
// to store. Shown as XXXX-XXXX-XXXX; spaces, dashes and case don't matter when typed.
const BACKUP_CODE_COUNT = 10;
const BACKUP_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const backupHash = (userId, code) => createHash('sha256').update(`backup:${userId}:${code}`).digest('hex');
const newBackupCode = () =>
  Array.from({ length: 12 }, () => BACKUP_ALPHABET[randomInt(0, BACKUP_ALPHABET.length)]).join('');

/** How many of the user's backup codes are left (the codes themselves are never shown again). */
export async function backupCodeStatus(userId) {
  const codes = await prisma.mfaBackupCode.findMany({
    where: { userId },
    select: { usedAt: true, createdAt: true },
  });
  return {
    total: codes.length,
    remaining: codes.filter((c) => !c.usedAt).length,
    createdAt: codes[0]?.createdAt ?? null,
  };
}

/** Makes 10 new single-use codes, replacing any old ones. Needs the current password. */
export async function createBackupCodes(userId, { password }) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { passwordHash: true } });
  if (!user?.passwordHash) {
    throw new AppError(409, 'NO_PASSWORD', 'Backup codes are for signing in with a password; set one first');
  }
  if (!(await verifyPassword(password, user.passwordHash))) {
    throw new AppError(400, 'INVALID_PASSWORD', 'That password is not right');
  }
  const codes = Array.from({ length: BACKUP_CODE_COUNT }, newBackupCode);
  const createdAt = new Date();
  await prisma.$transaction([
    prisma.mfaBackupCode.deleteMany({ where: { userId } }),
    prisma.mfaBackupCode.createMany({
      data: codes.map((code) => ({ userId, codeHash: backupHash(userId, code), createdAt })),
    }),
  ]);
  logger.info({ userId }, 'Backup codes created');
  return { codes: codes.map((c) => c.match(/.{4}/g).join('-')), createdAt };
}

/** "ada@acme.com" -> "a**@acme.com" */
export function maskEmail(email) {
  const [local, domain] = email.split('@');
  return `${local[0]}${'*'.repeat(Math.max(local.length - 1, 2))}@${domain}`;
}

function sendCode(user, code) {
  const message = signInCodeEmail({ firstName: user.firstName, code, ttlMinutes: env.MFA_CODE_TTL_MINUTES });
  sendMail({ to: user.email, ...message }).catch((err) =>
    logger.error({ err, userId: user.id }, 'Failed to send sign-in code'),
  );
}

const mfaPending = (mfaToken, user) => ({
  mfaRequired: true,
  mfaToken,
  expiresIn: env.MFA_CODE_TTL_MINUTES * 60,
  delivery: { channel: 'email', to: maskEmail(user.email) },
  resendAfter: MFA_RESEND_SECONDS,
});

async function startMfa(user) {
  const mfaToken = randomBytes(32).toString('base64url');
  const code = newCode();
  const id = randomUUID();
  await prisma.mfaChallenge.create({
    data: {
      id,
      userId: user.id,
      tokenHash: hashToken(mfaToken),
      codeHash: codeHash(id, code),
      expiresAt: new Date(Date.now() + env.MFA_CODE_TTL_MINUTES * 60 * 1000),
    },
  });
  sendCode(user, code);
  return mfaPending(mfaToken, user);
}

async function openChallenge(mfaToken) {
  const challenge = await prisma.mfaChallenge.findUnique({
    where: { tokenHash: hashToken(mfaToken) },
    include: { user: { select: userSelect } },
  });
  if (!challenge || challenge.usedAt || challenge.expiresAt <= new Date()) {
    throw new AppError(400, 'MFA_EXPIRED', 'This sign-in has expired. Sign in again.');
  }
  if (isDisabled(challenge.user)) {
    throw new AppError(
      403,
      'ACCOUNT_DISABLED',
      'This account has been disabled. Contact your administrator.',
    );
  }
  return challenge;
}

/** The emailed code, or one unused backup code (which is then used up). */
export async function verifyMfa({ mfaToken, code, backupCode }) {
  const challenge = await openChallenge(mfaToken);
  // Count the attempt first, so parallel guesses cannot exceed the limit.
  const counted = await prisma.mfaChallenge.updateMany({
    where: { id: challenge.id, usedAt: null, attempts: { lt: MFA_MAX_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (counted.count === 0) {
    throw new AppError(429, 'TOO_MANY_ATTEMPTS', 'Too many wrong codes. Sign in again.');
  }
  const left = Math.max(MFA_MAX_ATTEMPTS - challenge.attempts - 1, 0);
  if (backupCode) {
    const used = await prisma.mfaBackupCode.updateMany({
      where: { userId: challenge.userId, codeHash: backupHash(challenge.userId, backupCode), usedAt: null },
      data: { usedAt: new Date() },
    });
    if (used.count === 0) {
      throw new AppError(400, 'INVALID_CODE', 'That backup code is not right, or it has been used', {
        attemptsLeft: left,
      });
    }
    logger.info({ userId: challenge.userId }, 'Signed in with a backup code');
  } else if (codeHash(challenge.id, code) !== challenge.codeHash) {
    throw new AppError(400, 'INVALID_CODE', 'That code is not right', { attemptsLeft: left });
  }
  const claimed = await prisma.mfaChallenge.updateMany({
    where: { id: challenge.id, usedAt: null },
    data: { usedAt: new Date() },
  });
  if (claimed.count === 0) throw new AppError(400, 'MFA_EXPIRED', 'This sign-in has expired. Sign in again.');
  return finishLogin(challenge.userId);
}

export async function resendMfa({ mfaToken }) {
  const challenge = await openChallenge(mfaToken);
  const wait = MFA_RESEND_SECONDS - Math.floor((Date.now() - challenge.lastSentAt.getTime()) / 1000);
  if (wait > 0) {
    throw new AppError(429, 'RESEND_TOO_SOON', `Wait ${wait} seconds before asking for another code`, {
      retryAfter: wait,
    });
  }
  if (challenge.sends >= MFA_MAX_SENDS) {
    throw new AppError(429, 'TOO_MANY_CODES', 'Too many codes sent. Sign in again.');
  }
  const code = newCode();
  await prisma.mfaChallenge.update({
    where: { id: challenge.id },
    data: {
      codeHash: codeHash(challenge.id, code),
      attempts: 0,
      sends: { increment: 1 },
      lastSentAt: new Date(),
      expiresAt: new Date(Date.now() + env.MFA_CODE_TTL_MINUTES * 60 * 1000),
    },
  });
  sendCode(challenge.user, code);
  return mfaPending(mfaToken, challenge.user);
}
