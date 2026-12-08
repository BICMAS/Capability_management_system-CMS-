import { createHash, randomBytes } from 'node:crypto';

import { prisma } from './prisma.js';
import { sendMail } from './mailer.js';
import { logger } from './logger.js';
import { env } from '../config/env.js';

/** Tokens are stored only as SHA-256 hashes, so a database leak does not expose working links. */
export function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * Creates a fresh set-password token for a user and returns the raw token.
 * Any earlier unused tokens for that user stop working. Pass a transaction client as `db`
 * to create it alongside the user.
 */
export async function issuePasswordSetupToken(userId, db = prisma) {
  const token = randomBytes(32).toString('base64url');
  await db.passwordSetupToken.updateMany({
    where: { userId, usedAt: null },
    data: { usedAt: new Date() },
  });
  await db.passwordSetupToken.create({
    data: {
      userId,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + env.INVITE_TTL_HOURS * 60 * 60 * 1000),
    },
  });
  return token;
}

/** The set-password link a token opens, e.g. `https://app.example.com/set-password?token=...`. */
export function inviteLink(token) {
  return `${env.APP_URL}/set-password?token=${encodeURIComponent(token)}`;
}

/**
 * Emails the invite link. Returns false instead of throwing if sending fails, so the
 * account still exists and the invite can be resent.
 */
export async function sendInviteEmail({ email, firstName, organisationName }, token) {
  const link = inviteLink(token);
  const text = [
    `Hi ${firstName},`,
    '',
    `You have been invited to ${organisationName} on BICMAS.`,
    `Set your password to activate your account: ${link}`,
    '',
    `This link expires in ${env.INVITE_TTL_HOURS} hours and can be used once.`,
  ].join('\n');

  try {
    await sendMail({ to: email, subject: `You're invited to ${organisationName} on BICMAS`, text });
    return true;
  } catch (err) {
    logger.error({ err, to: email }, 'Failed to send invite email');
    return false;
  }
}
