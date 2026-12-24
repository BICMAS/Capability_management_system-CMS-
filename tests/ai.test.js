import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

vi.mock('../src/lib/prisma.js', () => {
  const model = () => ({ findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn() });
  return {
    prisma: {
      user: model(),
      organisation: model(),
      department: model(),
      jobRole: model(),
      employee: model(),
      employeeCapability: model(),
      skill: model(),
      jobRoleSkill: model(),
      learningResource: model(),
      trainingItem: model(),
      $executeRaw: vi.fn(),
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
const USER = 'b0000000-0000-4000-8000-000000000001';
const ME = 'c0000000-0000-4000-8000-000000000001';
const OTHER = 'c0000000-0000-4000-8000-000000000002';
const ROLE = 'e0000000-0000-4000-8000-000000000001';
const DEPT = 'd0000000-0000-4000-8000-000000000001';
const WHEN = new Date('2026-12-01T00:00:00Z');

function as({ permissions = [], organisationId = ORG, features = [] } = {}) {
  const user = {
    id: USER,
    organisationId,
    isSuperAdmin: !organisationId,
    isActive: true,
    organisation: organisationId ? { isActive: true, features } : null,
    role: organisationId ? { name: 'Staff', isSystem: false, permissions } : null,
  };
  prisma.user.findUnique.mockImplementation(async ({ where }) => (where.id === USER ? user : null));
  return { Authorization: `Bearer ${signAccessToken(user)}` };
}

const dbEmployee = (overrides = {}) => ({
  id: OTHER,
  userId: null,
  organisationId: ORG,
  fullName: 'Grace Obi',
  jobRoleId: ROLE,
  managerId: null,
  startDate: null,
  department: { id: DEPT, name: 'Finance' },
  jobRole: { title: 'Analyst', status: 'DRAFT', profileGeneratedAt: WHEN, updatedAt: WHEN },
  ...overrides,
});

/** findFirst by userId is "who is the caller?"; any other findFirst returns `found`. */
function employees({ caller = null, found = null }) {
  prisma.employee.findFirst.mockImplementation(async ({ where }) => (where.userId ? caller : found));
}

const get = (path, headers) =>
  request(app)
    .get(`/api/ai/v1${path}`)
    .set(headers ?? {});

beforeEach(() => vi.resetAllMocks());

describe('every /api/ai/v1 route', () => {
  it('needs a signed-in user', async () => {
    expect((await get('/me')).status).toBe(401);
  });

  it('refuses super admins, who have no organisation', async () => {
    expect((await get('/me', as({ organisationId: null }))).status).toBe(403);
  });

  it('is never cached, and states its version', async () => {
    employees({});
    const res = await get('/me', as());
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers['x-api-version']).toBe('1');
  });

  it('rejects ids that are not uuids', async () => {
    expect((await get('/employees/abc', as())).status).toBe(400);
  });
});

describe('GET /me', () => {
  it('links the account to its employee record', async () => {
    employees({ caller: { id: ME, jobRoleId: ROLE } });
    const res = await get('/me', as());
    expect(res.body).toEqual({ user_id: USER, employee_id: ME, tenant_id: ORG, roles: ['Staff'] });
  });
});

describe('GET /employees/:id', () => {
  it('returns your own record', async () => {
    employees({ found: dbEmployee({ id: ME, userId: USER }) });
    const res = await get(`/employees/${ME}`, as());
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      id: ME,
      user_id: USER,
      tenant_id: ORG,
      name: 'Grace Obi',
      job_title: 'Analyst',
      department: { id: DEPT, name: 'Finance' },
      role_id: ROLE,
      role_profile_version: null, // a draft is not a version anyone agreed
      manager_id: null,
      joined_at: null,
    });
    expect(prisma.employee.findFirst.mock.calls[0][0].where).toEqual({
      id: ME,
      organisationId: ORG,
      removedAt: null,
    });
  });

  it('returns your direct report, but hides colleagues', async () => {
    employees({ caller: { id: ME }, found: dbEmployee({ managerId: ME }) });
    expect((await get(`/employees/${OTHER}`, as())).status).toBe(200);
    employees({ caller: { id: ME }, found: dbEmployee({ managerId: OTHER }) });
    expect((await get(`/employees/${OTHER}`, as())).status).toBe(404);
  });

  it('hides everyone when your account has no employee record', async () => {
    employees({ found: dbEmployee({ managerId: null }) });
    expect((await get(`/employees/${OTHER}`, as())).status).toBe(404);
  });

  it('returns anyone with users.view', async () => {
    employees({ found: dbEmployee() });
    expect((await get(`/employees/${OTHER}`, as({ permissions: ['users.view'] }))).status).toBe(200);
  });
});

describe('GET /employees/:id/capabilities', () => {
  const withAssessments = (options = {}) => as({ ...options, features: ['assessments'] });
  const row = {
    skillKey: 'name:incident response',
    skillName: 'Incident Response',
    verifiedLevel: 3,
    verifiedAt: WHEN,
    verifiedById: USER,
    selfAssessedLevel: 4,
    selfAssessedAt: WHEN,
  };

  it('returns the levels, keyed like the role profile', async () => {
    employees({ caller: { id: ME }, found: dbEmployee({ managerId: ME }) });
    prisma.employeeCapability.findMany.mockResolvedValue([row]);
    const res = await get(`/employees/${OTHER}/capabilities`, withAssessments());
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      items: [
        {
          skill_id: 'name:incident response',
          name: 'Incident Response',
          verified_level: 3,
          verified_at: WHEN.toISOString(),
          verified_by: USER,
          self_assessed_level: 4,
          self_assessed_at: WHEN.toISOString(),
          evidence_ids: [],
        },
      ],
      next_cursor: null,
    });
    expect(prisma.employeeCapability.findMany.mock.calls[0][0].where).toEqual({
      employeeId: OTHER,
      organisationId: ORG,
    });
  });

  it('hides colleagues', async () => {
    employees({ caller: { id: ME }, found: dbEmployee({ managerId: OTHER }) });
    const res = await get(`/employees/${OTHER}/capabilities`, withAssessments());
    expect(res.status).toBe(404);
    expect(prisma.employeeCapability.findMany).not.toHaveBeenCalled();
  });

  it('needs the assessments feature', async () => {
    const res = await get(`/employees/${OTHER}/capabilities`, as({ permissions: ['users.view'] }));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FEATURE_NOT_ENABLED');
  });
});

