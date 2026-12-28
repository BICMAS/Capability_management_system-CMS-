import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

// Replace the database client with in-memory fakes so these tests run without Postgres.
vi.mock('../src/lib/prisma.js', () => {
  const prisma = {
    user: { findUnique: vi.fn(), update: vi.fn() },
    passwordSetupToken: { findUnique: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
    mfaChallenge: { create: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
    mfaBackupCode: { findMany: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn(), updateMany: vi.fn() },
    revokedToken: { upsert: vi.fn(), deleteMany: vi.fn() },
    organisation: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    $transaction: vi.fn((fn) => fn(prisma)),
    $disconnect: vi.fn(),
  };
  return { prisma };
});

const { prisma } = await import('../src/lib/prisma.js');
const { createApp } = await import('../src/app.js');
const { hashPassword, verifyPassword } = await import('../src/lib/password.js');
const { hashToken } = await import('../src/lib/invites.js');
const { signAccessToken } = await import('../src/lib/jwt.js');
const { authenticate, requirePermission, requireSuperAdmin } = await import('../src/middleware/auth.js');
const { PERMISSION_KEYS } = await import('../src/lib/permissions.js');

const app = createApp();
const PASSWORD = 'correct-horse-battery-staple';
const ORG_ID = '22222222-2222-4222-8222-222222222222';
let user;

beforeAll(async () => {
  user = {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'ada@acme.com',
    firstName: 'Ada',
    lastName: 'Admin',
    isSuperAdmin: false,
    isActive: true,
    passwordHash: await hashPassword(PASSWORD),
    organisationId: ORG_ID,
    lastLoginAt: null,
    organisation: { id: ORG_ID, name: 'Acme', slug: 'acme', isActive: true },
    role: {
      id: '33333333-3333-4333-8333-333333333333',
      name: 'HR',
      isSystem: false,
      permissions: ['users.view', 'not.a.real.permission'],
    },
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  prisma.user.findUnique.mockImplementation(async ({ where }) =>
    where.email === user.email || where.id === user.id ? user : null,
  );
  prisma.user.update.mockImplementation(async ({ data }) => ({ ...user, ...data }));
});

describe('POST /api/v1/auth/login', () => {
  it('returns a bearer token and the user for valid credentials', async () => {
    const res = await request(app).post('/api/v1/auth/login').send({ email: user.email, password: PASSWORD });

    expect(res.status).toBe(200);
    expect(res.body.tokenType).toBe('Bearer');
    expect(res.body.expiresIn).toBe(3600);
    expect(res.body.user).toMatchObject({
      id: user.id,
      email: user.email,
      isSuperAdmin: false,
      role: { id: user.role.id, name: 'HR', isSystem: false },
      // Unknown permission strings stored on a role are ignored.
      permissions: ['users.view'],
      employeeId: null,
    });
    expect(res.body.user.organisation).toEqual({ id: ORG_ID, name: 'Acme', slug: 'acme' });
    expect(res.body.user).not.toHaveProperty('passwordHash');

    const payload = jwt.decode(res.body.accessToken);
    expect(payload).toMatchObject({ sub: user.id, org: ORG_ID });
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { lastLoginAt: expect.any(Date) } }),
    );
  });

  it('returns the linked employee record, unless the employee was removed', async () => {
    const signIn = async (employee) => {
      prisma.user.update.mockResolvedValueOnce({ ...user, employee });
      const res = await request(app)
        .post('/api/v1/auth/login')
        .send({ email: user.email, password: PASSWORD });
      return res.body.user.employeeId;
    };
    expect(await signIn({ id: 'emp-1', removedAt: null })).toBe('emp-1');
    expect(await signIn({ id: 'emp-1', removedAt: new Date() })).toBeNull();
  });

  it('gives an organisation admin every permission', async () => {
    prisma.user.findUnique.mockResolvedValueOnce({ ...user, role: { ...user.role, isSystem: true } });
    prisma.user.update.mockResolvedValueOnce({ ...user, role: { ...user.role, isSystem: true } });
    const res = await request(app).post('/api/v1/auth/login').send({ email: user.email, password: PASSWORD });
    expect(res.body.user.permissions).toEqual(PERMISSION_KEYS);
    expect(res.body.user.permissions).toContain('structure.manage');
  });

  it('signs in a super admin, who has no organisation or role', async () => {
    const superAdmin = { ...user, isSuperAdmin: true, organisationId: null, organisation: null, role: null };
    prisma.user.findUnique.mockResolvedValueOnce(superAdmin);
    prisma.user.update.mockResolvedValueOnce(superAdmin);
    const res = await request(app).post('/api/v1/auth/login').send({ email: user.email, password: PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({
      isSuperAdmin: true,
      organisation: null,
      role: null,
      permissions: [],
    });
  });

  it('normalises email case and whitespace', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: '  ADA@Acme.com ', password: PASSWORD });
    expect(res.status).toBe(200);
  });

  it('rejects a wrong password with a generic message', async () => {
    const res = await request(app).post('/api/v1/auth/login').send({ email: user.email, password: 'nope' });
    expect(res.status).toBe(401);
    expect(res.body.error).toMatchObject({
      code: 'INVALID_CREDENTIALS',
      message: 'Invalid email or password',
    });
  });

  it('gives the same response for an unknown email', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'who@acme.com', password: PASSWORD });
    expect(res.status).toBe(401);
    expect(res.body.error).toMatchObject({
      code: 'INVALID_CREDENTIALS',
      message: 'Invalid email or password',
    });
  });

  it('rejects invited users who have not set a password yet', async () => {
    prisma.user.findUnique.mockResolvedValueOnce({ ...user, passwordHash: null });
    const res = await request(app).post('/api/v1/auth/login').send({ email: user.email, password: PASSWORD });
    expect(res.status).toBe(401);
  });

  it('blocks disabled users', async () => {
    prisma.user.findUnique.mockResolvedValueOnce({ ...user, isActive: false });
    const res = await request(app).post('/api/v1/auth/login').send({ email: user.email, password: PASSWORD });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('ACCOUNT_DISABLED');
  });

  it('blocks users whose organisation is disabled', async () => {
    prisma.user.findUnique.mockResolvedValueOnce({
      ...user,
      organisation: { ...user.organisation, isActive: false },
    });
    const res = await request(app).post('/api/v1/auth/login').send({ email: user.email, password: PASSWORD });
    expect(res.status).toBe(403);
  });

  it('validates the request body', async () => {
    const res = await request(app).post('/api/v1/auth/login').send({ email: 'not-an-email' });
    expect(res.status).toBe(400);
    const paths = res.body.error.details.map((d) => d.path);
    expect(paths).toEqual(expect.arrayContaining(['email', 'password']));
  });
});

