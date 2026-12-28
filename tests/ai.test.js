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
      orgAssessmentQuestion: model(),
      trainingItem: model(),
      assessment: model(),
      evidence: model(),
      evidenceFile: model(),
      goal: model(),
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

  it("uses the skill's own level wording and indicators where it has them", async () => {
    prisma.skill.findFirst.mockResolvedValue({
      name: 'Negotiation',
      category: 'technical',
      description: '',
      isActive: true,
      updatedAt: SKILL_TIME,
      levels: [
        {
          level: 3,
          label: 'Closes deals',
          description: 'Negotiates standard terms alone.',
          indicators: ['Prepares a walk-away point', 'Trades concessions'],
        },
        { level: 5, label: '', description: 'Leads complex negotiations.', indicators: [] },
      ],
    });
    organisation();
    const res = await get('/skills/name%3Anegotiation', as());
    expect(res.body.levels[2]).toEqual({
      level: 3,
      label: 'Closes deals',
      description: 'Negotiates standard terms alone.',
      indicators: [
        { id: 'name:negotiation#L3.1', text: 'Prepares a walk-away point' },
        { id: 'name:negotiation#L3.2', text: 'Trades concessions' },
      ],
    });
    // Wording but no label or indicators: the framework's label, one indicator from the wording.
    expect(res.body.levels[4]).toMatchObject({
      description: 'Leads complex negotiations.',
      indicators: [{ id: 'name:negotiation#L5', text: 'Negotiation: Leads complex negotiations.' }],
    });
    expect(res.body.levels[4].label).not.toBe('');
    // Levels it does not describe keep the framework's wording.
    expect(res.body.levels[0].indicators).toHaveLength(1);
    expect(res.body.levels[0].indicators[0].id).toBe('name:negotiation#L1');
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

  it('lists a resource linked to an AI coaching scenario as kind ai_coaching, with its scenario (BE-082)', async () => {
    prisma.learningResource.findMany.mockResolvedValue([resource({ scenarioId: 'scn-negotiation-01' })]);
    const res = await get('/learning/catalogue', withLibrary());
    expect(res.body.items[0]).toMatchObject({ kind: 'ai_coaching', scenario_id: 'scn-negotiation-01' });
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

describe('GET /framework/levels (BE-020)', () => {
  it("gives the organisation's seven levels, its own wording first", async () => {
    prisma.organisation.findUnique.mockResolvedValue({
      levelFramework: [{ level: 2, label: 'Helps', description: '' }],
      updatedAt: WHEN,
    });
    const res = await get('/framework/levels', as());
    expect(res.status).toBe(200);
    expect(res.body.next_cursor).toBeNull();
    expect(res.body.items).toHaveLength(7);
    expect(res.body.items[0]).toEqual({
      level: 1,
      label: 'Follow',
      description: 'Works under close direction on routine tasks',
    });
    expect(res.body.items[1]).toEqual({ level: 2, label: 'Helps', description: null });
  });
});

describe('GET /skills (BE-021, BE-026)', () => {
  const SKILL = 'a0000000-0000-4000-8000-000000000001';
  const OLD = new Date('2026-11-01T00:00:00Z');
  const librarySkill = (overrides = {}) => ({
    id: SKILL,
    name: 'Customer  Focus',
    ref: null,
    category: 'Behavioural',
    description: 'Puts customers first',
    isActive: true,
    updatedAt: WHEN,
    ...overrides,
  });

  it('searches the library and gives each skill as BE-022 does', async () => {
    prisma.organisation.findUnique.mockResolvedValue({ levelFramework: null, updatedAt: OLD });
    prisma.skill.findMany.mockResolvedValue([librarySkill(), librarySkill({ id: 'x', ref: 'SCTY' })]);
    const res = await get('/skills?status=published&q=customer&category=behavioural&limit=1', as());

    expect(res.status).toBe(200);
    const query = prisma.skill.findMany.mock.calls[0][0];
    expect(query.where).toEqual({
      organisationId: ORG,
      status: 'published',
      category: { equals: 'behavioural', mode: 'insensitive' },
      OR: [
        { name: { contains: 'customer', mode: 'insensitive' } },
        { description: { contains: 'customer', mode: 'insensitive' } },
      ],
    });
    expect(query.take).toBe(2);
    expect(res.body.next_cursor).toBe(SKILL);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0]).toMatchObject({
      id: 'name:customer focus',
      name: 'Customer  Focus',
      category: 'behavioural',
      status: 'published',
      version: WHEN.toISOString(),
    });
    expect(res.body.items[0].levels).toHaveLength(7);
  });

  it('filters by date only when the level framework has not changed since', async () => {
    prisma.organisation.findUnique.mockResolvedValue({ levelFramework: null, updatedAt: OLD });
    prisma.skill.findMany.mockResolvedValue([]);
    await get(`/skills?updated_since=${encodeURIComponent('2026-11-15T00:00:00Z')}&cursor=${SKILL}`, as());
    expect(prisma.skill.findMany.mock.calls[0][0].where).toEqual({
      organisationId: ORG,
      updatedAt: { gte: new Date('2026-11-15T00:00:00Z') },
      id: { gt: SKILL },
    });

    prisma.skill.findMany.mockClear();
    await get(`/skills?updated_since=${encodeURIComponent('2026-10-15T00:00:00Z')}`, as());
    expect(prisma.skill.findMany.mock.calls[0][0].where).toEqual({ organisationId: ORG });
  });

  it('lists drafts and retired (archived) skills by status, and none awaiting review', async () => {
    expect((await get('/skills?status=awaiting_review', as())).body).toEqual({
      items: [],
      next_cursor: null,
    });
    expect(prisma.skill.findMany).not.toHaveBeenCalled();

    prisma.organisation.findUnique.mockResolvedValue({ levelFramework: null, updatedAt: OLD });
    prisma.skill.findMany.mockResolvedValue([librarySkill({ status: 'draft', isActive: false })]);
    let res = await get('/skills?status=draft', as());
    expect(prisma.skill.findMany.mock.calls[0][0].where.status).toBe('draft');
    expect(res.body.items[0].status).toBe('draft');

    prisma.skill.findMany.mockResolvedValue([librarySkill({ status: 'retired', isActive: false })]);
    res = await get('/skills?status=archived', as());
    expect(prisma.skill.findMany.mock.calls[1][0].where.status).toBe('retired');
    expect(res.body.items[0].status).toBe('archived');
  });

  it('rejects an unknown status', async () => {
    expect((await get('/skills?status=retired', as())).status).toBe(400);
  });
});

describe('GET /roles (BE-025)', () => {
  const jobRole = {
    id: ROLE,
    title: 'Analyst',
    overview: 'Looks at numbers',
    status: 'PUBLISHED',
    jobDescription: 'Analyses data',
    profileGeneratedAt: WHEN,
    updatedAt: WHEN,
    department: { id: DEPT, name: 'Finance' },
    _count: { employees: 3 },
  };

  it('lists every job role with structure.view', async () => {
    prisma.jobRole.findMany.mockResolvedValue([jobRole]);
    const res = await get('/roles?status=draft', as({ permissions: ['structure.view'] }));
    expect(res.status).toBe(200);
    expect(prisma.jobRole.findMany.mock.calls[0][0].where).toEqual({
      organisationId: ORG,
      status: { in: ['NOT_PROFILED', 'DRAFT'] },
    });
    expect(res.body).toEqual({
      items: [
        {
          id: ROLE,
          title: 'Analyst',
          department: { id: DEPT, name: 'Finance' },
          status: 'published',
          current_profile_version: WHEN.toISOString(),
          overview: 'Looks at numbers',
          job_description: {
            text: 'Analyses data',
            source: 'pasted',
            file_id: null,
            updated_at: WHEN.toISOString(),
          },
          employee_count: 3,
          updated_at: WHEN.toISOString(),
        },
      ],
      next_cursor: null,
    });
  });

  it("otherwise lists only your own job role and your reports'", async () => {
    const REPORT_ROLE = 'e0000000-0000-4000-8000-000000000002';
    employees({ caller: { id: ME, jobRoleId: ROLE } });
    prisma.employee.findMany.mockResolvedValue([{ jobRoleId: REPORT_ROLE }, { jobRoleId: null }]);
    prisma.jobRole.findMany.mockResolvedValue([]);
    await get(`/roles?cursor=${ROLE}`, as());
    expect(prisma.jobRole.findMany.mock.calls[0][0].where).toEqual({
      organisationId: ORG,
      id: { in: [ROLE, REPORT_ROLE], gt: ROLE },
    });
  });

  it('is empty when your account has no employee record', async () => {
    employees({});
    expect((await get('/roles', as())).body).toEqual({ items: [], next_cursor: null });
    expect(prisma.jobRole.findMany).not.toHaveBeenCalled();
  });
});

describe('capability assessment history and evidence (BE-031, BE-070, BE-071)', () => {
  const CYCLE = 'f0000000-0000-4000-8000-000000000001';
  const EVIDENCE = 'f0000000-0000-4000-8000-000000000002';
  const FILE = 'f0000000-0000-4000-8000-000000000003';
  const REVIEWER = 'b0000000-0000-4000-8000-000000000009';
  const withAssessments = (options = {}) => as({ ...options, features: ['assessments'] });
  const assessment = (overrides = {}) => ({
    cycleId: CYCLE,
    employeeId: OTHER,
    reviewerUserId: REVIEWER,
    releasedAt: null,
    employee: { userId: USER },
    items: [
      {
        skillKey: 'name:incident response',
        name: 'Incident Response',
        selfLevel: 4,
        disagreementReviewerId: null,
        current: { level: 3 },
      },
      { skillKey: 'ref:scty', name: 'Security', selfLevel: 0, disagreementReviewerId: null, current: null },
    ],
    ...overrides,
  });

  it("gives the reviewer every skill's ratings, newest cycle first", async () => {
    prisma.assessment.findMany.mockResolvedValue([
      assessment({ employee: { userId: null }, reviewerUserId: USER }),
    ]);
    const res = await get(`/employees/${OTHER}/assessment-history`, withAssessments());
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      items: [
        {
          cycle_id: CYCLE,
          skill_id: 'name:incident response',
          skill_name: 'Incident Response',
          self_rating: 4,
          manager_rating: 3,
          final_level: null, // not released yet
          completed_at: null,
        },
        {
          cycle_id: CYCLE,
          skill_id: 'ref:scty',
          skill_name: 'Security',
          self_rating: null, // 0 is "no capability yet"
          manager_rating: null,
          final_level: null,
          completed_at: null,
        },
      ],
      next_cursor: null,
    });
    const query = prisma.assessment.findMany.mock.calls[0][0];
    expect(query.where).toEqual({ employeeId: OTHER, organisationId: ORG });
    expect(query.orderBy[0]).toEqual({ cycle: { year: 'desc' } });
  });

  it("hides the reviewer's level from the employee until results are released", async () => {
    prisma.assessment.findMany.mockResolvedValue([assessment()]);
    let res = await get(`/employees/${OTHER}/assessment-history`, withAssessments());
    expect(res.body.items[0]).toMatchObject({ self_rating: 4, manager_rating: null, final_level: null });

    prisma.assessment.findMany.mockResolvedValue([assessment({ releasedAt: WHEN })]);
    res = await get(`/employees/${OTHER}/assessment-history`, withAssessments());
    expect(res.body.items[0]).toMatchObject({
      manager_rating: 3,
      final_level: 3,
      completed_at: WHEN.toISOString(),
    });
  });

  it("leaves out assessments you may not see, and hides strangers' history", async () => {
    prisma.assessment.findMany.mockResolvedValue([assessment({ employee: { userId: null } })]);
    employees({ caller: { id: ME }, found: dbEmployee({ managerId: OTHER }) });
    expect((await get(`/employees/${OTHER}/assessment-history`, withAssessments())).status).toBe(404);

    employees({ caller: { id: ME }, found: dbEmployee({ managerId: ME }) });
    const res = await get(`/employees/${OTHER}/assessment-history`, withAssessments());
    expect(res.body).toEqual({ items: [], next_cursor: null });
  });

  it('needs the assessments feature', async () => {
    const res = await get(
      `/employees/${OTHER}/assessment-history`,
      as({ permissions: ['assessments.view'] }),
    );
    expect(res.status).toBe(403);
  });

  const evidence = (overrides = {}) => ({
    id: EVIDENCE,
    assessmentId: 'f0000000-0000-4000-8000-000000000004',
    title: 'Post-incident review',
    kind: 'WORK',
    notes: 'Led the review',
    createdAt: WHEN,
    assessment: assessment({ employee: { userId: null } }),
    skills: [
      { item: { skillKey: 'name:incident response', current: { decision: 'VERIFIED' } } },
      { item: { skillKey: 'ref:scty', current: null } },
    ],
    files: [{ id: FILE, fileName: 'review.pdf', mimeType: 'application/pdf', sizeBytes: 2048 }],
    ...overrides,
  });

  it('gives a piece of evidence with its skills, files and decision', async () => {
    prisma.evidence.findFirst.mockResolvedValue(evidence());
    const res = await get(`/evidence/${EVIDENCE}`, withAssessments({ permissions: ['assessments.view'] }));
    expect(res.status).toBe(200);
    const file = { id: FILE, name: 'review.pdf', mime: 'application/pdf', size: 2048 };
    expect(res.body).toEqual({
      id: EVIDENCE,
      employee_id: OTHER,
      assessment_id: 'f0000000-0000-4000-8000-000000000004',
      skill_id: 'name:incident response',
      skill_ids: ['name:incident response', 'ref:scty'],
      title: 'Post-incident review',
      kind: 'work',
      note: 'Led the review',
      file,
      files: [file],
      status: 'verified',
      submitted_at: WHEN.toISOString(),
    });
    expect(prisma.evidence.findFirst.mock.calls[0][0].where).toEqual({
      id: EVIDENCE,
      assessment: { organisationId: ORG },
    });
  });

  it('shows the employee only "more evidence" before release, and hides it from others', async () => {
    prisma.evidence.findFirst.mockResolvedValue(evidence({ assessment: assessment() }));
    expect((await get(`/evidence/${EVIDENCE}`, withAssessments())).body.status).toBe('awaiting_review');

    prisma.evidence.findFirst.mockResolvedValue(
      evidence({
        assessment: assessment(),
        skills: [{ item: { skillKey: 'ref:scty', current: { decision: 'MORE_EVIDENCE' } } }],
      }),
    );
    expect((await get(`/evidence/${EVIDENCE}`, withAssessments())).body.status).toBe('more_evidence');

    prisma.evidence.findFirst.mockResolvedValue(evidence());
    expect((await get(`/evidence/${EVIDENCE}`, withAssessments())).status).toBe(404);
  });

  it('streams an evidence file to someone who may see it', async () => {
    prisma.evidenceFile.findFirst.mockResolvedValue({
      fileName: 'review.pdf',
      mimeType: 'application/pdf',
      data: Buffer.from('%PDF-1.7'),
      evidence: { assessment: assessment() },
    });
    const res = await get(`/files/${FILE}/content`, withAssessments());
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toContain('review.pdf');
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(Buffer.from(res.body).toString()).toBe('%PDF-1.7');
    expect(prisma.evidenceFile.findFirst.mock.calls[0][0].where).toEqual({
      id: FILE,
      evidence: { assessment: { organisationId: ORG } },
    });

    prisma.evidenceFile.findFirst.mockResolvedValue({
      fileName: 'review.pdf',
      mimeType: 'application/pdf',
      data: Buffer.from('%PDF-1.7'),
      evidence: { assessment: assessment({ employee: { userId: null } }) },
    });
    expect((await get(`/files/${FILE}/content`, withAssessments())).status).toBe(404);
  });
});