describe('GET /managers/:id/direct-reports', () => {
  it('lists your own reports', async () => {
    employees({ caller: { id: ME } });
    prisma.employee.findMany.mockResolvedValue([{ id: OTHER, fullName: 'Grace Obi', jobRoleId: null }]);
    const res = await get(`/managers/${ME}/direct-reports`, as());
    expect(res.body).toEqual({
      items: [{ employee_id: OTHER, name: 'Grace Obi', role_id: null }],
      next_cursor: null,
    });
    expect(prisma.employee.findMany.mock.calls[0][0].where).toEqual({
      managerId: ME,
      organisationId: ORG,
      removedAt: null,
    });
  });

  it("refuses someone else's reports", async () => {
    employees({ caller: { id: ME } });
    expect((await get(`/managers/${OTHER}/direct-reports`, as())).status).toBe(403);
  });
});

describe('GET /org/units', () => {
  beforeEach(() => {
    prisma.organisation.findUnique.mockResolvedValue({ id: ORG, name: 'Acme', updatedAt: WHEN });
    prisma.employee.count.mockResolvedValue(9);
    prisma.department.findMany.mockResolvedValue([
      { id: DEPT, name: 'Finance', updatedAt: WHEN, _count: { employees: 4 } },
    ]);
  });

  it('lists the organisation and its departments', async () => {
    const res = await get('/org/units', as({ permissions: ['structure.view'] }));
    expect(res.status).toBe(200);
    expect(res.body.items).toMatchObject([
      { id: ORG, type: 'organisation', parent_id: null, headcount: 9 },
      { id: DEPT, type: 'department', parent_id: ORG, headcount: 4 },
    ]);
  });

  it('filters by parent and by date', async () => {
    const admin = { permissions: ['structure.view'] };
    const children = await get(`/org/units?parent_id=${ORG}`, as(admin));
    expect(children.body.items.map((u) => u.id)).toEqual([DEPT]);
    const recent = await get('/org/units?updated_since=2026-12-05T00:00:00Z', as(admin));
    expect(recent.body.items).toEqual([]);
  });

  it('needs structure.view', async () => {
    expect((await get('/org/units', as())).status).toBe(403);
  });
});

