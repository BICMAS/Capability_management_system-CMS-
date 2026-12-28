import jwt from 'jsonwebtoken';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const CLIENT = { id: 'cfp-ai', secret: 'a-test-client-secret-that-is-long-enough' };
vi.hoisted(() => {
  const { generateKeyPairSync: keys } = require('node:crypto');
  process.env.AI_SIGNING_KEY = keys('ec', { namedCurve: 'P-256' })
    .privateKey.export({ type: 'pkcs8', format: 'pem' })
    .replace(/\n/g, '\\n');
  process.env.AI_CLIENT_ID = 'cfp-ai';
  process.env.AI_CLIENT_SECRET = 'a-test-client-secret-that-is-long-enough';
});

vi.mock('../src/lib/prisma.js', () => {
  const model = () => ({ findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn() });
  return {
    prisma: {
      user: model(),
      organisation: model(),
      employee: model(),
      skill: model(),
      jobRole: model(),
      orgAssessmentQuestion: model(),
      $disconnect: vi.fn(),
    },
  };
});
vi.mock('../src/lib/mailer.js', () => ({ sendMail: vi.fn() }));

const { prisma } = await import('../src/lib/prisma.js');
const { createApp } = await import('../src/app.js');
const { signAccessToken } = await import('../src/lib/jwt.js');

const app = createApp();
const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER_ORG = '22222222-2222-4222-8222-222222222222';
const USER = 'b0000000-0000-4000-8000-000000000001';
const WHEN = new Date('2026-12-01T00:00:00Z');
const EXCHANGE = 'urn:ietf:params:oauth:grant-type:token-exchange';
const ACCESS = 'urn:ietf:params:oauth:token-type:access_token';

let signedOut = false;
let userActive = true;

function signedIn() {
  const user = { id: USER, organisationId: ORG };
  prisma.user.findUnique.mockImplementation(async ({ where, select }) => {
    if (where.id !== USER) return null;
    return {
      id: USER,
      organisationId: ORG,
      isSuperAdmin: false,
      isActive: userActive,
      organisation: { isActive: true, features: [] },
      role: { name: 'Staff', isSystem: false, permissions: [] },
      tokensValidAfter: null,
      revokedTokens: select?.revokedTokens && signedOut ? [{ jti: 'x' }] : [],
    };
  });
  return signAccessToken(user);
}

function organisations(active = { [ORG]: true }) {
  prisma.organisation.findUnique.mockImplementation(async ({ where }) =>
    where.id in active
      ? { isActive: active[where.id], features: [], levelFramework: null, updatedAt: WHEN }
      : null,
  );
}

const tokenRequest = (form) => request(app).post('/api/ai/v1/oauth/token').type('form').send(form);
const client = { client_id: CLIENT.id, client_secret: CLIENT.secret };

beforeEach(() => {
  vi.resetAllMocks();
  signedOut = false;
  userActive = true;
  organisations();
});

