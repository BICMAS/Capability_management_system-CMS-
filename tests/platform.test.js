import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

vi.mock('../src/lib/prisma.js', () => {
  const model = () => ({ findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn(), groupBy: vi.fn() });
  return {
    prisma: {
      user: model(),
      organisation: model(),
      tenantUsage: model(),
      $queryRaw: vi.fn(),
      $executeRaw: vi.fn(),
      $disconnect: vi.fn(),
    },
  };
});
vi.mock('../src/lib/mailer.js', () => ({ sendMail: vi.fn() }));

const { prisma } = await import('../src/lib/prisma.js');
const { createApp } = await import('../src/app.js');
const { signAccessToken } = await import('../src/lib/jwt.js');
const meter = await import('../src/lib/usageMeter.js');
const { initials, lastMonths } = await import('../src/modules/platform/platform.service.js');

const app = createApp();
const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const ORG_C = '33333333-3333-4333-8333-333333333333';

const superAdmin = { id: 'b0000000-0000-4000-8000-000000000001', organisationId: null, isSuperAdmin: true };
const orgUser = {
  id: 'b0000000-0000-4000-8000-000000000002',
  organisationId: ORG_A,
  isSuperAdmin: false,
  role: { isSystem: true, permissions: [] },
};

function as(actor) {
  const user = {
    isActive: true,
    organisation: actor.organisationId ? { isActive: true, features: [] } : null,
    role: null,
    ...actor,
  };
  prisma.user.findUnique.mockImplementation(async ({ where }) => (where.id === user.id ? user : null));
  return { Authorization: `Bearer ${signAccessToken(user)}` };
}

beforeEach(async () => {
  vi.clearAllMocks();
  prisma.$executeRaw.mockResolvedValue(1);
  await meter.flushUsage(); // empty the buffer between tests
  vi.clearAllMocks();
});

describe('initials', () => {
  it.each([
    ['Global Enterprise Corp', 'GEC'],
    ['The Health Society', 'THS'],
    ['Feeleep', 'FEE'],
    ['Acme', 'ACM'],
    ['  north-west   trading co ltd ', 'NWT'],
    ['TechHub Solutions', 'THS'],
    ['Acme Corp', 'AC'],
  ])('%s -> %s', (name, expected) => expect(initials(name)).toBe(expected));
});

describe('lastMonths', () => {
  it('ends with the current month and crosses year boundaries', () => {
    const months = lastMonths(3, new Date('2027-01-15T12:00:00Z')).map((d) => d.toISOString().slice(0, 7));
    expect(months).toEqual(['2026-11', '2026-12', '2027-01']);
  });
});

describe('usage meter', () => {
  it('counts requests per organisation per hour and writes them in one batch', async () => {
    meter.recordRequest(ORG_A, new Date('2026-11-27T10:05:00Z'));
    meter.recordRequest(ORG_A, new Date('2026-11-27T10:55:00Z'));
    meter.recordRequest(ORG_B, new Date('2026-11-27T11:00:00Z'));
    meter.recordRequest(null);
    expect(meter._pendingUsage()).toEqual({
      [`${ORG_A}|${Date.parse('2026-11-27T10:00:00Z')}`]: 2,
      [`${ORG_B}|${Date.parse('2026-11-27T11:00:00Z')}`]: 1,
    });

    await meter.flushUsage();
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    expect(meter._pendingUsage()).toEqual({});
  });

  it('keeps counts for a retry when the write fails', async () => {
    prisma.$executeRaw.mockRejectedValueOnce(new Error('connection lost'));
    meter.recordRequest(ORG_A);
    await meter.flushUsage();
    expect(Object.values(meter._pendingUsage())).toEqual([1]);
  });

  it('counts authenticated tenant requests but not super admin requests', async () => {
    await request(app).get('/api/v1/auth/me').set(as(orgUser));
    await request(app).get('/api/v1/auth/me').set(as(superAdmin));
    const counts = meter._pendingUsage();
    expect(Object.keys(counts)).toHaveLength(1);
    expect(Object.keys(counts)[0].startsWith(ORG_A)).toBe(true);
  });
});

