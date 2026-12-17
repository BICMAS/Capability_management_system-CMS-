import { randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';

import { prisma } from '../../lib/prisma.js';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import { finishLogin } from './auth.service.js';

/**
 * Microsoft (Entra ID) sign-in, OpenID Connect authorization code flow.
 * One multi-tenant app registration for BICMAS; each organisation names its own Microsoft
 * tenant, and only accounts in that tenant can sign in to it. Users must already be invited:
 * Microsoft proves who they are, BICMAS decides whether they have an account.
 */

const STATE_AUDIENCE = 'microsoft-sign-in';
const STATE_TTL = '10m';

export const microsoftConfigured = () => Boolean(env.MICROSOFT_CLIENT_ID && env.MICROSOFT_CLIENT_SECRET);
export const redirectUri = () => env.MICROSOFT_REDIRECT_URI ?? `${env.APP_URL}/auth/microsoft/callback`;

function unavailable() {
  return new AppError(503, 'SSO_UNAVAILABLE', 'Microsoft sign-in is not set up on this server');
}
function notEnabled() {
  return new AppError(422, 'SSO_NOT_ENABLED', 'This organisation does not use Microsoft sign-in');
}

async function ssoOrganisation(where) {
  const org = await prisma.organisation.findFirst({
    where: { ...where, status: 'ACTIVE' },
    select: { id: true, slug: true, isActive: true, microsoftSso: true, microsoftTenantId: true },
  });
  if (!org) throw new AppError(404, 'TENANT_NOT_FOUND', 'No organisation uses this address');
  if (!org.isActive) throw new AppError(403, 'ACCOUNT_DISABLED', 'This organisation has been disabled');
  if (!org.microsoftSso || !org.microsoftTenantId) throw notEnabled();
  return org;
}

/** The Microsoft sign-in URL for an organisation (by slug, or by the email of one of its users). */
export async function start({ org: slug, email }) {
  if (!microsoftConfigured()) throw unavailable();
  let where;
  if (slug) where = { slug };
  else {
    const user = await prisma.user.findUnique({ where: { email }, select: { organisationId: true } });
    // Same answer for an unknown email as for an organisation without Microsoft sign-in.
    if (!user?.organisationId) throw notEnabled();
    where = { id: user.organisationId };
  }
  const org = await ssoOrganisation(where);
  const nonce = randomBytes(16).toString('base64url');
  const state = jwt.sign({ org: org.id, nonce }, env.JWT_SECRET, {
    audience: STATE_AUDIENCE,
    expiresIn: STATE_TTL,
    algorithm: 'HS256',
  });
  const params = new URLSearchParams({
    client_id: env.MICROSOFT_CLIENT_ID,
    response_type: 'code',
    redirect_uri: redirectUri(),
    response_mode: 'query',
    scope: 'openid profile email',
    state,
    nonce,
    prompt: 'select_account',
    ...(email && { login_hint: email }),
  });
  return { url: `${env.MICROSOFT_LOGIN_URL}/${org.microsoftTenantId}/oauth2/v2.0/authorize?${params}` };
}

function fail(message = 'Microsoft sign-in did not work. Try again.') {
  return new AppError(401, 'MICROSOFT_SIGN_IN_FAILED', message);
}

/** Exchanges the code Microsoft returned for the user's identity, then signs them in. */
export async function callback({ code, state }) {
  if (!microsoftConfigured()) throw unavailable();
  let claims;
  try {
    claims = jwt.verify(state, env.JWT_SECRET, { audience: STATE_AUDIENCE, algorithms: ['HS256'] });
  } catch {
    throw new AppError(400, 'INVALID_STATE', 'This sign-in has expired. Start again.');
  }
  const org = await ssoOrganisation({ id: claims.org });

  // The ID token comes straight from Microsoft's token endpoint over TLS, authenticated with the
  // client secret, so its signature need not be checked again (OpenID Connect Core 3.1.3.7).
  let response;
  try {
    response = await fetch(`${env.MICROSOFT_LOGIN_URL}/${org.microsoftTenantId}/oauth2/v2.0/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: env.MICROSOFT_CLIENT_ID,
        client_secret: env.MICROSOFT_CLIENT_SECRET,
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri(),
        scope: 'openid profile email',
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new AppError(502, 'MICROSOFT_UNREACHABLE', 'Could not reach Microsoft. Try again.');
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.id_token) throw fail();

  const id = jwt.decode(body.id_token) ?? {};
  const now = Math.floor(Date.now() / 1000);
  if (
    id.aud !== env.MICROSOFT_CLIENT_ID ||
    id.tid !== org.microsoftTenantId ||
    id.iss !== `${env.MICROSOFT_LOGIN_URL}/${id.tid}/v2.0` ||
    id.nonce !== claims.nonce ||
    !(id.exp > now) ||
    !id.oid
  ) {
    throw fail();
  }
  const email = String(id.email ?? id.preferred_username ?? '')
    .trim()
    .toLowerCase();

  const user =
    (await prisma.user.findUnique({ where: { microsoftOid: id.oid }, select: signInSelect })) ??
    (email ? await prisma.user.findUnique({ where: { email }, select: signInSelect }) : null);
  if (!user || user.organisationId !== org.id) {
    throw new AppError(
      403,
      'NO_ACCOUNT',
      'There is no BICMAS account for this Microsoft account. Ask your administrator to invite you.',
    );
  }
  if (user.microsoftOid && user.microsoftOid !== id.oid) {
    throw new AppError(403, 'NO_ACCOUNT', 'This BICMAS account is linked to a different Microsoft account.');
  }
  if (!user.isActive) {
    throw new AppError(
      403,
      'ACCOUNT_DISABLED',
      'This account has been disabled. Contact your administrator.',
    );
  }
  // Microsoft handles its own MFA, so no emailed code here.
  return finishLogin(user.id, user.microsoftOid ? {} : { microsoftOid: id.oid });
}

const signInSelect = { id: true, organisationId: true, isActive: true, microsoftOid: true };

// ---------------------------------------------------------------------------------------------
// The organisation's sign-in settings (GET/PUT /org/sso)
// ---------------------------------------------------------------------------------------------

export async function getSettings(organisationId) {
  const org = await prisma.organisation.findUnique({
    where: { id: organisationId },
    select: { microsoftSso: true, microsoftTenantId: true, mfaRequired: true },
  });
  return {
    microsoft: {
      enabled: org.microsoftSso,
      tenantId: org.microsoftTenantId,
      // False until the server has MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET.
      available: microsoftConfigured(),
      redirectUri: redirectUri(),
    },
    mfaRequired: org.mfaRequired,
  };
}

export async function updateSettings(organisationId, { microsoft, mfaRequired }) {
  const current = await prisma.organisation.findUnique({
    where: { id: organisationId },
    select: { microsoftSso: true, microsoftTenantId: true },
  });
  const tenantId = microsoft?.tenantId !== undefined ? microsoft.tenantId : current.microsoftTenantId;
  const enabled = microsoft?.enabled ?? current.microsoftSso;
  if (enabled && !tenantId) {
    throw new AppError(
      422,
      'TENANT_ID_REQUIRED',
      'Enter your Microsoft tenant ID to turn on Microsoft sign-in',
    );
  }
  await prisma.organisation.update({
    where: { id: organisationId },
    data: {
      microsoftSso: enabled,
      microsoftTenantId: tenantId,
      ...(mfaRequired !== undefined && { mfaRequired }),
    },
  });
  return getSettings(organisationId);
}