describe('POST /api/ai/v1/oauth/token', () => {
  it('needs the AI service client id and secret', async () => {
    const res = await tokenRequest({
      grant_type: 'client_credentials',
      tenant_id: ORG,
      client_id: CLIENT.id,
      client_secret: 'wrong',
    });
    expect(res.status).toBe(401);
    expect(res.body).toEqual({
      error: 'invalid_client',
      error_description: 'Unknown client or wrong secret',
    });
    expect(res.headers['www-authenticate']).toMatch(/^Basic/);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('refuses other grant types', async () => {
    const res = await tokenRequest({ ...client, grant_type: 'password' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('unsupported_grant_type');
  });
});

describe('token exchange (BE-002)', () => {
  it("swaps a user's token for one that acts as them on /api/ai/v1", async () => {
    const subject = signedIn();
    const res = await tokenRequest({
      ...client,
      grant_type: EXCHANGE,
      subject_token: subject,
      subject_token_type: ACCESS,
      audience: 'bcms',
    });
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatchObject({ token_type: 'Bearer', issued_token_type: ACCESS });
    expect(res.body.expires_in).toBeLessThanOrEqual(900);
    const claims = jwt.decode(res.body.access_token);
    expect(claims).toMatchObject({
      sub: USER,
      aud: 'bcms',
      iss: 'bcms',
      token_use: 'exchange',
      act: { sub: CLIENT.id },
    });
    expect(claims.sjti).toBe(jwt.decode(subject).jti);
    expect(claims.exp).toBeLessThanOrEqual(jwt.decode(subject).exp);

    prisma.employee.findFirst.mockResolvedValue(null);
    const me = await request(app)
      .get('/api/ai/v1/me')
      .set('Authorization', `Bearer ${res.body.access_token}`);
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ user_id: USER, tenant_id: ORG });
  });

  it('also takes the client from HTTP Basic', async () => {
    const basic = Buffer.from(`${CLIENT.id}:${CLIENT.secret}`).toString('base64');
    const res = await request(app)
      .post('/api/ai/v1/oauth/token')
      .set('Authorization', `Basic ${basic}`)
      .type('form')
      .send({ grant_type: EXCHANGE, subject_token: signedIn(), subject_token_type: ACCESS });
    expect(res.status).toBe(200);
  });

  it('stops working as soon as the user signs out or is deactivated', async () => {
    const res = await tokenRequest({
      ...client,
      grant_type: EXCHANGE,
      subject_token: signedIn(),
      subject_token_type: ACCESS,
    });
    const exchanged = { Authorization: `Bearer ${res.body.access_token}` };
    signedOut = true;
    expect((await request(app).get('/api/ai/v1/me').set(exchanged)).status).toBe(401);
    signedOut = false;
    userActive = false;
    expect((await request(app).get('/api/ai/v1/me').set(exchanged)).status).toBe(401);
  });

  it('refuses a token that is not a valid BCMS sign-in, and other audiences', async () => {
    signedIn();
    const forged = jwt.sign({ org: ORG }, 'not-the-secret-not-the-secret-not-the-secret', {
      subject: USER,
      issuer: 'bicmas-api',
    });
    let res = await tokenRequest({
      ...client,
      grant_type: EXCHANGE,
      subject_token: forged,
      subject_token_type: ACCESS,
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('invalid_grant');
    signedOut = true;
    res = await tokenRequest({
      ...client,
      grant_type: EXCHANGE,
      subject_token: signedIn(),
      subject_token_type: ACCESS,
    });
    expect(res.body.error).toBe('invalid_grant');
    signedOut = false;
    res = await tokenRequest({
      ...client,
      grant_type: EXCHANGE,
      subject_token: signedIn(),
      subject_token_type: ACCESS,
      audience: 'elsewhere',
    });
    expect(res.body.error).toBe('invalid_target');
    res = await tokenRequest({
      ...client,
      grant_type: EXCHANGE,
      subject_token: signedIn(),
      subject_token_type: 'id_token',
    });
    expect(res.body.error).toBe('invalid_request');
  });

  it("is not accepted by BCMS's other APIs", async () => {
    const res = await tokenRequest({
      ...client,
      grant_type: EXCHANGE,
      subject_token: signedIn(),
      subject_token_type: ACCESS,
    });
    const other = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${res.body.access_token}`);
    expect(other.status).toBe(401);
  });
});

describe('client credentials (BE-003)', () => {
  async function serviceToken(form = {}) {
    const res = await tokenRequest({ ...client, grant_type: 'client_credentials', tenant_id: ORG, ...form });
    return res;
  }

  it('gives a service token for one active organisation, with the reference and events scopes', async () => {
    const res = await serviceToken();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      token_type: 'Bearer',
      expires_in: 900,
      scope: 'ai.reference.read ai.events.write',
    });
    expect(jwt.decode(res.body.access_token)).toMatchObject({
      sub: `service:${CLIENT.id}`,
      aud: 'bcms',
      token_use: 'service',
      tenant_id: ORG,
    });
  });

  it('reads the skills and job roles feeds for that organisation, named in X-Tenant-ID', async () => {
    const { body } = await serviceToken({ scope: 'ai.reference.read' });
    const service = { Authorization: `Bearer ${body.access_token}`, 'X-Tenant-ID': ORG };
    prisma.skill.findMany.mockResolvedValue([]);
    prisma.jobRole.findMany.mockResolvedValue([]);
    expect((await request(app).get('/api/ai/v1/skills?status=published').set(service)).status).toBe(200);
    expect((await request(app).get('/api/ai/v1/roles').set(service)).status).toBe(200);
    // Every job role in the organisation, not just one person's.
    expect(prisma.jobRole.findMany.mock.calls[0][0].where).toEqual({ organisationId: ORG });

    const elsewhere = await request(app)
      .get('/api/ai/v1/skills')
      .set({ ...service, 'X-Tenant-ID': OTHER_ORG });
    expect(elsewhere.status).toBe(403);
    expect(elsewhere.body.error.code).toBe('TENANT_MISMATCH');
  });

  it('cannot read anything about people, or more than its scopes allow', async () => {
    const { body } = await serviceToken({ scope: 'ai.events.write' });
    const service = { Authorization: `Bearer ${body.access_token}`, 'X-Tenant-ID': ORG };
    const me = await request(app).get('/api/ai/v1/me').set(service);
    expect(me.status).toBe(403);
    expect(me.body.error.code).toBe('SERVICE_TOKEN_NOT_ALLOWED');
    const skills = await request(app).get('/api/ai/v1/skills').set(service);
    expect(skills.status).toBe(403);
    expect(skills.body.error.code).toBe('INSUFFICIENT_SCOPE');
  });

  it('refuses unknown scopes, bad ids and inactive organisations', async () => {
    expect((await serviceToken({ scope: 'everything' })).body.error).toBe('invalid_scope');
    expect((await serviceToken({ tenant_id: 'nope' })).body.error).toBe('invalid_request');
    organisations({ [ORG]: false });
    expect((await serviceToken()).body.error).toBe('invalid_request');
  });
});

describe('without the AI signing key or client', () => {
  // Loads BCMS afresh with other settings, which takes a few seconds.
  it('answers 503', { timeout: 30_000 }, async () => {
    vi.resetModules();
    const saved = process.env.AI_CLIENT_ID;
    delete process.env.AI_CLIENT_ID;
    delete process.env.AI_CLIENT_SECRET;
    const { createApp: create } = await import('../src/app.js');
    const res = await request(create())
      .post('/api/ai/v1/oauth/token')
      .type('form')
      .send({ grant_type: 'client_credentials', tenant_id: ORG });
    expect(res.status).toBe(503);
    expect(res.body.error).toBe('temporarily_unavailable');
    process.env.AI_CLIENT_ID = saved;
    process.env.AI_CLIENT_SECRET = CLIENT.secret;
  });
});

describe('GET /api/ai/v1/tenants/:id/entitlements (BE-005)', () => {
  async function service(scope = 'ai.reference.read') {
    const res = await tokenRequest({ ...client, grant_type: 'client_credentials', tenant_id: ORG, scope });
    return { Authorization: `Bearer ${res.body.access_token}`, 'X-Tenant-ID': ORG };
  }

  it("gives the AI features in the organisation's plan", async () => {
    const headers = await service();
    prisma.organisation.findUnique.mockImplementation(async ({ where }) =>
      where.id === ORG ? { isActive: true, features: ['ai_coaching', 'talent_assessment', 'reports'] } : null,
    );
    const res = await request(app).get(`/api/ai/v1/tenants/${ORG}/entitlements`).set(headers);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ai_coaching: true,
      ai_dev_plans: false,
      ai_talent_assessment: true,
      ai_monthly_token_budget: null,
    });
  });

  it("is also open to the organisation's own users, but never for another organisation", async () => {
    const headers = { Authorization: `Bearer ${signedIn()}` };
    expect((await request(app).get(`/api/ai/v1/tenants/${ORG}/entitlements`).set(headers)).status).toBe(200);
    const other = await request(app).get(`/api/ai/v1/tenants/${OTHER_ORG}/entitlements`).set(headers);
    expect(other.status).toBe(403);
    expect(other.body.error.code).toBe('TENANT_MISMATCH');
    const svc = await request(app)
      .get(`/api/ai/v1/tenants/${OTHER_ORG}/entitlements`)
      .set(await service());
    expect(svc.status).toBe(403);
  });

  it('needs the reference scope on a service token', async () => {
    const res = await request(app)
      .get(`/api/ai/v1/tenants/${ORG}/entitlements`)
      .set(await service('ai.events.write'));
    expect(res.body.error.code).toBe('INSUFFICIENT_SCOPE');
  });
});

describe('GET /api/ai/v1/talent/library with a service token (BE-064)', () => {
  it("indexes the organisation's library when its plan has Talent Assessment", async () => {
    const res = await tokenRequest({
      ...client,
      grant_type: 'client_credentials',
      tenant_id: ORG,
      scope: 'ai.reference.read',
    });
    const service = { Authorization: `Bearer ${res.body.access_token}`, 'X-Tenant-ID': ORG };
    prisma.orgAssessmentQuestion.findMany.mockResolvedValue([]);
    let lib = await request(app).get('/api/ai/v1/talent/library').set(service);
    expect(lib.status).toBe(403);
    expect(lib.body.error.code).toBe('FEATURE_NOT_ENABLED');
    prisma.organisation.findUnique.mockResolvedValue({ isActive: true, features: ['talent_assessment'] });
    lib = await request(app).get('/api/ai/v1/talent/library').set(service);
    expect(lib.status).toBe(200);
    expect(lib.body).toEqual({ items: [], next_cursor: null });
  });
});
