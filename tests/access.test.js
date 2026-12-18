import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

// In-memory fakes: no Postgres and no real email.
vi.mock('../src/lib/prisma.js', () => {
  const model = () => ({
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    delete: vi.fn(),
    deleteMany: vi.fn(),
    count: vi.fn(),
  });
  const prisma = {
    user: model(),
    role: model(),
    organisation: model(),
    passwordSetupToken: model(),
    $transaction: vi.fn((fn) => fn(prisma)),
    $disconnect: vi.fn(),
  };
  return { prisma };
});
vi.mock('../src/lib/mailer.js', () => ({ sendMail: vi.fn() }));

const { prisma } = await import('../src/lib/prisma.js');
const { sendMail } = await import('../src/lib/mailer.js');
const { createApp } = await import('../src/app.js');
const { signAccessToken } = await import('../src/lib/jwt.js');
const { hashToken } = await import('../src/lib/invites.js');

const app = createApp();

const ORG_ID = '22222222-2222-4222-8222-222222222222';
const ADMIN_ROLE = { id: 'a0000000-0000-4000-8000-000000000001', isSystem: true, permissions: [] };
const VIEWER_ROLE = {
  id: 'a0000000-0000-4000-8000-000000000002',
  isSystem: false,
  permissions: ['users.view'],
};
const MANAGER_ROLE = {
  id: 'a0000000-0000-4000-8000-000000000003',
  isSystem: false,
  permissions: ['users.view', 'users.manage', 'roles.view', 'roles.manage'],
};

const actors = {
  superAdmin: {
    id: 'b0000000-0000-4000-8000-000000000001',
    organisationId: null,
    isSuperAdmin: true,
    role: null,
  },
  orgAdmin: { id: 'b0000000-0000-4000-8000-000000000002', organisationId: ORG_ID, role: ADMIN_ROLE },
  manager: { id: 'b0000000-0000-4000-8000-000000000003', organisationId: ORG_ID, role: MANAGER_ROLE },
  viewer: { id: 'b0000000-0000-4000-8000-000000000004', organisationId: ORG_ID, role: VIEWER_ROLE },
  // Can manage roles but not users.
  roleEditor: {
    id: 'b0000000-0000-4000-8000-000000000005',
    organisationId: ORG_ID,
    role: {
      id: 'a0000000-0000-4000-8000-000000000004',
      isSystem: false,
      permissions: ['roles.view', 'roles.manage'],
    },
  },
};

/** Makes `authenticate` find the actor, and returns an Authorization header for them. */
function as(name) {
  const actor = {
    isSuperAdmin: false,
    isActive: true,
    organisation: actors[name].organisationId ? { isActive: true } : null,
    ...actors[name],
  };
  prisma.user.findUnique.mockImplementation(async ({ where }) => (where.id === actor.id ? actor : null));
  return { Authorization: `Bearer ${signAccessToken(actor)}` };
}

const userRow = (overrides = {}) => ({
  id: 'c0000000-0000-4000-8000-000000000001',
  email: 'new@acme.com',
  firstName: 'New',
  lastName: 'Person',
  isActive: true,
  passwordHash: null,
  lastLoginAt: null,
  createdAt: new Date(),
  role: { ...VIEWER_ROLE, name: 'Viewer' },
  organisation: { name: 'Acme' },
  ...overrides,
});

beforeEach(() => {
  vi.resetAllMocks();
  prisma.$transaction.mockImplementation((fn) => fn(prisma));
  sendMail.mockResolvedValue(undefined);
});

