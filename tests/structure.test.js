import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

vi.mock('../src/lib/prisma.js', () => {
  const model = () => ({
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    count: vi.fn(),
    createMany: vi.fn(),
    groupBy: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  });
  return {
    prisma: {
      user: model(),
      organisation: model(),
      department: model(),
      jobRole: model(),
      employee: model(),
      $executeRaw: vi.fn(),
      $transaction: vi.fn(),
      $disconnect: vi.fn(),
    },
  };
});
vi.mock('../src/lib/mailer.js', () => ({ sendMail: vi.fn() }));

const { prisma } = await import('../src/lib/prisma.js');
const { createApp } = await import('../src/app.js');
const { signAccessToken } = await import('../src/lib/jwt.js');
const { percent } = await import('../src/modules/structure/structure.service.js');

const app = createApp();
const ORG = '11111111-1111-4111-8111-111111111111';
const IT = 'd0000000-0000-4000-8000-000000000001';
const FIN = 'd0000000-0000-4000-8000-000000000002';
const LEGAL = 'd0000000-0000-4000-8000-000000000003';

function as({ permissions = [], isSystem = false, isSuperAdmin = false } = {}) {
  const user = {
    id: 'b0000000-0000-4000-8000-000000000009',
    organisationId: isSuperAdmin ? null : ORG,
    isSuperAdmin,
    isActive: true,
    organisation: isSuperAdmin ? null : { isActive: true, features: [] },
    role: isSuperAdmin ? null : { isSystem, permissions },
  };
  prisma.user.findUnique.mockImplementation(async ({ where }) => (where.id === user.id ? user : null));
  return { Authorization: `Bearer ${signAccessToken(user)}` };
}
const admin = () => as({ isSystem: true });

const departments = [
  { id: FIN, name: 'Finance & Accounting', shortName: 'Finance', isCore: true },
  { id: IT, name: 'Information Technology', shortName: 'IT', isCore: false },
  { id: LEGAL, name: 'Legal', shortName: null, isCore: false },
];

function mockStructure() {
  prisma.department.findMany.mockResolvedValue(departments);
  prisma.jobRole.groupBy.mockResolvedValue([
    { departmentId: FIN, status: 'PUBLISHED', _count: { _all: 5 } },
    { departmentId: FIN, status: 'APPROVED', _count: { _all: 1 } },
    { departmentId: FIN, status: 'AWAITING_REVIEW', _count: { _all: 9 } },
    { departmentId: FIN, status: 'DRAFT', _count: { _all: 2 } },
    { departmentId: FIN, status: 'CHANGES_REQUESTED', _count: { _all: 1 } },
    { departmentId: IT, status: 'PUBLISHED', _count: { _all: 3 } },
  ]);
  prisma.employee.groupBy.mockResolvedValue([
    { departmentId: FIN, _count: { _all: 40 } },
    { departmentId: IT, _count: { _all: 12 } },
  ]);
  // workforce, then aligned employees
  prisma.employee.count.mockResolvedValueOnce(60).mockResolvedValueOnce(55);
}

beforeEach(() => {
  vi.resetAllMocks();
  prisma.$executeRaw.mockResolvedValue(1);
  prisma.department.findMany.mockResolvedValue([]); // the department tree
});

describe('percent', () => {
  it('rounds down and handles empty totals', () => {
    expect(percent(112, 148)).toBe(75);
    expect(percent(199, 200)).toBe(99);
    expect(percent(5, 5)).toBe(100);
    expect(percent(0, 0)).toBe(0);
  });
});

