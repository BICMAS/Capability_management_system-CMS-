import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import jwt from 'jsonwebtoken';

import { env } from '../config/env.js';
import { AppError } from '../utils/AppError.js';

/**
 * Tokens BCMS issues for the AI service: exchanged user tokens (BE-002), service tokens (BE-003)
 * and candidate tokens (BE-006). They are signed with AI_SIGNING_KEY (ES256), never with
 * JWT_SECRET, and anyone can check them with the public keys published at
 * GET /api/ai/v1/.well-known/jwks.json (BE-001). People's own sign-in tokens are not affected.
 */

const ALGORITHM = 'ES256';

const pem = (text) => text.replace(/\\n/g, '\n').trim();

/** RFC 7638 thumbprint of an EC public key: a stable key id. */
function thumbprint({ crv, kty, x, y }) {
  return createHash('sha256').update(JSON.stringify({ crv, kty, x, y })).digest('base64url');
}

function loadKey(text, name) {
  let privateKey;
  try {
    privateKey = createPrivateKey(pem(text));
  } catch {
    throw new Error(`${name} is not a valid PEM private key`);
  }
  if (privateKey.asymmetricKeyType !== 'ec' || privateKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error(`${name} must be an EC P-256 key (ES256)`);
  }
  const { crv, kty, x, y } = createPublicKey(privateKey).export({ format: 'jwk' });
  const kid = thumbprint({ crv, kty, x, y });
  return { privateKey, kid, jwk: { kty, crv, x, y, kid, use: 'sig', alg: ALGORITHM } };
}

let keys;

/** The current key (or null) and the previous one, read once. A bad key stops BCMS at startup. */
function loaded() {
  keys ??= {
    current: env.AI_SIGNING_KEY ? loadKey(env.AI_SIGNING_KEY, 'AI_SIGNING_KEY') : null,
    previous: env.AI_SIGNING_KEY_PREVIOUS
      ? loadKey(env.AI_SIGNING_KEY_PREVIOUS, 'AI_SIGNING_KEY_PREVIOUS')
      : null,
  };
  return keys;
}

/** Checks the keys when BCMS starts, so a mistyped key is found at once rather than on first use. */
export function checkAiSigningKeys() {
  loaded();
}

export function aiSigningAvailable() {
  return loaded().current !== null;
}

/** BE-001: the public keys, current first. Empty when no key is set. */
export function aiJwks() {
  const { current, previous } = loaded();
  return { keys: [current, previous].filter(Boolean).map((k) => k.jwk) };
}

/**
 * Signs claims as a token for `audience`, valid for `seconds`. `subject` is required; claims must
 * carry identifiers only, never personal data.
 */
export function signAiToken({ subject, audience, seconds, claims = {}, jwtid }) {
  const { current } = loaded();
  if (!current)
    throw new AppError(503, 'AI_TOKENS_UNAVAILABLE', 'BCMS has no key to sign tokens for the AI service');
  return jwt.sign(claims, current.privateKey, {
    algorithm: ALGORITHM,
    keyid: current.kid,
    issuer: env.AI_TOKEN_ISSUER,
    subject,
    audience,
    expiresIn: seconds,
    ...(jwtid ? { jwtid } : {}),
  });
}

/** Checks a token BCMS signed for `audience` (current or previous key). Throws when invalid. */
export function verifyAiToken(token, audience) {
  const { current, previous } = loaded();
  const header = jwt.decode(token, { complete: true })?.header;
  const key = [current, previous].find((k) => k && k.kid === header?.kid);
  if (!key) throw new jwt.JsonWebTokenError('unknown signing key');
  return jwt.verify(token, createPublicKey(key.privateKey), {
    algorithms: [ALGORITHM],
    issuer: env.AI_TOKEN_ISSUER,
    audience,
  });
}