describe('GET /roles/:id and /roles/:id/profile', () => {
  const jobRole = (overrides = {}) => ({
    id: ROLE,
    title: 'Analyst',
    overview: '',
    status: 'NOT_PROFILED',
    jobDescription: '',
    profileGeneratedAt: null,
    updatedAt: WHEN,
    department: { id: DEPT, name: 'Finance' },
    _count: { employees: 2 },
    skills: [],
    ...overrides,
  });
  const viewer = () => as({ permissions: ['structure.view'] });

  it('returns a job role', async () => {
    prisma.jobRole.findFirst.mockResolvedValue(jobRole());
    const res = await get(`/roles/${ROLE}`, viewer());
    expect(res.body).toEqual({
      id: ROLE,
      title: 'Analyst',
      department: { id: DEPT, name: 'Finance' },
      status: 'draft',
      current_profile_version: null,
      overview: null,
      job_description: null,
      employee_count: 2,
      updated_at: WHEN.toISOString(),
    });
    expect(prisma.jobRole.findFirst.mock.calls[0][0].where).toEqual({ id: ROLE, organisationId: ORG });
  });

  it('shows your own role without structure.view, but not others', async () => {
    prisma.jobRole.findFirst.mockResolvedValue(jobRole());
    employees({ caller: { id: ME, jobRoleId: ROLE } });
    expect((await get(`/roles/${ROLE}`, as())).status).toBe(200);
    employees({ caller: { id: ME, jobRoleId: null } });
    expect((await get(`/roles/${ROLE}`, as())).status).toBe(404);
  });

  it('returns the approved skills of a published role', async () => {
    const skill = {
      id: 's1',
      skillRef: null,
      name: 'Stakeholder Management',
      category: 'Behavioural',
      requiredLevel: 3,
      weight: 0.7,
    };
    prisma.jobRole.findFirst.mockResolvedValue(
      jobRole({
        status: 'PUBLISHED',
        profileGeneratedAt: WHEN,
        skills: [
          skill,
          { ...skill, id: 's2', skillRef: 'SCTY', name: 'Information Security', category: 'Security' },
          { ...skill, requiredLevel: null },
        ],
      }),
    );
    const res = await get(`/roles/${ROLE}/profile`, viewer());
    expect(res.body).toEqual({
      role_id: ROLE,
      title: 'Analyst',
      version: WHEN.toISOString(),
      status: 'published',
      requirements: [
        {
          skill_id: 'name:stakeholder management',
          name: 'Stakeholder Management',
          required_level: 3,
          category: 'behavioural',
          weight: 0.7,
        },
        {
          skill_id: 'ref:scty',
          name: 'Information Security',
          required_level: 3,
          category: 'technical',
          weight: 0.7,
        },
      ],
    });
    expect(prisma.jobRole.findFirst.mock.calls[0][0].select.skills.where).toEqual({ isApproved: true });
    expect((await get(`/roles/${ROLE}/profile?version=old`, viewer())).status).toBe(404);
  });

  it('never returns a draft profile', async () => {
    prisma.jobRole.findFirst.mockResolvedValue(jobRole({ status: 'DRAFT', profileGeneratedAt: WHEN }));
    expect((await get(`/roles/${ROLE}/profile`, viewer())).status).toBe(404);
  });
});