describe('GET /api/v1/org/overview', () => {
  it('returns the cards, the distribution chart and structure health', async () => {
    mockStructure();
    const res = await request(app).get('/api/v1/org/overview').set(admin());
    expect(res.status).toBe(200);
    expect(res.body.totals).toEqual({
      departments: 3,
      roles: 21,
      approvedProfiles: 9,
      awaitingApproval: 9,
      draftProfiles: 3,
      workforce: 60,
    });
    expect(res.body.profileDistribution).toEqual([
      {
        departmentId: FIN,
        name: 'Finance & Accounting',
        label: 'Finance',
        approved: 6,
        pending: 9,
        draft: 3,
        total: 18,
      },
      {
        departmentId: IT,
        name: 'Information Technology',
        label: 'IT',
        approved: 3,
        pending: 0,
        draft: 0,
        total: 3,
      },
      { departmentId: LEGAL, name: 'Legal', label: 'Legal', approved: 0, pending: 0, draft: 0, total: 0 },
    ]);
    expect(res.body.structureHealth).toEqual({
      approvedProfilesPercent: 42,
      employeeRoleMappingPercent: 91,
      mappedEmployees: 55,
    });
    // Only active job roles count, and only this organisation's.
    expect(prisma.jobRole.groupBy.mock.calls[0][0].where).toMatchObject({
      organisationId: ORG,
      isActive: true,
    });
  });

  it('works for an empty organisation', async () => {
    prisma.department.findMany.mockResolvedValue([]);
    prisma.jobRole.groupBy.mockResolvedValue([]);
    prisma.employee.groupBy.mockResolvedValue([]);
    prisma.employee.count.mockResolvedValue(0);
    const res = await request(app).get('/api/v1/org/overview').set(admin());
    expect(res.status).toBe(200);
    expect(res.body.totals.roles).toBe(0);
    expect(res.body.structureHealth.approvedProfilesPercent).toBe(0);
  });

  it('needs structure.view', async () => {
    expect((await request(app).get('/api/v1/org/overview')).status).toBe(401);
    expect(
      (
        await request(app)
          .get('/api/v1/org/overview')
          .set(as({ permissions: ['users.view'] }))
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .get('/api/v1/org/overview')
          .set(as({ isSuperAdmin: true }))
      ).status,
    ).toBe(403);
    mockStructure();
    expect(
      (
        await request(app)
          .get('/api/v1/org/overview')
          .set(as({ permissions: ['structure.view'] }))
      ).status,
    ).toBe(200);
  });
});