describe('GET /employees/:id/performance-summary (BE-032)', () => {
  it("summarises the employee's goals, without ratings or free text", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-20T09:00:00Z'));
    try {
      employees({ caller: { id: ME }, found: dbEmployee({ managerId: ME }) });
      prisma.goal.findMany.mockResolvedValue([
        { title: 'Lead an incident review', status: 'active', progress: 40, dueDate: new Date('2026-12-01') },
        { title: 'Pass the audit', status: 'active', progress: 10, dueDate: new Date('2027-01-31') },
        { title: 'Read the policy', status: 'active', progress: 0, dueDate: null },
        { title: 'Shadow a lead', status: 'completed', progress: 100, dueDate: new Date('2026-11-01') },
      ]);
      const res = await get(`/employees/${OTHER}/performance-summary`, as());
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        employee_id: OTHER,
        period: 'current',
        visibility: 'summary',
        goals: [
          { title: 'Lead an incident review', status: 'at_risk', rating: null },
          { title: 'Pass the audit', status: 'on_track', rating: null },
          { title: 'Read the policy', status: 'not_started', rating: null },
          { title: 'Shadow a lead', status: 'achieved', rating: null },
        ],
        overall_rating: null,
        withheld_fields: [],
        as_of: '2026-12-20T09:00:00.000Z',
      });
      expect(prisma.goal.findMany.mock.calls[0][0].where).toEqual({
        employeeId: OTHER,
        organisationId: ORG,
        status: { in: ['active', 'completed'] },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("hides colleagues' goals", async () => {
    employees({ caller: { id: ME }, found: dbEmployee({ managerId: OTHER }) });
    expect((await get(`/employees/${OTHER}/performance-summary`, as())).status).toBe(404);
    expect(prisma.goal.findMany).not.toHaveBeenCalled();
  });
});

describe('GET /talent/library (BE-064)', () => {
  const ASSESSMENT = 'a1000000-0000-4000-8000-000000000001';
  const Q1 = 'a2000000-0000-4000-8000-000000000001';
  const Q2 = 'a2000000-0000-4000-8000-000000000002';
  const LATER = new Date('2026-12-05T00:00:00Z');
  const recruiter = (permissions = ['recruitment.view']) =>
    as({ permissions, features: ['talent_assessment'] });
  const question = (overrides = {}) => ({
    id: Q1,
    title: 'Prioritising calls',
    text: 'Three customers call at once. Who do you help first?',
    responseType: 'SITUATIONAL_JUDGEMENT',
    competency: 'Customer  Focus',
    rubric: '',
    updatedAt: WHEN,
    options: [
      { id: 'o1', text: 'The angriest' },
      { id: 'o2', text: 'The most urgent' },
    ],
    assessment: { id: ASSESSMENT, status: 'approved', updatedAt: LATER, roles: [{ jobRoleId: ROLE }] },
    ...overrides,
  });

  it('lists the library one question at a time, without answer keys, in pages', async () => {
    prisma.orgAssessmentQuestion.findMany.mockResolvedValue([
      question(),
      question({ id: Q2, responseType: 'WRITTEN', options: [], rubric: '3: Clear plan' }),
    ]);
    const res = await get('/talent/library?limit=1&updated_since=2026-12-02T00:00:00Z', recruiter());
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      items: [
        {
          id: Q1,
          title: 'Prioritising calls',
          type: 'situational_judgement',
          skill_id: 'name:customer focus',
          skill_name: 'Customer  Focus',
          target_level: null,
          content: {
            stem: 'Three customers call at once. Who do you help first?',
            options: [
              { option_key: 'o1', text: 'The angriest' },
              { option_key: 'o2', text: 'The most urgent' },
            ],
          },
          reusable_role_ids: [ROLE],
          scenario_id: null,
          assessment_id: ASSESSMENT,
          assessment_status: 'approved',
          // The assessment changed after the question (its linked roles may have).
          updated_at: LATER.toISOString(),
        },
      ],
      next_cursor: Q1,
    });
    const query = prisma.orgAssessmentQuestion.findMany.mock.calls[0][0];
    expect(query.where).toEqual({
      assessment: { organisationId: ORG, status: { not: 'retired' } },
      OR: [
        { updatedAt: { gte: new Date('2026-12-02T00:00:00Z') } },
        { assessment: { updatedAt: { gte: new Date('2026-12-02T00:00:00Z') } } },
      ],
    });
    expect(query).toMatchObject({ orderBy: { id: 'asc' }, take: 2 });
    expect(JSON.stringify(query.select)).not.toMatch(/isCorrect/);
  });

  it('gives a written question its marking guide instead of options', async () => {
    prisma.orgAssessmentQuestion.findMany.mockResolvedValue([
      question({ responseType: 'WRITTEN', options: [], rubric: '3: Clear plan' }),
    ]);
    const res = await get('/talent/library', recruiter(['recruitment.manage']));
    expect(res.body.items[0]).toMatchObject({
      type: 'scenario',
      content: { stem: expect.any(String), rubric: '3: Clear plan' },
    });
  });

  it('lists an AI role-play with its scenario (BE-082)', async () => {
    prisma.orgAssessmentQuestion.findMany.mockResolvedValue([
      question({
        responseType: 'AI_ROLEPLAY',
        options: [],
        rubric: 'Calms the customer',
        scenarioId: 'scn-1',
      }),
    ]);
    const res = await get('/talent/library', recruiter());
    expect(res.body.items[0]).toMatchObject({
      type: 'ai_roleplay',
      scenario_id: 'scn-1',
      content: { stem: expect.any(String), rubric: 'Calms the customer' },
    });
  });

  it('needs the Talent Assessment feature and permission to see the library', async () => {
    expect((await get('/talent/library', as({ permissions: ['recruitment.view'] }))).status).toBe(403);
    expect((await get('/talent/library', recruiter([]))).status).toBe(403);
  });
});
