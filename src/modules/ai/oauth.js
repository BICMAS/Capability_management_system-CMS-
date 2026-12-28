import { createHash, timingSafeEqual } from 'node:crypto';
import jwt from 'jsonwebtoken';

import { env } from '../../config/env.js';
import { aiSigningAvailable, signAiToken, verifyAiToken } from '../../lib/aiTokens.js';
import { verifyAccessToken } from '../../lib/jwt.js';
import { prisma } from '../../lib/prisma.js';
import { authFor } from '../../middleware/auth.js';
import { AppError } from '../../utils/AppError.js';
import { candidateAuth } from './roleplay.js';

/**
 * POST /api/ai/v1/oauth/token: tokens for the AI service, signed with AI_SIGNING_KEY (BE-001).
 *
 *  - BE-002, RFC 8693 token exchange: a signed-in user's BCMS token for a short-lived token that acts
 *    as that user on /api/ai/v1. It stops working when the user's own token would (signed out,
 *    password changed, account deactivated, support session ended).
 *  - BE-003, client credentials: a service token for one organisation, for reference data that has
 *    no user (the skills and job roles feeds). Each request must name the organisation in X-Tenant-ID.
 *
 * Both need the AI service's AI_CLIENT_ID and AI_CLIENT_SECRET. Errors follow RFC 6749 §5.2.
 */

export const TOKEN_EXCHANGE = 'urn:ietf:params:oauth:grant-type:token-exchange';
export const ACCESS_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:access_token';
/** Scopes a service token may carry, and what each allows (see SERVICE_ROUTES in ai.routes.js). */
export const SERVICE_SCOPES = ['ai.reference.read', 'ai.events.write'];
const EXCHANGE_SECONDS = 15 * 60;
const SERVICE_SECONDS = 15 * 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

class OAuthError extends Error {
  constructor(status, error, description) {
    super(description);
    this.status = status;
    this.error = error;
  }
}

const digest = (text) => createHash('sha256').update(text).digest();
const same = (a, b) => timingSafeEqual(digest(a), digest(b));

/** The client's id and secret, from HTTP Basic or the form. */
function clientOf(req) {
  const [scheme, value] = (req.headers.authorization ?? '').split(' ');
  if (scheme === 'Basic' && value) {
    const decoded = Buffer.from(value, 'base64').toString('utf8');
    const at = decoded.indexOf(':');
    if (at > 0) {
      return {
        id: decodeURIComponent(decoded.slice(0, at)),
        secret: decodeURIComponent(decoded.slice(at + 1)),
      };
    }
  }
  return { id: req.body?.client_id, secret: req.body?.client_secret };
}

function authenticateClient(req) {
  const { id, secret } = clientOf(req);
  if (
    typeof id !== 'string' ||
    typeof secret !== 'string' ||
    !same(id, env.AI_CLIENT_ID) ||
    !same(secret, env.AI_CLIENT_SECRET)
  ) {
    throw new OAuthError(401, 'invalid_client', 'Unknown client or wrong secret');
  }
  return id;
}

const text = (body, name) => (typeof body?.[name] === 'string' ? body[name].trim() : '');

/** BE-002: the user behind subject_token, checked as BCMS checks every sign-in. */
async function exchange(req, clientId) {
  const body = req.body;
  if (text(body, 'subject_token_type') !== ACCESS_TOKEN_TYPE) {
    throw new OAuthError(400, 'invalid_request', `subject_token_type must be ${ACCESS_TOKEN_TYPE}`);
  }
  const audience = text(body, 'audience');
  if (audience && audience !== env.AI_API_AUDIENCE) {
    throw new OAuthError(400, 'invalid_target', `audience must be ${env.AI_API_AUDIENCE}`);
  }
  let payload;
  try {
    payload = verifyAccessToken(text(body, 'subject_token'));
  } catch {
    throw new OAuthError(400, 'invalid_grant', 'subject_token is not a valid BCMS token');
  }
  try {
    // As a read: a read-only support session may still be exchanged; its limits apply on each use.
    await authFor(payload, { method: 'GET', originalUrl: req.originalUrl });
  } catch {
    throw new OAuthError(400, 'invalid_grant', 'subject_token is no longer valid');
  }
  const seconds = Math.min(EXCHANGE_SECONDS, payload.exp - Math.floor(Date.now() / 1000));
  if (seconds < 1) throw new OAuthError(400, 'invalid_grant', 'subject_token has expired');
  const token = signAiToken({
    subject: payload.sub,
    audience: env.AI_API_AUDIENCE,
    seconds,
    claims: {
      token_use: 'exchange',
      // The user's own token, checked again on each use (signed out, password changed).
      sjti: payload.jti ?? null,
      siat: payload.iat,
      ...(payload.sup ? { sup: payload.sup } : {}),
      act: { sub: clientId },
    },
  });
  return {
    access_token: token,
    issued_token_type: ACCESS_TOKEN_TYPE,
    token_type: 'Bearer',
    expires_in: seconds,
  };
}