describe('GET /api/v1/platform/overview', () => {
  function mockData() {
    prisma.organisation.count.mockResolvedValueOnce(142).mockResolvedValueOnce(4);
    prisma.user.count.mockResolvedValue(124582);
    const thisMonth = new Date().toISOString().slice(0, 7);
    prisma.$queryRaw.mockResolvedValue([{ month: thisMonth, requests: 48_400_000n }]);
    prisma.tenantUsage.groupBy.mockResolvedValue([
      { organisationId: ORG_B, _sum: { requestCount: 2_400_000 } },
      { organisationId: ORG_A, _sum: { requestCount: 4_100_000 } },
    ]);
    prisma.organisation.findMany.mockResolvedValue([
      {
        id: ORG_A,
        reference: 'GEC-8821-X9',
        name: 'Global Enterprise Corp',
        slug: 'gec',
        subscriptionTier: 'ENTERPRISE_PLUS',
        status: 'ACTIVE',
        isActive: true,
        users: [{ id: 'admin-who-set-up' }],
        _count: { users: 12402 },
      },
      {
        id: ORG_B,
        reference: 'THS-4412-A2',
        name: 'The Health Society',
        slug: 'ths',
        subscriptionTier: 'STANDARD',
        status: 'ACTIVE',
        isActive: true,
        users: [], // admin has not finished setup
        _count: { users: 8105 },
      },
      {
        id: ORG_C,
        reference: 'FEE-8831-N31',
        name: 'Feeleep',
        slug: 'feeleep',
        subscriptionTier: 'PILOT_TRIAL',
        status: 'ACTIVE',
        isActive: false,
        users: [],
        _count: { users: 3 },
      },
    ]);
  }

  it('returns the dashboard numbers', async () => {
    mockData();
    const res = await request(app).get('/api/v1/platform/overview').set(as(superAdmin));
    expect(res.status).toBe(200);
    expect(res.body.activeTenants).toEqual({ total: 142, addedThisWeek: 4 });
    expect(res.body.globalUserBase).toEqual({ total: 124582 });

    expect(res.body.activityTrend).toHaveLength(5);
    expect(res.body.activityTrend.at(-1).requests).toBe(48_400_000);
    expect(res.body.activityTrend[0].requests).toBe(0); // months without data are zero
    expect(res.body.activityTrend[0].label).toMatch(/^[A-Z][a-z]{2}$/);

    expect(res.body.topTenants.map((t) => t.initials)).toEqual(['GEC', 'THS', 'FEE']);
    expect(res.body.topTenants[0]).toMatchObject({
      name: 'Global Enterprise Corp',
      userCount: 12402,
      apiRequests24h: 4_100_000,
      subscriptionTierLabel: 'Enterprise Plus',
      status: 'active',
      reference: 'GEC-8821-X9',
    });
    expect(res.body.topTenants[1]).toMatchObject({ status: 'mfa_pending', statusLabel: 'MFA Pending' });
    expect(res.body.topTenants[2]).toMatchObject({ apiRequests24h: 0, status: 'suspended' });
  });

  it('honours months and limit', async () => {
    mockData();
    const res = await request(app).get('/api/v1/platform/overview?months=12&limit=1').set(as(superAdmin));
    expect(res.status).toBe(200);
    expect(res.body.activityTrend).toHaveLength(12);
    expect(res.body.topTenants).toHaveLength(1);
  });

  it('rejects bad query values', async () => {
    const res = await request(app).get('/api/v1/platform/overview?months=0').set(as(superAdmin));
    expect(res.status).toBe(400);
  });

  it('is for super admins only', async () => {
    expect((await request(app).get('/api/v1/platform/overview')).status).toBe(401);
    expect((await request(app).get('/api/v1/platform/overview').set(as(orgUser))).status).toBe(403);
  });
});