describe('GET /skills/:skillId (BE-022)', () => {
  const SKILL_TIME = new Date('2026-12-10T00:00:00Z');
  const ORG_TIME = new Date('2026-12-15T00:00:00Z');
  const organisation = (levelFramework = null) =>
    prisma.organisation.findUnique.mockResolvedValue({ levelFramework, updatedAt: ORG_TIME });

  it('gives a library skill with one indicator per framework level', async () => {
    prisma.skill.findFirst.mockResolvedValue({
      name: 'Customer focus',
      category: 'Behavioural',
      description: 'Puts customers first',
      isActive: true,
      updatedAt: SKILL_TIME,
    });
    organisation([{ level: 4, label: 'Trusted', description: 'Handles difficult customers alone' }]);
    const res = await get(`/skills/${encodeURIComponent('name:Customer  Focus')}`, as());

    expect(res.status).toBe(200);
    expect(prisma.skill.findFirst.mock.calls[0][0].where).toEqual({
      organisationId: ORG,
      nameKey: 'customer focus',
    });
    expect(res.body).toMatchObject({
      id: 'name:customer focus',
      name: 'Customer focus',
      description: 'Puts customers first',
      category: 'behavioural',
      status: 'published',
      version: ORG_TIME.toISOString(),
      updated_at: ORG_TIME.toISOString(),
    });
    expect(res.body.levels).toHaveLength(7);
    expect(res.body.levels[3]).toEqual({
      level: 4,
      label: 'Trusted',
      description: 'Handles difficult customers alone',
      indicators: [
        { id: 'name:customer focus#L4', text: 'Customer focus: Handles difficult customers alone' },
      ],
    });
    expect(res.body.levels[0]).toMatchObject({ level: 1, label: 'Follow' }); // the default for levels not set
  });

  it('falls back to a job role skill, approved ones first', async () => {
    prisma.skill.findFirst.mockResolvedValue(null);
    prisma.jobRoleSkill.findFirst.mockResolvedValue({
      name: 'Information security',
      category: null,
      description: null,
      updatedAt: SKILL_TIME,
    });
    organisation();
    const res = await get(`/skills/${encodeURIComponent('ref:SCTY')}`, as());

    expect(res.status).toBe(200);
    expect(prisma.skill.findFirst.mock.calls[0][0].where).toEqual({
      organisationId: ORG,
      ref: { equals: 'SCTY', mode: 'insensitive' },
    });
    const query = prisma.jobRoleSkill.findFirst.mock.calls[0][0];
    expect(query.where).toEqual({
      jobRole: { organisationId: ORG },
      skillRef: { equals: 'SCTY', mode: 'insensitive' },
    });
    expect(query.orderBy).toEqual([{ isApproved: 'desc' }, { updatedAt: 'desc' }]);
    expect(res.body).toMatchObject({
      id: 'ref:scty',
      name: 'Information security',
      category: 'technical',
      description: null,
    });
  });

  it('marks an inactive library skill archived', async () => {
    prisma.skill.findFirst.mockResolvedValue({
      name: 'Typing',
      category: 'technical',
      description: '',
      isActive: false,
      updatedAt: SKILL_TIME,
    });
    organisation();
    const res = await get('/skills/name%3Atyping', as());
    expect(res.body.status).toBe('archived');
  });

  it('is not found when no skill matches', async () => {
    prisma.skill.findFirst.mockResolvedValue(null);
    prisma.jobRoleSkill.findFirst.mockResolvedValue(null);
    const res = await get('/skills/name%3Aunknown', as());
    expect(res.status).toBe(404);
  });

  it('needs a skillKey', async () => {
    const res = await get('/skills/customer-focus', as());
    expect(res.status).toBe(400);
  });
});