/** BE-003: a service token for one active organisation. */
async function clientCredentials(req, clientId) {
  const body = req.body;
  const tenantId = text(body, 'tenant_id');
  if (!UUID.test(tenantId))
    throw new OAuthError(400, 'invalid_request', 'tenant_id must be an organisation id');
  const asked = text(body, 'scope').split(/\s+/).filter(Boolean);
  const scopes = asked.length ? asked : SERVICE_SCOPES;
  if (!scopes.every((s) => SERVICE_SCOPES.includes(s))) {
    throw new OAuthError(400, 'invalid_scope', `scope may only include ${SERVICE_SCOPES.join(', ')}`);
  }
  const organisation = await prisma.organisation.findUnique({
    where: { id: tenantId },
    select: { isActive: true },
  });
  if (!organisation?.isActive)
    throw new OAuthError(400, 'invalid_request', 'No active organisation has this tenant_id');
  const scope = [...new Set(scopes)].join(' ');
  const token = signAiToken({
    subject: `service:${clientId}`,
    audience: env.AI_API_AUDIENCE,
    seconds: SERVICE_SECONDS,
    claims: { token_use: 'service', tenant_id: tenantId, scope },
  });
  return { access_token: token, token_type: 'Bearer', expires_in: SERVICE_SECONDS, scope };
}

export async function token(req, res) {
  res.set('Cache-Control', 'no-store');
  res.set('Pragma', 'no-cache');
  try {
    if (!aiSigningAvailable() || !env.AI_CLIENT_ID) {
      throw new OAuthError(
        503,
        'temporarily_unavailable',
        'BCMS does not issue tokens for the AI service yet',
      );
    }
    const clientId = authenticateClient(req);
    const grant = text(req.body, 'grant_type');
    if (grant === TOKEN_EXCHANGE) return res.json(await exchange(req, clientId));
    if (grant === 'client_credentials') return res.json(await clientCredentials(req, clientId));
    throw new OAuthError(
      400,
      'unsupported_grant_type',
      'grant_type must be token exchange or client_credentials',
    );
  } catch (err) {
    if (!(err instanceof OAuthError)) throw err;
    if (err.status === 401) res.set('WWW-Authenticate', 'Basic realm="bcms-ai"');
    return res.status(err.status).json({ error: err.error, error_description: err.message });
  }
}

/**
 * Who a /api/ai/v1 request is from, for a token BCMS issued with AI_SIGNING_KEY: the user, for an
 * exchanged token (BE-002), the organisation, for a service token (BE-003), or a candidate's attempt,
 * for a candidate token (BE-006). Throws 401 otherwise.
 */
export async function aiTokenAuth(token, req) {
  let payload;
  try {
    payload = verifyAiToken(token, env.AI_API_AUDIENCE);
  } catch (err) {
    throw AppError.unauthorized(err instanceof jwt.TokenExpiredError ? 'Token has expired' : 'Invalid token');
  }
  if (payload.token_use === 'exchange') {
    const auth = await authFor(
      {
        sub: payload.sub,
        jti: payload.sjti ?? undefined,
        iat: payload.siat,
        exp: payload.exp,
        sup: payload.sup,
      },
      req,
    );
    return { ...auth, exchangedBy: payload.act?.sub ?? null };
  }
  if (payload.token_use === 'service') {
    if (req.headers['x-tenant-id'] !== payload.tenant_id) {
      throw new AppError(
        403,
        'TENANT_MISMATCH',
        'X-Tenant-ID must name the organisation of the service token',
      );
    }
    const organisation = await prisma.organisation.findUnique({
      where: { id: payload.tenant_id },
      select: { isActive: true, features: true },
    });
    if (!organisation?.isActive) throw AppError.unauthorized('Organisation is no longer active');
    return {
      userId: null,
      service: {
        clientId: payload.sub.replace(/^service:/, ''),
        scopes: String(payload.scope ?? '').split(' '),
      },
      token: { jti: null, exp: payload.exp },
      organisationId: payload.tenant_id,
      isSuperAdmin: false,
      isOrgAdmin: false,
      permissions: [],
      features: organisation.features ?? [],
    };
  }
  if (payload.token_use === 'candidate') return candidateAuth(payload);
  throw AppError.unauthorized('This token cannot be used here');
}