describe('POST /api/v1/auth/set-password', () => {
  const TOKEN = 'raw-invite-token';
  const tokenRecord = (overrides = {}) => ({
    id: '44444444-4444-4444-8444-444444444444',
    userId: user.id,
    expiresAt: new Date(Date.now() + 60_000),
    usedAt: null,
    user: { ...user, passwordHash: null },
    ...overrides,
  });

  it('sets the password from a valid link and burns the token', async () => {
    prisma.passwordSetupToken.findUnique.mockResolvedValueOnce(tokenRecord());
    prisma.passwordSetupToken.updateMany.mockResolvedValue({ count: 1 });

    const res = await request(app)
      .post('/api/v1/auth/set-password')
      .send({ token: TOKEN, password: 'a-brand-new-password' });

    expect(res.status).toBe(200);
    expect(res.body.email).toBe(user.email);
    // Looked up by hash, never by the raw token.
    expect(prisma.passwordSetupToken.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tokenHash: hashToken(TOKEN) } }),
    );
    const { data } = prisma.user.update.mock.calls[0][0];
    expect(await verifyPassword('a-brand-new-password', data.passwordHash)).toBe(true);
    expect(prisma.passwordSetupToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: tokenRecord().id, usedAt: null }) }),
    );
  });

  it.each([
    ['unknown', null],
    ['already used', { usedAt: new Date() }],
    ['expired', { expiresAt: new Date(Date.now() - 1000) }],
  ])('rejects an %s token', async (_label, overrides) => {
    prisma.passwordSetupToken.findUnique.mockResolvedValueOnce(overrides && tokenRecord(overrides));
    const res = await request(app)
      .post('/api/v1/auth/set-password')
      .send({ token: TOKEN, password: 'a-brand-new-password' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_TOKEN');
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('rejects a token claimed by a simultaneous request', async () => {
    prisma.passwordSetupToken.findUnique.mockResolvedValueOnce(tokenRecord());
    prisma.passwordSetupToken.updateMany.mockResolvedValueOnce({ count: 0 });
    const res = await request(app)
      .post('/api/v1/auth/set-password')
      .send({ token: TOKEN, password: 'a-brand-new-password' });
    expect(res.status).toBe(400);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('requires a password of at least 12 characters', async () => {
    const res = await request(app)
      .post('/api/v1/auth/set-password')
      .send({ token: TOKEN, password: 'short' });
    expect(res.status).toBe(400);
    expect(res.body.error.details[0].path).toBe('password');
  });
});

describe('GET /api/v1/auth/me', () => {
  it('returns the signed-in user', async () => {
    const token = signAccessToken(user);
    const res = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ id: user.id, email: user.email });
    expect(res.body.user).not.toHaveProperty('passwordHash');
  });

  it('requires a token', async () => {
    const res = await request(app).get('/api/v1/auth/me');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('rejects a tampered token', async () => {
    const token = signAccessToken(user).slice(0, -2) + 'xx';
    const res = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
    expect(res.body.error.message).toBe('Invalid token');
  });

  it('rejects an expired token', async () => {
    const token = jwt.sign({ org: user.organisationId }, process.env.JWT_SECRET, {
      subject: user.id,
      issuer: 'bicmas-api',
      expiresIn: -10,
    });
    const res = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
    expect(res.body.error.message).toBe('Token has expired');
  });

  it('rejects a token for a user who has since been disabled', async () => {
    const token = signAccessToken(user);
    prisma.user.findUnique.mockResolvedValueOnce({ ...user, isActive: false });
    const res = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
  });
});

describe('access middleware', () => {
  const run = (middleware, auth) => {
    const next = vi.fn();
    middleware({ auth }, {}, next);
    return next.mock.calls[0][0];
  };
  const member = { organisationId: ORG_ID, isSuperAdmin: false, permissions: ['users.view'] };
  const superAdmin = { organisationId: null, isSuperAdmin: true, permissions: [] };

  it('requirePermission allows users whose role grants it', () => {
    expect(run(requirePermission('users.view'), member)).toBeUndefined();
  });

  it('requirePermission forbids users without it', () => {
    expect(run(requirePermission('users.manage'), member).statusCode).toBe(403);
  });

  it('requirePermission keeps super admins out of organisation routes', () => {
    expect(run(requirePermission('users.view'), superAdmin).statusCode).toBe(403);
  });

  it('requireSuperAdmin allows only super admins', () => {
    expect(run(requireSuperAdmin, superAdmin)).toBeUndefined();
    expect(run(requireSuperAdmin, member).statusCode).toBe(403);
  });

  it('both require authentication first', () => {
    expect(run(requirePermission('users.view'), undefined).statusCode).toBe(401);
    expect(run(requireSuperAdmin, undefined).statusCode).toBe(401);
  });

  it('authenticate rejects non-Bearer schemes', async () => {
    const next = vi.fn();
    await authenticate({ headers: { authorization: 'Basic abc' } }, {}, next);
    expect(next.mock.calls[0][0].statusCode).toBe(401);
  });
});

describe('sign-in security', () => {
  const login = () => request(app).post('/api/v1/auth/login').send({ email: user.email, password: PASSWORD });

  it('asks for an emailed code when the organisation requires one', async () => {
    const org = user.organisation;
    user.organisation = { ...org, mfaRequired: true };
    try {
      const res = await login();
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        mfaRequired: true,
        delivery: { channel: 'email', to: 'a**@acme.com' },
      });
      expect(res.body.accessToken).toBeUndefined();
      expect(prisma.user.update).not.toHaveBeenCalled();
    } finally {
      user.organisation = org;
    }
  });

  it('accepts the right code once and counts wrong ones', async () => {
    const { hashToken: h } = await import('../src/lib/invites.js');
    const { createHash } = await import('node:crypto');
    const id = 'c0000000-0000-4000-8000-000000000001';
    const challenge = {
      id,
      userId: user.id,
      tokenHash: h('mfa-token'),
      codeHash: createHash('sha256').update(`${id}:123456`).digest('hex'),
      expiresAt: new Date(Date.now() + 60_000),
      attempts: 1,
      usedAt: null,
      lastSentAt: new Date(),
      sends: 1,
      user,
    };
    prisma.mfaChallenge.findUnique.mockResolvedValue(challenge);
    prisma.mfaChallenge.updateMany.mockResolvedValue({ count: 1 });
    let res = await request(app)
      .post('/api/v1/auth/mfa/verify')
      .send({ mfaToken: 'mfa-token', code: '654321' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'INVALID_CODE', details: { attemptsLeft: 3 } });
    res = await request(app).post('/api/v1/auth/mfa/verify').send({ mfaToken: 'mfa-token', code: '123456' });
    expect(res.status).toBe(200);
    expect(res.body.accessToken).toBeTruthy();
    prisma.mfaChallenge.updateMany.mockResolvedValueOnce({ count: 0 });
    res = await request(app).post('/api/v1/auth/mfa/verify').send({ mfaToken: 'mfa-token', code: '123456' });
    expect(res.body.error.code).toBe('TOO_MANY_ATTEMPTS');
  });

  describe('backup codes', () => {
    const bearer = () => ({ Authorization: `Bearer ${signAccessToken(user)}` });
    const challengeFor = async () => {
      const { hashToken: h } = await import('../src/lib/invites.js');
      return {
        id: 'c0000000-0000-4000-8000-000000000002',
        userId: user.id,
        tokenHash: h('mfa-token'),
        codeHash: 'not-this',
        expiresAt: new Date(Date.now() + 60_000),
        attempts: 0,
        usedAt: null,
        lastSentAt: new Date(),
        sends: 1,
        user,
      };
    };

    it('makes 10 new codes, shown once, replacing the old ones', async () => {
      prisma.$transaction.mockImplementationOnce(async (ops) => Promise.all(ops));
      const res = await request(app)
        .post('/api/v1/auth/mfa/backup-codes')
        .set(bearer())
        .send({ password: PASSWORD });
      expect(res.status).toBe(201);
      expect(res.body.codes).toHaveLength(10);
      expect(new Set(res.body.codes).size).toBe(10);
      for (const code of res.body.codes)
        expect(code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
      expect(prisma.mfaBackupCode.deleteMany).toHaveBeenCalledWith({ where: { userId: user.id } });
      const stored = prisma.mfaBackupCode.createMany.mock.calls[0][0].data;
      expect(stored).toHaveLength(10);
      // Only hashes are kept.
      expect(JSON.stringify(stored)).not.toContain(res.body.codes[0].replaceAll('-', ''));
    });

    it('needs the current password to make them', async () => {
      const res = await request(app)
        .post('/api/v1/auth/mfa/backup-codes')
        .set(bearer())
        .send({ password: 'wrong-password' });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_PASSWORD');
      expect(prisma.mfaBackupCode.createMany).not.toHaveBeenCalled();
    });

    it('says how many are left', async () => {
      const at = new Date('2026-12-20T09:00:00Z');
      prisma.mfaBackupCode.findMany.mockResolvedValue([
        { usedAt: null, createdAt: at },
        { usedAt: at, createdAt: at },
      ]);
      const res = await request(app).get('/api/v1/auth/mfa/backup-codes').set(bearer());
      expect(res.body).toEqual({ total: 2, remaining: 1, createdAt: at.toISOString() });
    });

    it('signs in with an unused backup code, typed any way, and uses it up', async () => {
      prisma.mfaChallenge.findUnique.mockResolvedValue(await challengeFor());
      prisma.mfaChallenge.updateMany.mockResolvedValue({ count: 1 });
      prisma.mfaBackupCode.updateMany.mockResolvedValue({ count: 1 });
      const res = await request(app)
        .post('/api/v1/auth/mfa/verify')
        .send({ mfaToken: 'mfa-token', backupCode: 'abcd-efgh 2345' });
      expect(res.status).toBe(200);
      expect(res.body.accessToken).toBeTruthy();
      const { where } = prisma.mfaBackupCode.updateMany.mock.calls[0][0];
      const { createHash } = await import('node:crypto');
      expect(where).toEqual({
        userId: user.id,
        codeHash: createHash('sha256').update(`backup:${user.id}:ABCDEFGH2345`).digest('hex'),
        usedAt: null,
      });
    });

    it('refuses a used or wrong backup code, counting the attempt', async () => {
      prisma.mfaChallenge.findUnique.mockResolvedValue(await challengeFor());
      prisma.mfaChallenge.updateMany.mockResolvedValue({ count: 1 });
      prisma.mfaBackupCode.updateMany.mockResolvedValue({ count: 0 });
      const res = await request(app)
        .post('/api/v1/auth/mfa/verify')
        .send({ mfaToken: 'mfa-token', backupCode: 'ABCD-EFGH-2345' });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({ code: 'INVALID_CODE', details: { attemptsLeft: 4 } });
    });

    it('takes the emailed code or a backup code, not both', async () => {
      const res = await request(app)
        .post('/api/v1/auth/mfa/verify')
        .send({ mfaToken: 'mfa-token', code: '123456', backupCode: 'ABCD-EFGH-2345' });
      expect(res.status).toBe(400);
    });
  });

  it('answers forgot-password the same for unknown emails', async () => {
    const known = await request(app).post('/api/v1/auth/forgot-password').send({ email: user.email });
    const unknown = await request(app)
      .post('/api/v1/auth/forgot-password')
      .send({ email: 'nobody@acme.com' });
    expect(known.status).toBe(200);
    expect(unknown.body).toEqual(known.body);
    expect(prisma.passwordSetupToken.create).toHaveBeenCalledTimes(1);
    expect(prisma.passwordSetupToken.create.mock.calls[0][0].data.purpose).toBe('reset');
  });

  it('cancels the token on logout', async () => {
    const token = signAccessToken(user);
    const res = await request(app).post('/api/v1/auth/logout').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(204);
    const { jti } = jwt.decode(token);
    expect(prisma.revokedToken.upsert.mock.calls[0][0].where).toEqual({ jti });

    prisma.user.findUnique.mockResolvedValueOnce({ ...user, revokedTokens: [{ jti }] });
    const after = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
    expect(after.status).toBe(401);
  });

  it('rejects tokens issued before a password reset', async () => {
    const token = signAccessToken(user);
    prisma.user.findUnique.mockResolvedValueOnce({ ...user, tokensValidAfter: new Date(Date.now() + 5000) });
    const res = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
  });

  it('reports Microsoft sign-in as unavailable without an app registration', async () => {
    const res = await request(app).get('/api/v1/auth/microsoft/start?org=acme');
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('SSO_UNAVAILABLE');
  });

  it('keeps sign-in settings to organisation admins', async () => {
    const res = await request(app)
      .get('/api/v1/org/sso')
      .set('Authorization', `Bearer ${signAccessToken(user)}`);
    expect(res.status).toBe(403);
  });
});