describe('organisations (super admin)', () => {
  const body = {
    name: 'Acme Ltd',
    subscriptionTier: 'ENTERPRISE_PLUS',
    admin: { name: 'Bo Ss Smith', email: 'Boss@Acme.com' },
  };

  // A tiny in-memory organisations table, enough for create / draft / provision flows.
  let orgs;
  // userTotal -> _count.users; setUpAdmins -> the admins who finished setup (see adminSetupSelect).
  const withCount = ({ userTotal = 0, setUpAdmins = [], ...org }) => ({
    ...org,
    users: setUpAdmins,
    _count: { users: userTotal },
  });
  const columnDefaults = {
    reference: 'ACM-1234-A5',
    features: [],
    billingCycle: 'MONTHLY',
    renewalDate: null,
    shardCount: 1,
  };

  function mockOrganisations() {
    orgs = new Map();
    prisma.organisation.findUnique.mockImplementation(async ({ where }) => {
      const [field, value] = Object.entries(where)[0];
      const org = field === 'id' ? orgs.get(value) : [...orgs.values()].find((o) => o[field] === value);
      return org ? withCount(org) : null;
    });
    prisma.organisation.create.mockImplementation(async ({ data }) => {
      const org = {
        id: ORG_ID,
        ...columnDefaults,
        isActive: true,
        status: 'ACTIVE',
        slug: null,
        subscriptionTier: null,
        draftAdminName: null,
        draftAdminEmail: null,
        provisionedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)),
      };
      orgs.set(org.id, org);
      return withCount(org);
    });
    prisma.organisation.update.mockImplementation(async ({ where, data }) => {
      const org = orgs.get(where.id);
      for (const [k, v] of Object.entries(data)) if (v !== undefined) org[k] = v;
      return withCount(org);
    });
    prisma.organisation.updateMany.mockImplementation(async ({ where, data }) => {
      const org = orgs.get(where.id);
      if (!org || org.status !== where.status) return { count: 0 };
      Object.assign(org, data);
      return { count: 1 };
    });
    prisma.organisation.deleteMany.mockImplementation(async ({ where }) => {
      const org = orgs.get(where.id);
      if (!org || org.status !== where.status) return { count: 0 };
      orgs.delete(where.id);
      return { count: 1 };
    });
    prisma.role.create.mockResolvedValue(ADMIN_ROLE);
    prisma.user.create.mockImplementation(async ({ data }) => {
      orgs.get(data.organisationId).userTotal = 1;
      return {
        id: 'c0000000-0000-4000-8000-0000000000aa',
        ...data,
        isActive: true,
        passwordHash: null,
        lastLoginAt: null,
      };
    });
    prisma.passwordSetupToken.updateMany.mockResolvedValue({ count: 0 });
    prisma.passwordSetupToken.create.mockResolvedValue({});
  }

  function saveDraft(data) {
    const org = {
      id: ORG_ID,
      ...columnDefaults,
      name: 'Acme Ltd',
      status: 'DRAFT',
      isActive: true,
      slug: 'acme',
      subscriptionTier: 'STANDARD',
      draftAdminName: 'Bo Ss',
      draftAdminEmail: 'boss@acme.com',
      provisionedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...data,
    };
    orgs.set(org.id, org);
  }

  it('provisions the organisation, its admin role and an invited admin, and emails the link', async () => {
    const headers = as('superAdmin');
    mockOrganisations();

    const res = await request(app).post('/api/v1/organisations').set(headers).send(body);

    expect(res.status).toBe(201);
    expect(res.body.organisation).toMatchObject({
      name: 'Acme Ltd',
      slug: 'acme-ltd',
      subscriptionTier: 'ENTERPRISE_PLUS',
      subscriptionTierLabel: 'Enterprise Plus',
      status: 'mfa_pending',
      statusLabel: 'MFA Pending',
      userCount: 1,
      initials: 'AL',
      subscription: {
        tier: 'ENTERPRISE_PLUS',
        tierLabel: 'Enterprise Plus',
        billingCycle: 'MONTHLY',
        renewalDate: null,
        renewalLabel: 'Monthly',
      },
      infrastructure: { shardCount: 1, activeShards: 1 },
    });
    expect(res.body.organisation.reference).toMatch(/^AL-\d{4}-[A-Z]\d{1,2}$/);
    expect(res.body.organisation.entitlements.map((e) => e.label)).toEqual([
      'AI Coaching',
      'L&D Library',
      'Assessments',
      'Talent Assessment',
      'Reports',
      'Multi-BU',
      'SAML',
    ]);
    expect(res.body.organisation.provisionedAt).toBeTruthy();
    expect(res.body.organisation).not.toHaveProperty('draftAdmin');
    expect(res.body.admin).toMatchObject({
      email: 'boss@acme.com',
      firstName: 'Bo',
      lastName: 'Ss Smith',
      status: 'invited',
    });
    expect(res.body.admin).not.toHaveProperty('passwordHash');
    expect(res.body.inviteSent).toBe(true);

    expect(prisma.role.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ organisationId: ORG_ID, name: 'Organisation Admin', isSystem: true }),
    });
    expect(prisma.user.create.mock.calls[0][0].data).toMatchObject({
      organisationId: ORG_ID,
      roleId: ADMIN_ROLE.id,
      email: 'boss@acme.com',
    });
    expect(prisma.user.create.mock.calls[0][0].data).not.toHaveProperty('passwordHash');

    // The email carries the raw token; only its hash is stored.
    const mail = sendMail.mock.calls[0][0];
    expect(mail.to).toBe('boss@acme.com');
    const token = mail.text.match(/set-password\?token=([\w-]+)/)[1];
    expect(prisma.passwordSetupToken.create.mock.calls[0][0].data.tokenHash).toBe(hashToken(token));

    // A branded "organisation is ready" email with the organisation's details and the same link.
    expect(mail.subject).toBe('Acme Ltd is ready on BICMAS');
    expect(mail.text).toContain(`Tenant ID: ${res.body.organisation.reference}`);
    expect(mail.text).toContain('Plan: Enterprise Plus');
    expect(mail.html).toContain(res.body.organisation.reference);
    expect(mail.html).toContain(`set-password?token=${token}`);
  });

  it('uses the slug from the form when given', async () => {
    const headers = as('superAdmin');
    mockOrganisations();
    const res = await request(app)
      .post('/api/v1/organisations')
      .set(headers)
      .send({ ...body, slug: 'Acme' });
    expect(res.status).toBe(201);
    expect(res.body.organisation.slug).toBe('acme');
  });

  it('requires a valid subscription tier and admin details to provision', async () => {
    const headers = as('superAdmin');
    mockOrganisations();
    const res = await request(app)
      .post('/api/v1/organisations')
      .set(headers)
      .send({ name: 'Acme Ltd', subscriptionTier: 'GOLD', admin: { name: '', email: 'x' } });
    expect(res.status).toBe(400);
    const paths = res.body.error.details.map((d) => d.path);
    expect(paths).toEqual(expect.arrayContaining(['subscriptionTier', 'admin.name', 'admin.email']));
  });

  it('rejects reserved and badly formed slugs', async () => {
    const headers = as('superAdmin');
    mockOrganisations();
    for (const slug of ['www', 'api', 'Acme Corp', '-acme']) {
      const res = await request(app)
        .post('/api/v1/organisations')
        .set(headers)
        .send({ ...body, slug });
      expect(res.status).toBe(400);
    }
  });

  it('rejects a slug that is already in use', async () => {
    const headers = as('superAdmin');
    mockOrganisations();
    saveDraft({ id: 'e0000000-0000-4000-8000-000000000001', slug: 'acme' });
    const res = await request(app)
      .post('/api/v1/organisations')
      .set(headers)
      .send({ ...body, slug: 'acme' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SLUG_TAKEN');
  });

  it('still creates the organisation when the email fails, so the invite can be resent', async () => {
    const headers = as('superAdmin');
    mockOrganisations();
    sendMail.mockRejectedValueOnce(new Error('SMTP down'));
    const res = await request(app).post('/api/v1/organisations').set(headers).send(body);
    expect(res.status).toBe(201);
    expect(res.body.inviteSent).toBe(false);
  });

  it('resends the admin invite and returns the link, even when the email fails', async () => {
    const headers = as('superAdmin');
    const adminId = 'c0000000-0000-4000-8000-000000000009';
    prisma.user.findFirst.mockResolvedValue(
      userRow({
        id: adminId,
        email: 'boss@acme.com',
        organisation: withCount({
          id: ORG_ID,
          ...columnDefaults,
          name: 'Acme Ltd',
          slug: 'acme',
          isActive: true,
          status: 'ACTIVE',
          subscriptionTier: 'ENTERPRISE_PLUS',
          userTotal: 1,
        }),
      }),
    );
    sendMail.mockRejectedValueOnce(new Error('SMTP down'));
    const res = await request(app)
      .post(`/api/v1/organisations/${ORG_ID}/admins/${adminId}/resend-invite`)
      .set(headers);
    expect(res.status).toBe(200);
    expect(res.body.inviteSent).toBe(false);
    const token = new URL(res.body.inviteUrl).searchParams.get('token');
    expect(res.body.inviteUrl).toMatch(/\/set-password\?token=/);
    // The returned link is the one just issued: its hash is what was stored.
    expect(prisma.passwordSetupToken.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ userId: adminId, tokenHash: hashToken(token) }),
    });
  });

  it('rejects an admin email that is already registered', async () => {
    const headers = as('superAdmin');
    mockOrganisations();
    prisma.user.findUnique.mockImplementation(async ({ where }) =>
      where.id === actors.superAdmin.id
        ? { ...actors.superAdmin, isActive: true, organisation: null }
        : { id: 'someone' },
    );
    const res = await request(app).post('/api/v1/organisations').set(headers).send(body);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_TAKEN');
    expect(prisma.organisation.create).not.toHaveBeenCalled();
  });

  it('saves an incomplete draft without creating any users', async () => {
    const headers = as('superAdmin');
    mockOrganisations();
    const res = await request(app)
      .post('/api/v1/organisations/drafts')
      .set(headers)
      .send({ name: 'Acme Ltd', slug: '', subscriptionTier: '', admin: { name: 'Bo Ss', email: '' } });

    expect(res.status).toBe(201);
    expect(res.body.organisation).toMatchObject({
      status: 'draft',
      slug: null,
      subscriptionTier: null,
      draftAdmin: { name: 'Bo Ss', email: null },
      userCount: 0,
    });
    expect(prisma.user.create).not.toHaveBeenCalled();
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('updates a draft, including clearing fields', async () => {
    const headers = as('superAdmin');
    mockOrganisations();
    saveDraft();
    const res = await request(app)
      .patch(`/api/v1/organisations/${ORG_ID}`)
      .set(headers)
      .send({ subscriptionTier: 'PILOT_TRIAL', slug: null, admin: { name: '', email: 'new@acme.com' } });
    expect(res.status).toBe(200);
    expect(res.body.organisation).toMatchObject({
      status: 'draft',
      slug: null,
      subscriptionTier: 'PILOT_TRIAL',
      draftAdmin: { name: null, email: 'new@acme.com' },
    });
  });

  it('will not provision an incomplete draft, and says what is missing', async () => {
    const headers = as('superAdmin');
    mockOrganisations();
    saveDraft({ slug: null, draftAdminEmail: null });
    const res = await request(app).post(`/api/v1/organisations/${ORG_ID}/provision`).set(headers);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('DRAFT_INCOMPLETE');
    expect(res.body.error.details.map((d) => d.path)).toEqual(['slug', 'admin.email']);
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it('provisions a complete draft and invites its admin', async () => {
    const headers = as('superAdmin');
    mockOrganisations();
    saveDraft();
    const res = await request(app).post(`/api/v1/organisations/${ORG_ID}/provision`).set(headers);

    expect(res.status).toBe(200);
    expect(res.body.organisation).toMatchObject({ status: 'mfa_pending', slug: 'acme', userCount: 1 });
    expect(res.body.organisation).not.toHaveProperty('draftAdmin');
    expect(res.body.admin).toMatchObject({ email: 'boss@acme.com', firstName: 'Bo', lastName: 'Ss' });
    expect(orgs.get(ORG_ID)).toMatchObject({ draftAdminName: null, draftAdminEmail: null });
    expect(sendMail).toHaveBeenCalledTimes(1);

    const again = await request(app).post(`/api/v1/organisations/${ORG_ID}/provision`).set(headers);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ALREADY_PROVISIONED');
  });

  it('locks the slug and admin once provisioned, but allows tier changes and suspension', async () => {
    const headers = as('superAdmin');
    mockOrganisations();
    saveDraft({ status: 'ACTIVE', draftAdminName: null, draftAdminEmail: null });

    const locked = await request(app)
      .patch(`/api/v1/organisations/${ORG_ID}`)
      .set(headers)
      .send({ slug: 'other' });
    expect(locked.status).toBe(400);

    const tier = await request(app)
      .patch(`/api/v1/organisations/${ORG_ID}`)
      .set(headers)
      .send({ subscriptionTier: 'ENTERPRISE_PLUS' });
    expect(tier.status).toBe(200);
    expect(tier.body.organisation.subscriptionTier).toBe('ENTERPRISE_PLUS');

    const suspended = await request(app)
      .patch(`/api/v1/organisations/${ORG_ID}`)
      .set(headers)
      .send({ isActive: false });
    expect(suspended.body.organisation.status).toBe('suspended');
  });

  it('deletes drafts but not provisioned organisations', async () => {
    const headers = as('superAdmin');
    mockOrganisations();
    saveDraft({ status: 'ACTIVE' });
    const active = await request(app).delete(`/api/v1/organisations/${ORG_ID}`).set(headers);
    expect(active.status).toBe(409);

    saveDraft();
    const draft = await request(app).delete(`/api/v1/organisations/${ORG_ID}`).set(headers);
    expect(draft.status).toBe(204);
    expect(orgs.has(ORG_ID)).toBe(false);
  });

  it('lists the subscription tiers with their default features', async () => {
    const res = await request(app).get('/api/v1/organisations/subscription-tiers').set(as('superAdmin'));
    expect(res.status).toBe(200);
    expect(res.body.tiers).toEqual([
      {
        value: 'ENTERPRISE_PLUS',
        label: 'Enterprise Plus',
        defaultFeatures: [
          'ai_coaching',
          'ld_library',
          'assessments',
          'talent_assessment',
          'reports',
          'multi_bu',
          'saml',
        ],
      },
      { value: 'STANDARD', label: 'Standard', defaultFeatures: ['ld_library', 'assessments', 'reports'] },
      {
        value: 'PILOT_TRIAL',
        label: 'Pilot / Trial',
        defaultFeatures: ['ai_coaching', 'assessments', 'reports'],
      },
    ]);
  });

  it('lists the feature checklist', async () => {
    const res = await request(app).get('/api/v1/organisations/features').set(as('superAdmin'));
    expect(res.status).toBe(200);
    expect(res.body.features.map((f) => f.label)).toEqual([
      'AI Coaching',
      'L&D Library',
      'Assessments',
      'Talent Assessment',
      'Reports',
      'Multi-BU',
      'SAML',
    ]);
    expect(res.body.features[0]).toEqual({
      key: 'ai_coaching',
      label: 'AI Coaching',
      description: 'AI Coaching workspace with the talking avatar coach',
    });
  });

  it("gives a new organisation its tier's default features", async () => {
    const headers = as('superAdmin');
    mockOrganisations();
    const res = await request(app)
      .post('/api/v1/organisations')
      .set(headers)
      .send({ ...body, subscriptionTier: 'STANDARD' });
    expect(res.status).toBe(201);
    expect(res.body.organisation.features).toEqual(['ld_library', 'assessments', 'reports']);
  });

  it('stores the ticked features when the defaults are changed', async () => {
    const headers = as('superAdmin');
    mockOrganisations();
    const res = await request(app)
      .post('/api/v1/organisations')
      .set(headers)
      .send({ ...body, subscriptionTier: 'STANDARD', features: ['reports', 'ai_coaching', 'reports'] });
    expect(res.status).toBe(201);
    // Deduplicated and in checklist order.
    expect(res.body.organisation.features).toEqual(['ai_coaching', 'reports']);
  });

  it('rejects unknown features', async () => {
    const headers = as('superAdmin');
    mockOrganisations();
    const res = await request(app)
      .post('/api/v1/organisations')
      .set(headers)
      .send({ ...body, features: ['teleportation'] });
    expect(res.status).toBe(400);
  });

  it('drafts start with no features until a tier is chosen', async () => {
    const headers = as('superAdmin');
    mockOrganisations();
    const res = await request(app).post('/api/v1/organisations/drafts').set(headers).send({ name: 'Acme' });
    expect(res.body.organisation.features).toEqual([]);
  });

  it("resets features to the new tier's defaults when the tier changes without a feature list", async () => {
    const headers = as('superAdmin');
    mockOrganisations();
    saveDraft({ subscriptionTier: 'STANDARD', features: ['ld_library', 'assessments', 'reports'] });

    const res = await request(app)
      .patch(`/api/v1/organisations/${ORG_ID}`)
      .set(headers)
      .send({ subscriptionTier: 'PILOT_TRIAL' });
    expect(res.body.organisation.features).toEqual(['ai_coaching', 'assessments', 'reports']);
  });

  it('keeps custom features when only other fields change', async () => {
    const headers = as('superAdmin');
    mockOrganisations();
    saveDraft({ status: 'ACTIVE', subscriptionTier: 'STANDARD', features: ['reports', 'saml'] });

    const renamed = await request(app)
      .patch(`/api/v1/organisations/${ORG_ID}`)
      .set(headers)
      .send({ name: 'Acme Group', subscriptionTier: 'STANDARD' });
    expect(renamed.body.organisation.features).toEqual(['reports', 'saml']);

    const edited = await request(app)
      .patch(`/api/v1/organisations/${ORG_ID}`)
      .set(headers)
      .send({ features: ['assessments'] });
    expect(edited.body.organisation.features).toEqual(['assessments']);
  });

  it('checks slug availability', async () => {
    const headers = as('superAdmin');
    mockOrganisations();
    saveDraft({ slug: 'acme' });
    const check = (slug) =>
      request(app).get('/api/v1/organisations/slug-availability').query({ slug }).set(headers);

    expect((await check('acme')).body).toMatchObject({ available: false, reason: 'taken' });
    expect((await check('www')).body).toMatchObject({ available: false, reason: 'reserved' });
    expect((await check('Not Valid')).body).toMatchObject({ available: false, reason: 'invalid' });
    expect((await check('Globex')).body).toEqual({ slug: 'globex', available: true });
  });

  it('filters the list by status', async () => {
    const headers = as('superAdmin');
    prisma.organisation.findMany.mockResolvedValue([]);
    prisma.organisation.count.mockResolvedValue(0);
    const whereFor = async (status) => {
      prisma.organisation.findMany.mockClear();
      const res = await request(app).get(`/api/v1/organisations?status=${status}`).set(headers);
      expect(res.status).toBe(200);
      return prisma.organisation.findMany.mock.calls[0][0].where.AND[0];
    };
    const setUpAdmin = { role: { isSystem: true }, passwordHash: { not: null } };

    expect(await whereFor('suspended')).toEqual({ status: 'ACTIVE', isActive: false });
    expect(await whereFor('draft')).toEqual({ status: 'DRAFT' });
    expect(await whereFor('active')).toEqual({
      status: 'ACTIVE',
      isActive: true,
      users: { some: setUpAdmin },
    });
    expect(await whereFor('mfa_pending')).toEqual({
      status: 'ACTIVE',
      isActive: true,
      users: { none: setUpAdmin },
    });
    expect((await request(app).get('/api/v1/organisations?status=nope').set(headers)).status).toBe(400);
  });

  it('searches by name, tenant ID, slug or UUID, and pages the results', async () => {
    const headers = as('superAdmin');
    mockOrganisations();
    saveDraft({ status: 'ACTIVE', setUpAdmins: [{ id: 'x' }], userTotal: 4 });
    prisma.organisation.findMany.mockImplementation(async () => [...orgs.values()].map(withCount));
    prisma.organisation.count.mockResolvedValue(51);

    const res = await request(app)
      .get('/api/v1/organisations')
      .query({ search: 'ID: FEE-8831-N31', page: 3, pageSize: 10 })
      .set(headers);
    expect(res.status).toBe(200);
    expect(res.body.pagination).toEqual({ page: 3, pageSize: 10, total: 51, totalPages: 6 });
    expect(res.body.organisations[0]).toMatchObject({
      status: 'active',
      userCount: 4,
      reference: 'ACM-1234-A5',
    });

    const args = prisma.organisation.findMany.mock.calls[0][0];
    expect(args).toMatchObject({ skip: 20, take: 10 });
    expect(args.where.AND[0].OR).toEqual([
      { name: { contains: 'FEE-8831-N31', mode: 'insensitive' } },
      { reference: { contains: 'FEE-8831-N31', mode: 'insensitive' } },
      { slug: { contains: 'FEE-8831-N31', mode: 'insensitive' } },
    ]);

    prisma.organisation.findMany.mockClear();
    await request(app).get('/api/v1/organisations').query({ search: ORG_ID }).set(headers);
    expect(prisma.organisation.findMany.mock.calls[0][0].where.AND[0].OR).toContainEqual({ id: ORG_ID });
  });

  it('sorts the list by a column', async () => {
    const headers = as('superAdmin');
    prisma.organisation.findMany.mockResolvedValue([]);
    prisma.organisation.count.mockResolvedValue(0);
    const orderFor = async (query) => {
      prisma.organisation.findMany.mockClear();
      await request(app).get('/api/v1/organisations').query(query).set(headers);
      return prisma.organisation.findMany.mock.calls[0][0].orderBy;
    };

    expect((await orderFor({}))[0]).toEqual({ createdAt: 'desc' });
    expect((await orderFor({ sort: 'name' }))[0]).toEqual({ name: 'asc' });
    expect((await orderFor({ sort: 'name', order: 'desc' }))[0]).toEqual({ name: 'desc' });
    expect((await orderFor({ sort: 'subscription' }))[0]).toEqual({
      subscriptionTier: { sort: 'asc', nulls: 'last' },
    });
    expect((await orderFor({ sort: 'status' })).slice(0, 2)).toEqual([
      { status: 'asc' },
      { isActive: 'desc' },
    ]);
    expect((await request(app).get('/api/v1/organisations?sort=bogus').set(headers)).status).toBe(400);
  });

  it('shows an active tenant once an admin has finished setup, and suspended ones with no live shards', async () => {
    const headers = as('superAdmin');
    mockOrganisations();
    saveDraft({ status: 'ACTIVE', setUpAdmins: [{ id: 'x' }], shardCount: 3 });
    prisma.user.findMany.mockResolvedValue([]);

    const active = await request(app).get(`/api/v1/organisations/${ORG_ID}`).set(headers);
    expect(active.body.organisation).toMatchObject({
      status: 'active',
      statusLabel: 'Active',
      infrastructure: { shardCount: 3, activeShards: 3 },
    });

    orgs.get(ORG_ID).isActive = false;
    const suspended = await request(app).get(`/api/v1/organisations/${ORG_ID}`).set(headers);
    expect(suspended.body.organisation).toMatchObject({
      status: 'suspended',
      infrastructure: { shardCount: 3, activeShards: 0 },
    });
  });

  it('handles annual billing and renewal dates', async () => {
    const headers = as('superAdmin');
    mockOrganisations();

    // Annual without a date on a live tenant: renews a year from today.
    const created = await request(app)
      .post('/api/v1/organisations')
      .set(headers)
      .send({ ...body, billingCycle: 'ANNUAL', shardCount: 3 });
    expect(created.status).toBe(201);
    const nextYear = new Date().getUTCFullYear() + 1;
    expect(created.body.organisation.subscription.billingCycle).toBe('ANNUAL');
    expect(created.body.organisation.subscription.renewalDate.startsWith(String(nextYear))).toBe(true);
    expect(created.body.organisation.infrastructure).toEqual({ shardCount: 3, activeShards: 3 });

    // Explicit date, shown as "12 Jan 2027".
    const dated = await request(app)
      .patch(`/api/v1/organisations/${ORG_ID}`)
      .set(headers)
      .send({ renewalDate: '2027-01-12' });
    expect(dated.status).toBe(200);
    expect(dated.body.organisation.subscription).toMatchObject({
      renewalDate: '2027-01-12',
      renewalLabel: '12 Jan 2027',
    });

    // Back to monthly clears the date; a date with monthly billing is rejected.
    const monthly = await request(app)
      .patch(`/api/v1/organisations/${ORG_ID}`)
      .set(headers)
      .send({ billingCycle: 'MONTHLY' });
    expect(monthly.body.organisation.subscription).toMatchObject({
      renewalDate: null,
      renewalLabel: 'Monthly',
    });
    const bad = await request(app)
      .patch(`/api/v1/organisations/${ORG_ID}`)
      .set(headers)
      .send({ renewalDate: '2027-01-12' });
    expect(bad.status).toBe(400);
    expect(
      (
        await request(app)
          .patch(`/api/v1/organisations/${ORG_ID}`)
          .set(headers)
          .send({ renewalDate: '12/01/2027' })
      ).status,
    ).toBe(400);
    expect(
      (await request(app).patch(`/api/v1/organisations/${ORG_ID}`).set(headers).send({ shardCount: 0 }))
        .status,
    ).toBe(400);
  });

  it('gives an annual draft a renewal date when it is provisioned', async () => {
    const headers = as('superAdmin');
    mockOrganisations();
    saveDraft({ billingCycle: 'ANNUAL' });
    const res = await request(app).post(`/api/v1/organisations/${ORG_ID}/provision`).set(headers);
    expect(res.status).toBe(200);
    expect(res.body.organisation.subscription.renewalDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('is closed to organisation users, even admins', async () => {
    const res = await request(app).get('/api/v1/organisations').set(as('orgAdmin'));
    expect(res.status).toBe(403);
  });
});

describe('roles', () => {
  const roleRow = (data) => ({
    id: 'd0000000-0000-4000-8000-000000000001',
    description: null,
    isSystem: false,
    createdAt: new Date(),
    updatedAt: new Date(),
    _count: { users: 0 },
    ...data,
  });

  it('lets an org admin create a role with any permissions', async () => {
    const headers = as('orgAdmin');
    prisma.role.create.mockImplementation(async ({ data }) => roleRow(data));
    const res = await request(app)
      .post('/api/v1/roles')
      .set(headers)
      .send({ name: 'Field Supervisor', permissions: ['users.view', 'users.manage', 'users.view'] });

    expect(res.status).toBe(201);
    expect(res.body.role).toMatchObject({
      name: 'Field Supervisor',
      permissions: ['users.view', 'users.manage'],
    });
    expect(prisma.role.create.mock.calls[0][0].data.organisationId).toBe(ORG_ID);
  });

  it('rejects permissions that are not in the catalogue', async () => {
    const res = await request(app)
      .post('/api/v1/roles')
      .set(as('orgAdmin'))
      .send({ name: 'Odd', permissions: ['everything'] });
    expect(res.status).toBe(400);
  });

  it('stops users from granting permissions they do not hold', async () => {
    const res = await request(app)
      .post('/api/v1/roles')
      .set(as('roleEditor'))
      .send({ name: 'Sneaky', permissions: ['users.manage'] });
    expect(res.status).toBe(403);
    expect(prisma.role.create).not.toHaveBeenCalled();
  });

  it('protects the Organisation Admin role from edits', async () => {
    const headers = as('orgAdmin');
    prisma.role.findFirst.mockResolvedValue(
      roleRow({ name: 'Organisation Admin', isSystem: true, permissions: [] }),
    );
    const res = await request(app)
      .patch(`/api/v1/roles/${ADMIN_ROLE.id}`)
      .set(headers)
      .send({ name: 'Boss' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('SYSTEM_ROLE');
  });

  it('refuses to delete a role that is still assigned', async () => {
    const headers = as('orgAdmin');
    prisma.role.findFirst.mockResolvedValue(
      roleRow({ name: 'Viewer', permissions: [], _count: { users: 3 } }),
    );
    const res = await request(app).delete(`/api/v1/roles/${VIEWER_ROLE.id}`).set(headers);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ROLE_IN_USE');
  });

  it('only looks up roles inside the caller’s organisation', async () => {
    const headers = as('orgAdmin');
    prisma.role.findFirst.mockResolvedValue(null);
    const res = await request(app).get(`/api/v1/roles/${VIEWER_ROLE.id}`).set(headers);
    expect(res.status).toBe(404);
    expect(prisma.role.findFirst.mock.calls[0][0].where).toEqual({
      id: VIEWER_ROLE.id,
      organisationId: ORG_ID,
    });
  });

  it('needs roles.view to list roles', async () => {
    const res = await request(app).get('/api/v1/roles').set(as('viewer'));
    expect(res.status).toBe(403);
  });
});

describe('users', () => {
  it('invites a user with a role and returns their link instead of emailing it', async () => {
    const headers = as('orgAdmin');
    prisma.role.findFirst.mockResolvedValue(VIEWER_ROLE);
    prisma.user.create.mockResolvedValue(userRow());
    prisma.passwordSetupToken.updateMany.mockResolvedValue({ count: 0 });
    prisma.passwordSetupToken.create.mockResolvedValue({});

    const res = await request(app)
      .post('/api/v1/users')
      .set(headers)
      .send({ email: 'new@acme.com', firstName: 'New', lastName: 'Person', roleId: VIEWER_ROLE.id });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ user: { status: 'invited' }, inviteSent: false });
    expect(res.body.inviteUrl).toMatch(/\/set-password\?token=/);
    // The link is the one just issued: its hash is what was stored.
    const token = new URL(res.body.inviteUrl).searchParams.get('token');
    expect(prisma.passwordSetupToken.create.mock.calls[0][0].data.tokenHash).toBe(hashToken(token));
    expect(prisma.user.create.mock.calls[0][0].data).toMatchObject({
      organisationId: ORG_ID,
      roleId: VIEWER_ROLE.id,
    });
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('only lets org admins hand out the admin role', async () => {
    const headers = as('manager');
    prisma.role.findFirst.mockResolvedValue(ADMIN_ROLE);
    const res = await request(app)
      .post('/api/v1/users')
      .set(headers)
      .send({ email: 'new@acme.com', firstName: 'New', lastName: 'Person', roleId: ADMIN_ROLE.id });
    expect(res.status).toBe(403);
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it('keeps at least one active organisation admin', async () => {
    const headers = as('orgAdmin');
    const otherAdmin = userRow({
      id: 'c0000000-0000-4000-8000-000000000009',
      role: { ...ADMIN_ROLE, name: 'Organisation Admin' },
    });
    prisma.user.findFirst.mockResolvedValue(otherAdmin);
    prisma.user.count.mockResolvedValue(0);
    const res = await request(app)
      .patch(`/api/v1/users/${otherAdmin.id}`)
      .set(headers)
      .send({ isActive: false });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('LAST_ADMIN');
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('stops non-admins from changing an admin', async () => {
    const headers = as('manager');
    const admin = userRow({
      id: 'c0000000-0000-4000-8000-000000000009',
      role: { ...ADMIN_ROLE, name: 'Organisation Admin' },
    });
    prisma.user.findFirst.mockResolvedValue(admin);
    const res = await request(app).patch(`/api/v1/users/${admin.id}`).set(headers).send({ isActive: false });
    expect(res.status).toBe(403);
  });

  it('stops users from changing their own role', async () => {
    const headers = as('orgAdmin');
    prisma.user.findFirst.mockResolvedValue(
      userRow({ id: actors.orgAdmin.id, role: { ...ADMIN_ROLE, name: 'Organisation Admin' } }),
    );
    const res = await request(app)
      .patch(`/api/v1/users/${actors.orgAdmin.id}`)
      .set(headers)
      .send({ roleId: VIEWER_ROLE.id });
    expect(res.status).toBe(403);
  });

  it('resends an invite as a new link to copy, without emailing it', async () => {
    const headers = as('orgAdmin');
    prisma.user.findFirst.mockResolvedValue(userRow());
    prisma.passwordSetupToken.updateMany.mockResolvedValue({ count: 1 });
    prisma.passwordSetupToken.create.mockResolvedValue({});
    const res = await request(app).post(`/api/v1/users/${userRow().id}/resend-invite`).set(headers);
    expect(res.status).toBe(200);
    expect(res.body.inviteSent).toBe(false);
    const token = new URL(res.body.inviteUrl).searchParams.get('token');
    expect(prisma.passwordSetupToken.create.mock.calls[0][0].data.tokenHash).toBe(hashToken(token));
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('will not resend an invite to someone who already set a password', async () => {
    const headers = as('orgAdmin');
    prisma.user.findFirst.mockResolvedValue(userRow({ passwordHash: 'set' }));
    const res = await request(app).post(`/api/v1/users/${userRow().id}/resend-invite`).set(headers);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ALREADY_ACTIVATED');
  });

  it('keeps super admins out of organisation user lists', async () => {
    const res = await request(app).get('/api/v1/users').set(as('superAdmin'));
    expect(res.status).toBe(403);
  });
});

describe('requireFeature middleware', () => {
  it('lets organisations with the feature through, and blocks the rest', async () => {
    const { requireFeature } = await import('../src/middleware/auth.js');
    const run = (features) => {
      const next = vi.fn();
      requireFeature('ai_coaching')({ auth: { features } }, {}, next);
      return next.mock.calls[0][0];
    };
    expect(run(['ai_coaching', 'reports'])).toBeUndefined();
    const err = run(['reports']);
    expect(err.statusCode).toBe(403);
    expect(err.code).toBe('FEATURE_NOT_ENABLED');
  });
});
