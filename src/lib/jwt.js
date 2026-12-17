import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';

const ISSUER = 'bicmas-api';
const ALGORITHM = 'HS256';

/**
 * Signs an access token for a user. The token carries only identifiers, never personal data.
 * Roles and permissions are not in the token: they are loaded on every request so changes apply at once.
 */
export function signAccessToken(user) {
  return jwt.sign({ org: user.organisationId }, env.JWT_SECRET, {
    subject: user.id,
    issuer: ISSUER,
    algorithm: ALGORITHM,
    expiresIn: env.JWT_EXPIRES_IN,
    // A unique ID, so sign-out can cancel this one token.
    jwtid: randomUUID(),
  });
}

/** A token for a support session: the super admin, inside one tenant, until the session expires. */
export function signSupportToken(user, session) {
  const seconds = Math.max(Math.floor((session.expiresAt.getTime() - Date.now()) / 1000), 1);
  return jwt.sign({ org: session.organisationId, sup: session.id }, env.JWT_SECRET, {
    subject: user.id,
    issuer: ISSUER,
    algorithm: ALGORITHM,
    expiresIn: seconds,
    jwtid: randomUUID(),
  });
}

/** Verifies a token and returns its payload. Throws if invalid or expired. */
export function verifyAccessToken(token) {
  return jwt.verify(token, env.JWT_SECRET, { issuer: ISSUER, algorithms: [ALGORITHM] });
}

/** Seconds until a token signed now would expire (for the login response). */
export function accessTokenTtlSeconds(token) {
  const { exp, iat } = jwt.decode(token);
  return exp - iat;
}