describe('the learning library and training (BE-040 … BE-042)', () => {
  const withLibrary = (options = {}) => as({ ...options, features: ['ld_library'] });
  const RESOURCE = 'f0000000-0000-4000-8000-000000000001';
  const NEXT = 'f0000000-0000-4000-8000-000000000002';
  const resource = (overrides = {}) => ({
    id: RESOURCE,
    organisationId: ORG,
    title: 'Incident command basics',
    provider: 'Acme Academy',
    type: 'course',
    url: 'https://learn.example/ic',
    description: '',
    durationMinutes: 90,
    skillKeys: ['name:incident response'],
    skillNames: ['Incident Response'],
    level: 3,
    isActive: true,
    updatedAt: WHEN,
    ...overrides,
  });

  it('lists the library as catalogue items, filtered and in pages', async () => {
    prisma.learningResource.findMany.mockResolvedValue([resource(), resource({ id: NEXT })]);
    const res = await get(
      '/learning/catalogue?status=active&limit=1&updated_since=2026-11-01T00:00:00Z' +
        '&skill_id=name%3Aplanning%2C%20budgeting%2Cref%3ASCTY',
      withLibrary(),
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      items: [
        {
          id: RESOURCE,
          title: 'Incident command basics',
          description: null,
          kind: 'course',
          provider: 'Acme Academy',
          format: null,
          duration_minutes: 90,
          skill_ids: ['name:incident response'],
          target_levels: [3],
          tags: [],
          status: 'active',
          scenario_id: null,
          updated_at: WHEN.toISOString(),
        },
      ],
      next_cursor: RESOURCE,
    });
    const query = prisma.learningResource.findMany.mock.calls[0][0];
    // A comma inside a skill name does not split it.
    expect(query.where).toEqual({
      organisationId: ORG,
      isActive: true,
      skillKeys: { hasSome: ['name:planning, budgeting', 'ref:SCTY'] },
      updatedAt: { gte: new Date('2026-11-01T00:00:00Z') },
    });
    expect(query).toMatchObject({ orderBy: { id: 'asc' }, take: 2 });
  });

  it('continues from a cursor, and ends with next_cursor null', async () => {
    prisma.learningResource.findMany.mockResolvedValue([resource({ id: NEXT, isActive: false })]);
    const res = await get(`/learning/catalogue?cursor=${RESOURCE}`, withLibrary());
    expect(res.body.next_cursor).toBeNull();
    expect(res.body.items[0].status).toBe('retired');
    expect(prisma.learningResource.findMany.mock.calls[0][0]).toMatchObject({
      where: { organisationId: ORG, id: { gt: RESOURCE } },
      take: 101,
    });
  });

  it('needs the L&D Library feature', async () => {
    const res = await get('/learning/catalogue', as());
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FEATURE_NOT_ENABLED');
  });

  it('rejects an unknown status', async () => {
    expect((await get('/learning/catalogue?status=archived', withLibrary())).status).toBe(400);
  });

  it('returns one item from your organisation, or 404', async () => {
    prisma.learningResource.findFirst.mockResolvedValueOnce(resource({ isActive: false }));
    const res = await get(`/learning/catalogue/${RESOURCE}`, withLibrary());
    expect(res.body).toMatchObject({ id: RESOURCE, status: 'retired' });
    expect(prisma.learningResource.findFirst.mock.calls[0][0].where).toEqual({
      id: RESOURCE,
      organisationId: ORG,
    });

    prisma.learningResource.findFirst.mockResolvedValueOnce(null);
    expect((await get(`/learning/catalogue/${NEXT}`, withLibrary())).status).toBe(404);
  });

  it("lists an employee's training as learning records", async () => {
    employees({ caller: { id: ME }, found: dbEmployee({ managerId: ME }) });
    const started = new Date('2026-12-02T09:00:00Z');
    prisma.trainingItem.findMany.mockResolvedValue([
      {
        id: 't1',
        resourceId: RESOURCE,
        title: 'Incident command workshop',
        skillKey: null,
        status: 'in_progress',
        dueDate: new Date('2027-01-15T00:00:00Z'),
        startedAt: started,
        completedAt: null,
        resource: { type: 'workshop', provider: 'Acme Academy', skillKeys: ['name:incident response'] },
      },
      {
        id: 't2',
        resourceId: null,
        title: 'Shadow the on-call lead',
        skillKey: 'name:incident response',
        status: 'cancelled',
        dueDate: null,
        startedAt: null,
        completedAt: null,
        resource: null,
      },
    ]);
    const res = await get(`/employees/${OTHER}/learning-records`, withLibrary());
    expect(res.body).toEqual({
      items: [
        {
          id: 't1',
          record_type: 'workshop',
          source: 'catalogue',
          catalogue_item_id: RESOURCE,
          title: 'Incident command workshop',
          provider: 'Acme Academy',
          skill_ids: ['name:incident response'],
          status: 'in_progress',
          progress_pct: null,
          started_at: started.toISOString(),
          completed_at: null,
          expires_at: null,
          due_date: '2027-01-15',
        },
        {
          id: 't2',
          record_type: 'external',
          source: 'external',
          catalogue_item_id: null,
          title: 'Shadow the on-call lead',
          provider: null,
          skill_ids: ['name:incident response'],
          status: 'withdrawn',
          progress_pct: null,
          started_at: null,
          completed_at: null,
          expires_at: null,
          due_date: null,
        },
      ],
      next_cursor: null,
    });
    expect(prisma.trainingItem.findMany.mock.calls[0][0].where).toEqual({
      employeeId: OTHER,
      organisationId: ORG,
    });
  });

  it("hides colleagues' training", async () => {
    employees({ caller: { id: ME }, found: dbEmployee({ managerId: OTHER }) });
    const res = await get(`/employees/${OTHER}/learning-records`, withLibrary());
    expect(res.status).toBe(404);
    expect(prisma.trainingItem.findMany).not.toHaveBeenCalled();
  });
});