describe('departments', () => {
  it('lists departments with counts and health', async () => {
    mockStructure();
    const res = await request(app).get('/api/v1/org/departments?search=fin').set(admin());
    expect(res.status).toBe(200);
    expect(res.body.departments[0]).toMatchObject({
      name: 'Finance & Accounting',
      label: 'Finance',
      isCore: true,
      roleCount: 18,
      teamSize: 40,
      profiles: { approved: 6, pending: 9, draft: 3 },
      healthPercent: 33,
    });
    expect(res.body.departments[2]).toMatchObject({ roleCount: 0, teamSize: 0, healthPercent: 0 });
    expect(prisma.department.findMany.mock.calls[0][0].where.OR[0].name).toEqual({
      contains: 'fin',
      mode: 'insensitive',
    });
  });

  it('exports CSV', async () => {
    mockStructure();
    prisma.department.findMany.mockResolvedValue([
      { ...departments[0], name: '=HYPERLINK("x")' },
      departments[1],
    ]);
    const res = await request(app).get('/api/v1/org/departments/export').set(admin());
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toMatch(
      /^attachment; filename="?departments-\d{4}-\d{2}-\d{2}\.csv"?$/,
    );
    const lines = res.text
      .replace(/^\uFEFF/, '')
      .trim()
      .split('\r\n');
    expect(lines[0]).toBe(
      'name,parent,path,short_name,core,roles,team_size,approved_profiles,pending_profiles,draft_profiles,health_percent',
    );
    // Formulas are neutralised and quotes escaped.
    expect(lines[1]).toBe(`"'=HYPERLINK(""x"")",,"'=HYPERLINK(""x"")",Finance,yes,18,40,6,9,3,33`);
  });

  it('shows one department with its job roles', async () => {
    prisma.department.findFirst.mockResolvedValue(departments[0]);
    prisma.jobRole.groupBy.mockResolvedValue([
      { departmentId: FIN, status: 'PUBLISHED', _count: { _all: 1 } },
    ]);
    prisma.employee.groupBy.mockResolvedValue([]);
    prisma.jobRole.findMany.mockResolvedValue([
      { id: 'r1', title: 'Accountant', status: 'PUBLISHED', _count: { employees: 4 } },
    ]);
    const res = await request(app).get(`/api/v1/org/departments/${FIN}`).set(admin());
    expect(res.status).toBe(200);
    expect(res.body.department.roles).toEqual([
      { id: 'r1', title: 'Accountant', status: 'published', profile: 'approved', employeeCount: 4 },
    ]);
    expect(prisma.department.findFirst.mock.calls[0][0].where).toEqual({ id: FIN, organisationId: ORG });
  });

  it('404s for a department in another organisation', async () => {
    prisma.department.findFirst.mockResolvedValue(null);
    const res = await request(app).get(`/api/v1/org/departments/${FIN}`).set(admin());
    expect(res.status).toBe(404);
  });

  it('creates a department', async () => {
    prisma.department.findFirst.mockResolvedValue(null);
    prisma.department.create.mockImplementation(async ({ data }) => ({ id: LEGAL, ...data }));
    const res = await request(app)
      .post('/api/v1/org/departments')
      .set(admin())
      .send({ name: '  Legal  ', shortName: '' });
    expect(res.status).toBe(201);
    expect(res.body.department).toMatchObject({
      name: 'Legal',
      shortName: null,
      label: 'Legal',
      isCore: false,
    });
    expect(prisma.department.create.mock.calls[0][0].data.organisationId).toBe(ORG);
  });

  it('refuses a name already used, ignoring case', async () => {
    prisma.department.findFirst.mockResolvedValue({ id: FIN });
    const res = await request(app).post('/api/v1/org/departments').set(admin()).send({ name: 'legal' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('DEPARTMENT_EXISTS');
  });

  it('validates the name', async () => {
    const res = await request(app).post('/api/v1/org/departments').set(admin()).send({ name: 'X' });
    expect(res.status).toBe(400);
  });

  it('renames a department', async () => {
    prisma.department.findFirst
      .mockResolvedValueOnce(departments[2]) // exists
      .mockResolvedValueOnce(null) // name free
      .mockResolvedValueOnce({ ...departments[2], name: 'Legal & Compliance' }); // reload
    prisma.department.update.mockResolvedValue({ id: LEGAL });
    prisma.jobRole.groupBy.mockResolvedValue([]);
    prisma.employee.groupBy.mockResolvedValue([]);
    prisma.jobRole.findMany.mockResolvedValue([]);
    const res = await request(app)
      .patch(`/api/v1/org/departments/${LEGAL}`)
      .set(admin())
      .send({ name: 'Legal & Compliance', isCore: true });
    expect(res.status).toBe(200);
    expect(res.body.department.name).toBe('Legal & Compliance');
    expect(prisma.department.update.mock.calls[0][0].data).toEqual({
      name: 'Legal & Compliance',
      isCore: true,
    });
  });

  it('deletes only an empty department', async () => {
    prisma.department.findFirst.mockResolvedValue(departments[0]);
    prisma.jobRole.count.mockResolvedValueOnce(3);
    prisma.employee.count.mockResolvedValueOnce(0);
    const busy = await request(app).delete(`/api/v1/org/departments/${FIN}`).set(admin());
    expect(busy.status).toBe(409);
    expect(busy.body.error).toMatchObject({
      code: 'DEPARTMENT_IN_USE',
      details: { jobRoles: 3, employees: 0 },
    });
    expect(prisma.department.delete).not.toHaveBeenCalled();

    prisma.jobRole.count.mockResolvedValueOnce(0);
    prisma.employee.count.mockResolvedValueOnce(0);
    const ok = await request(app).delete(`/api/v1/org/departments/${FIN}`).set(admin());
    expect(ok.status).toBe(204);
    expect(prisma.department.delete).toHaveBeenCalledWith({ where: { id: FIN } });
  });

  it('needs structure.manage to change departments', async () => {
    const viewer = as({ permissions: ['structure.view'] });
    expect(
      (await request(app).post('/api/v1/org/departments').set(viewer).send({ name: 'Legal' })).status,
    ).toBe(403);
    expect((await request(app).delete(`/api/v1/org/departments/${FIN}`).set(viewer)).status).toBe(403);
  });
});

describe('sub-departments', () => {
  // Technology > Infrastructure > Networks > Wireless > Access points (5 levels), plus Legal.
  const ids = ['a', 'b', 'c', 'd', 'e'].map((x) => `${x.repeat(8)}-0000-4000-8000-000000000000`);
  const tree = [
    { id: ids[0], name: 'Technology', shortName: null, parentId: null },
    { id: ids[1], name: 'Infrastructure', shortName: null, parentId: ids[0] },
    { id: ids[2], name: 'Networks', shortName: null, parentId: ids[1] },
    { id: ids[3], name: 'Wireless', shortName: null, parentId: ids[2] },
    { id: ids[4], name: 'Access points', shortName: null, parentId: ids[3] },
    { id: LEGAL, name: 'Legal', shortName: null, parentId: null },
  ];
  beforeEach(() => prisma.department.findMany.mockResolvedValue(tree));

  it('refuses to put a department under one of its own sub-departments', async () => {
    prisma.department.findFirst.mockResolvedValueOnce(tree[1]);
    const res = await request(app)
      .patch(`/api/v1/org/departments/${ids[1]}`)
      .set(admin())
      .send({ parentId: ids[3] });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('DEPARTMENT_LOOP');
    expect(prisma.department.update).not.toHaveBeenCalled();
  });

  it('refuses a sixth level', async () => {
    prisma.department.findFirst.mockResolvedValueOnce(null); // name free
    const res = await request(app)
      .post('/api/v1/org/departments')
      .set(admin())
      .send({ name: 'Too deep', parentId: ids[4] });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('TOO_DEEP');
  });

  it('refuses to move a branch where it would end up too deep', async () => {
    // Infrastructure's branch is 4 levels; under Legal (level 1) it reaches level 5: allowed.
    prisma.department.findFirst.mockResolvedValueOnce(tree[1]).mockResolvedValueOnce(tree[1]);
    prisma.department.update.mockResolvedValue({ id: ids[1] });
    prisma.jobRole.groupBy.mockResolvedValue([]);
    prisma.employee.groupBy.mockResolvedValue([]);
    prisma.jobRole.findMany.mockResolvedValue([]);
    const ok = await request(app)
      .patch(`/api/v1/org/departments/${ids[1]}`)
      .set(admin())
      .send({ parentId: LEGAL });
    expect(ok.status).toBe(200);
    // Technology's branch is 5 levels; under Legal it would reach level 6.
    prisma.department.findFirst.mockResolvedValueOnce(tree[0]);
    const deep = await request(app)
      .patch(`/api/v1/org/departments/${ids[0]}`)
      .set(admin())
      .send({ parentId: LEGAL });
    expect(deep.status).toBe(422);
    expect(deep.body.error.code).toBe('TOO_DEEP');
  });

  it('keeps a department with sub-departments', async () => {
    prisma.department.findFirst.mockResolvedValueOnce(tree[0]);
    prisma.department.count.mockResolvedValue(1);
    const res = await request(app).delete(`/api/v1/org/departments/${ids[0]}`).set(admin());
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('HAS_SUB_DEPARTMENTS');
  });

  it('lists departments as a tree with paths', async () => {
    prisma.jobRole.groupBy.mockResolvedValue([]);
    prisma.employee.groupBy.mockResolvedValue([{ departmentId: ids[2], _count: { _all: 4 } }]);
    const res = await request(app).get('/api/v1/org/departments?view=tree').set(admin());
    expect(res.status).toBe(200);
    expect(res.body.departments.map((d) => d.name)).toEqual(['Legal', 'Technology']);
    const tech = res.body.departments[1];
    expect(tech.withSubDepartments).toEqual({ departments: 5, roleCount: 0, teamSize: 4 });
    expect(tech.children[0].children[0].path).toEqual(['Technology', 'Infrastructure', 'Networks']);
    expect(tech.children[0].children[0].level).toBe(3);
  });

  it('imports departments with parents, parents first', async () => {
    prisma.jobRole.findMany.mockResolvedValue([]);
    prisma.$transaction.mockImplementation(async (fn) => fn(prisma));
    let n = 0;
    prisma.department.create.mockImplementation(async () => ({ id: `new-${++n}` }));
    const bad = await request(app)
      .post('/api/v1/org/import')
      .set(admin())
      .send({
        departments: [
          { name: 'Payroll', parent: 'People' },
          { name: 'People', parent: 'Legal' },
          { name: 'Loop A', parent: 'Loop B' },
          { name: 'Loop B', parent: 'Loop A' },
        ],
        dryRun: true,
      });
    expect(bad.body.valid).toBe(false);
    expect(bad.body.errors.map((e) => e.row)).toEqual([3, 4]);
    const ok = await request(app)
      .post('/api/v1/org/import')
      .set(admin())
      .send({
        departments: [
          { name: 'Payroll', parent: 'People' },
          { name: 'People', parent: 'Legal' },
        ],
      });
    expect(ok.status).toBe(200);
    expect(prisma.department.create.mock.calls.map((c) => [c[0].data.name, c[0].data.parentId])).toEqual([
      ['People', LEGAL],
      ['Payroll', 'new-1'],
    ]);
  });
});

describe('organisation industry and country', () => {
  const settingsRow = (o = {}) => ({
    name: 'Acme',
    reference: 'ACM-0001-A01',
    slug: 'acme',
    contactEmail: null,
    logoMimeType: null,
    primaryColour: null,
    accentColour: null,
    profileVerification: 'approval_required',
    skillAddition: 'library_or_custom',
    industry: null,
    country: null,
    updatedAt: new Date(),
    ...o,
  });

  it('saves them in the settings, with the country name', async () => {
    prisma.organisation.update.mockResolvedValue(settingsRow({ industry: 'Banking', country: 'NG' }));
    const res = await request(app)
      .put('/api/v1/org/settings')
      .set(admin())
      .send({ industry: ' Banking ', country: 'ng' });
    expect(res.status).toBe(200);
    expect(prisma.organisation.update.mock.calls[0][0].data).toEqual({ industry: 'Banking', country: 'NG' });
    expect(res.body.settings).toMatchObject({ industry: 'Banking', country: 'NG', countryName: 'Nigeria' });
  });

  it('refuses a made-up country code', async () => {
    const res = await request(app).put('/api/v1/org/settings').set(admin()).send({ country: 'XX' });
    expect(res.status).toBe(400);
    expect(prisma.organisation.update).not.toHaveBeenCalled();
  });

  it('can clear them', async () => {
    prisma.organisation.update.mockResolvedValue(settingsRow());
    const res = await request(app)
      .put('/api/v1/org/settings')
      .set(admin())
      .send({ industry: null, country: null });
    expect(res.status).toBe(200);
    expect(res.body.settings).toMatchObject({ industry: null, country: null, countryName: null });
  });

  it('shows them on the overview', async () => {
    mockStructure();
    prisma.organisation.findUnique.mockResolvedValue({ name: 'Acme', industry: 'Banking', country: 'GB' });
    const res = await request(app).get('/api/v1/org/overview').set(admin());
    expect(res.body.organisation).toEqual({
      name: 'Acme',
      industry: 'Banking',
      country: 'GB',
      countryName: 'United Kingdom',
    });
  });
});
