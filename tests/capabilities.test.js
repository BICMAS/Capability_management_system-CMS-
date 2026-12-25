import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

vi.mock('../src/lib/prisma.js', () => {
  const model = () => ({
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    upsert: vi.fn(),
  });
  return {
    prisma: {
      user: model(),
      employee: model(),
      jobRoleSkill: model(),
      employeeCapability: model(),
      assessment: model(),
      developmentPlan: model(),
      trainingItem: model(),
      $transaction: vi.fn(),
      $executeRaw: vi.fn(),
      $disconnect: vi.fn(),
    },
  };
});
vi.mock('../src/lib/mailer.js', () => ({ sendMail: vi.fn() }));

const { prisma } = await import('../src/lib/prisma.js');
const { createApp } = await import('../src/app.js');
const { signAccessToken } = await import('../src/lib/jwt.js');
const { skillKeyOf } = await import('../src/lib/skillKey.js');
const { gapPriority } = await import('../src/modules/capabilities/capabilities.service.js');

const app = createApp();
const ORG = '11111111-1111-4111-8111-111111111111';
const USER = 'b0000000-0000-4000-8000-000000000009';
const MANAGER = 'f0000000-0000-4000-8000-000000000001';
const MARCUS = 'f0000000-0000-4000-8000-000000000002';
const ELENA = 'f0000000-0000-4000-8000-000000000003';
const PRIYA = 'f0000000-0000-4000-8000-000000000004';
const ROLE = 'e0000000-0000-4000-8000-000000000001';

function as({ isSuperAdmin = false, features = ['assessments'] } = {}) {
  const user = {
    id: USER,
    organisationId: isSuperAdmin ? null : ORG,
    isSuperAdmin,
    isActive: true,
    organisation: isSuperAdmin ? null : { isActive: true, features },
    role: isSuperAdmin ? null : { isSystem: false, permissions: [] },
  };
  prisma.user.findUnique.mockImplementation(async ({ where }) => (where.id === user.id ? user : null));
  return { Authorization: `Bearer ${signAccessToken(user)}` };
}

const lastWeek = new Date('2026-12-01T00:00:00Z');
const yesterday = new Date('2026-12-10T00:00:00Z');
const member = (id, fullName) => ({
  id,
  employeeCode: `E-${fullName[0]}`,
  fullName,
  email: `${fullName.split(' ')[0].toLowerCase()}@x.test`,
  jobRoleId: ROLE,
  mappingStatus: 'ALIGNED',
  jobRole: { id: ROLE, title: 'Platform Engineer' },
  department: { id: 'd1', name: 'IT Infrastructure' },
});
const roleSkill = (name, requiredLevel, skillRef = null) => ({
  jobRoleId: ROLE,
  skillRef,
  name,
  category: null,
  requiredLevel,
});
const capability = (employeeId, name, fields) => ({
  employeeId,
  skillKey: skillKeyOf({ name }),
  skillName: name,
  selfAssessedLevel: null,
  selfAssessedAt: null,
  verifiedLevel: null,
  verifiedAt: null,
  ...fields,
});
const verified = (employeeId, name, level) =>
  capability(employeeId, name, {
    selfAssessedLevel: level,
    selfAssessedAt: lastWeek,
    verifiedLevel: level,
    verifiedAt: yesterday,
  });

function mockTeam() {
  prisma.employee.findFirst.mockResolvedValue({
    id: MANAGER,
    fullName: 'Dana Admin',
    department: { id: 'd1', name: 'IT Infrastructure' },
  });
  prisma.employee.findMany.mockResolvedValue([
    member(ELENA, 'Elena Rodriguez'),
    member(MARCUS, 'Marcus Chen'),
    member(PRIYA, 'Priya Natarajan'),
  ]);
  prisma.jobRoleSkill.findMany.mockResolvedValue([
    roleSkill('Microservices Design', 5),
    roleSkill('Cloud Infrastructure Design', 4),
    roleSkill('Incident Response', 2),
  ]);
  prisma.employeeCapability.findMany.mockResolvedValue([
    verified(MARCUS, 'Microservices Design', 3), // gap 2
    verified(MARCUS, 'Cloud Infrastructure Design', 3), // gap 1
    verified(MARCUS, 'Incident Response', 4), // exceeds: capped at 100%
    capability(ELENA, 'Microservices Design', { selfAssessedLevel: 4, selfAssessedAt: yesterday }),
    // Re-submitted after an earlier verification: pending again.
    capability(ELENA, 'Incident Response', {
      selfAssessedLevel: 3,
      selfAssessedAt: yesterday,
      verifiedLevel: 2,
      verifiedAt: lastWeek,
    }),
  ]);
}

beforeEach(() => {
  vi.resetAllMocks();
  prisma.$executeRaw.mockResolvedValue(1);
  prisma.$transaction.mockResolvedValue([]);
  prisma.assessment.findMany.mockResolvedValue([]);
  prisma.developmentPlan.findMany.mockResolvedValue([]);
  prisma.trainingItem.findMany.mockResolvedValue([]);
});

describe('skill keys and gap priority', () => {
  it('prefers the AI skill id, else the normalised name', () => {
    expect(skillKeyOf({ skillRef: ' SCTY ', name: 'Security' })).toBe('ref:scty');
    expect(skillKeyOf({ skillRef: null, name: '  Incident   Response ' })).toBe('name:incident response');
  });

  it('labels 2+ levels critical, 1+ moderate', () => {
    expect([gapPriority(2), gapPriority(1.5), gapPriority(1), gapPriority(0.5)]).toEqual([
      'critical',
      'moderate',
      'moderate',
      'minor',
    ]);
  });
});

describe('GET /api/v1/manager/team/overview', () => {
  it('returns the cards, action centre, skill gaps and verification queue', async () => {
    mockTeam();
    const res = await request(app).get('/api/v1/manager/team/overview').set(as());
    expect(res.status).toBe(200);
    const body = res.body;

    expect(body.team).toMatchObject({ managerEmployeeId: MANAGER, name: 'IT Infrastructure' });
    // Marcus: (3/5 + 3/4 + min(4/2, 1)) / 3 = 78%. Elena: Incident Response was verified at 2 of 2
    // before she re-submitted, so 100%. Team: (78 + 100) / 2 = 89%.
    expect(body.cards).toEqual({
      teamSize: 3,
      averageCapabilityScore: { percent: 89, employeesWithResults: 2 },
      pendingVerification: 1,
      // Nobody has two released assessments to compare.
      skillsImproved: { value: null, employeesCompared: 0, items: [], available: true },
    });
    expect(body.actions.map((a) => [a.key, a.pending, a.available])).toEqual(
      [
        ['complete_assessments', 2], // Elena (Cloud Infrastructure) and Priya have unassessed skills
        ['verify_capabilities', 1],
        ['review_development_plans', null], // no ld_library feature
        ['follow_up_learning', null],
      ].map(([key, pending]) => [key, pending, pending !== null]),
    );
    expect(body.skillGaps).toEqual({
      total: 2,
      items: [
        expect.objectContaining({
          name: 'Microservices Design',
          averageGap: 2,
          employeesAffected: 1,
          employeesAssessed: 1,
          priority: 'critical',
        }),
        expect.objectContaining({ name: 'Cloud Infrastructure Design', averageGap: 1, priority: 'moderate' }),
      ],
    });
    expect(body.pendingVerification).toEqual({
      count: 1,
      employees: [
        {
          employeeId: ELENA,
          fullName: 'Elena Rodriguez',
          jobRole: { id: ROLE, title: 'Platform Engineer' },
          skillsToDecide: 2,
          submittedAt: yesterday.toISOString(),
        },
      ],
    });

    expect(prisma.employee.findFirst.mock.calls[0][0].where).toEqual({
      userId: USER,
      organisationId: ORG,
      removedAt: null,
    });
    expect(prisma.employee.findMany.mock.calls[0][0].where).toEqual({
      organisationId: ORG,
      managerId: MANAGER,
      removedAt: null,
    });
  });

  it("counts skills whose verified level rose since each report's previous released assessment", async () => {
    mockTeam();
    const item = (name, decision, level) => ({
      skillKey: skillKeyOf({ name }),
      name,
      current: decision ? { decision, level } : null,
    });
    prisma.assessment.findMany.mockResolvedValue([
      // newest first
      {
        employeeId: MARCUS,
        releasedAt: new Date('2026-12-01'),
        items: [
          item('Microservices Design', 'VERIFIED', 3), // 2 -> 3: improved
          item('Incident Response', 'VERIFIED', 4), // 4 -> 4
          item('Cloud Infrastructure Design', 'VERIFIED', 3), // new in this cycle
        ],
      },
      {
        employeeId: ELENA,
        releasedAt: new Date('2026-11-01'),
        items: [item('Incident Response', 'VERIFIED', 3)],
      },
      {
        employeeId: MARCUS,
        releasedAt: new Date('2026-06-01'),
        items: [item('Microservices Design', 'VERIFIED', 2), item('Incident Response', 'VERIFIED', 4)],
      },
      {
        employeeId: MARCUS,
        releasedAt: new Date('2026-01-01'),
        items: [item('Microservices Design', 'VERIFIED', 1)],
      },
    ]);
    const res = await request(app).get('/api/v1/manager/team/overview').set(as());
    expect(res.body.cards.skillsImproved).toEqual({
      value: 1,
      employeesCompared: 1, // Elena has only one released assessment
      items: [
        {
          employeeId: MARCUS,
          fullName: 'Marcus Chen',
          skillKey: 'name:microservices design',
          name: 'Microservices Design',
          from: 2,
          to: 3,
        },
      ],
      available: true,
    });
    expect(prisma.assessment.findMany.mock.calls[0][0].where).toEqual({
      organisationId: ORG,
      employeeId: { in: [ELENA, MARCUS, PRIYA] },
      releasedAt: { not: null },
    });
  });

  it('does not count a skill the reviewer did not verify', async () => {
    mockTeam();
    const item = (decision, level) => ({ skillKey: 'name:x', name: 'X', current: { decision, level } });
    prisma.assessment.findMany.mockResolvedValue([
      { employeeId: MARCUS, releasedAt: new Date('2026-12-01'), items: [item('NOT_VERIFIED', 5)] },
      { employeeId: MARCUS, releasedAt: new Date('2026-06-01'), items: [item('VERIFIED', 2)] },
    ]);
    const res = await request(app).get('/api/v1/manager/team/overview').set(as());
    expect(res.body.cards.skillsImproved).toMatchObject({ value: 0, employeesCompared: 1, items: [] });
  });

  it('counts development plans needing attention and overdue learning (L&D Library)', async () => {
    mockTeam();
    prisma.developmentPlan.findMany.mockResolvedValue([
      { employeeId: MARCUS, endDate: new Date('2099-01-01'), goals: [{ id: 'g1' }] }, // a goal overdue
      { employeeId: ELENA, endDate: new Date('2020-01-01'), goals: [] }, // past its end date
      { employeeId: PRIYA, endDate: null, goals: [] }, // on track
    ]);
    prisma.trainingItem.findMany.mockResolvedValue([{ employeeId: MARCUS }, { employeeId: MARCUS }]);
    const res = await request(app)
      .get('/api/v1/manager/team/overview')
      .set(as({ features: ['assessments', 'ld_library'] }));

    const actions = Object.fromEntries(res.body.actions.map((a) => [a.key, a]));
    expect(actions.review_development_plans).toEqual({
      key: 'review_development_plans',
      label: 'Review development plans',
      pending: 2,
      available: true,
      employeeIds: [MARCUS, ELENA],
    });
    expect(actions.follow_up_learning).toEqual({
      key: 'follow_up_learning',
      label: 'Follow up on learning',
      pending: 2,
      available: true,
      employeeIds: [MARCUS],
    });
    const team = { in: [ELENA, MARCUS, PRIYA] };
    expect(prisma.developmentPlan.findMany.mock.calls[0][0].where).toEqual({
      organisationId: ORG,
      employeeId: team,
      status: 'active',
    });
    expect(prisma.developmentPlan.findMany.mock.calls[0][0].select.goals.where).toEqual({
      status: 'active',
      dueDate: { lt: expect.any(Date) },
    });
    expect(prisma.trainingItem.findMany.mock.calls[0][0].where).toEqual({
      organisationId: ORG,
      employeeId: team,
      status: { in: ['assigned', 'in_progress'] },
      dueDate: { lt: expect.any(Date) },
    });
  });

  it('measures only approved skills of approved or published profiles', async () => {
    mockTeam();
    await request(app).get('/api/v1/manager/team/overview').set(as());
    expect(prisma.jobRoleSkill.findMany.mock.calls[0][0].where).toEqual({
      jobRoleId: { in: [ROLE] },
      isApproved: true,
      jobRole: { status: { in: ['APPROVED', 'PUBLISHED'] } },
    });
  });

  it('limits the gap list', async () => {
    mockTeam();
    const res = await request(app).get('/api/v1/manager/team/overview?gapLimit=1').set(as());
    expect(res.body.skillGaps.total).toBe(2);
    expect(res.body.skillGaps.items).toHaveLength(1);
  });

  it('works for a manager with no reports', async () => {
    prisma.employee.findFirst.mockResolvedValue({ id: MANAGER, fullName: 'Dana', department: null });
    prisma.employee.findMany.mockResolvedValue([]);
    const res = await request(app).get('/api/v1/manager/team/overview').set(as());
    expect(res.status).toBe(200);
    expect(res.body.cards.teamSize).toBe(0);
    expect(res.body.cards.averageCapabilityScore).toEqual({ percent: null, employeesWithResults: 0 });
    expect(res.body.skillGaps.items).toEqual([]);
    expect(res.body.cards.skillsImproved.value).toBeNull();
    expect(prisma.assessment.findMany).not.toHaveBeenCalled();
  });

  it('404s when the account has no employee record', async () => {
    prisma.employee.findFirst.mockResolvedValue(null);
    const res = await request(app).get('/api/v1/manager/team/overview').set(as());
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NO_EMPLOYEE_RECORD');
  });

  it('is not for super admins', async () => {
    const res = await request(app)
      .get('/api/v1/manager/team/overview')
      .set(as({ isSuperAdmin: true }));
    expect(res.status).toBe(403);
  });
});

describe('Manager team lists and export', () => {
  it('lists members with summaries', async () => {
    mockTeam();
    const res = await request(app).get('/api/v1/manager/team').set(as());
    expect(res.status).toBe(200);
    const marcus = res.body.members.find((m) => m.id === MARCUS);
    expect(marcus.summary).toMatchObject({ skillsRequired: 3, skillsVerified: 3, score: 78 });
    expect(marcus.skills).toBeUndefined();
  });

  it('exports CSV', async () => {
    mockTeam();
    const res = await request(app).get('/api/v1/manager/team/export').set(as());
    expect(res.status).toBe(200);
    const lines = res.text
      .replace(/^\uFEFF/, '')
      .trim()
      .split('\r\n');
    expect(lines[0]).toMatch(/^employee_code,name,email,job_role,capability_score_percent/);
    expect(lines).toHaveLength(4);
    expect(lines.find((l) => l.includes('Marcus'))).toContain(',78,3,3,0,0,2');
  });
});

describe('POST /api/v1/manager/team/members/:id/capabilities/verify', () => {
  it('only works for direct reports', async () => {
    prisma.employee.findFirst
      .mockResolvedValueOnce({ id: MANAGER, fullName: 'Dana', department: null })
      .mockResolvedValueOnce(null);
    const res = await request(app)
      .post(`/api/v1/manager/team/members/${ELENA}/capabilities/verify`)
      .set(as())
      .send({ decisions: [{ skillKey: 'name:incident response', verifiedLevel: 3 }] });
    expect(res.status).toBe(404);
    expect(prisma.employee.findFirst.mock.calls[1][0].where).toMatchObject({ id: ELENA, managerId: MANAGER });
  });

  it('refuses skills that are not in the role profile', async () => {
    mockTeam();
    prisma.employee.findFirst
      .mockResolvedValueOnce({ id: MANAGER, fullName: 'Dana', department: null })
      .mockResolvedValueOnce(member(ELENA, 'Elena Rodriguez'));
    const res = await request(app)
      .post(`/api/v1/manager/team/members/${ELENA}/capabilities/verify`)
      .set(as())
      .send({ decisions: [{ skillKey: 'name:juggling', verifiedLevel: 3 }] });
    expect(res.status).toBe(422);
    expect(res.body.error).toMatchObject({
      code: 'UNKNOWN_SKILL',
      details: { skillKeys: ['name:juggling'] },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('records verified levels by the signed-in manager', async () => {
    mockTeam();
    prisma.employee.findFirst.mockImplementation(async ({ where }) =>
      where.userId ? { id: MANAGER, fullName: 'Dana', department: null } : member(ELENA, 'Elena Rodriguez'),
    );
    const res = await request(app)
      .post(`/api/v1/manager/team/members/${ELENA}/capabilities/verify`)
      .set(as())
      .send({ decisions: [{ skillKey: 'name:incident response', verifiedLevel: 3 }] });
    expect(res.status).toBe(200);
    expect(res.body.member.id).toBe(ELENA);
    const upsert = prisma.employeeCapability.upsert.mock.calls[0][0];
    expect(upsert.where).toEqual({
      employeeId_skillKey: { employeeId: ELENA, skillKey: 'name:incident response' },
    });
    expect(upsert.update).toMatchObject({
      verifiedLevel: 3,
      verifiedById: USER,
      skillName: 'Incident Response',
    });
    expect(upsert.update.verifiedAt).toBeInstanceOf(Date);
  });

  it('validates levels', async () => {
    const res = await request(app)
      .post(`/api/v1/manager/team/members/${ELENA}/capabilities/verify`)
      .set(as())
      .send({ decisions: [{ skillKey: 'name:incident response', verifiedLevel: 8 }] });
    expect(res.status).toBe(400);
  });
});

describe('/api/v1/me/capabilities', () => {
  it('shows my role skills with my levels', async () => {
    mockTeam();
    prisma.employee.findFirst.mockResolvedValue({ ...member(ELENA, 'Elena Rodriguez'), manager: null });
    const res = await request(app).get('/api/v1/me/capabilities').set(as());
    expect(res.status).toBe(200);
    expect(res.body.employee.skills.map((s) => s.status)).toEqual([
      'pending_verification',
      'not_assessed',
      'pending_verification',
    ]);
    expect(res.body.employee.jobRoleId).toBeUndefined();
  });

  it('submits a self-assessment', async () => {
    mockTeam();
    prisma.employee.findFirst.mockResolvedValue({ ...member(ELENA, 'Elena Rodriguez'), manager: null });
    const res = await request(app)
      .put('/api/v1/me/capabilities')
      .set(as())
      .send({ skills: [{ skillKey: 'name:cloud infrastructure design', level: 4 }] });
    expect(res.status).toBe(200);
    const upsert = prisma.employeeCapability.upsert.mock.calls[0][0];
    expect(upsert.create).toMatchObject({
      organisationId: ORG,
      employeeId: ELENA,
      skillKey: 'name:cloud infrastructure design',
      skillName: 'Cloud Infrastructure Design',
      selfAssessedLevel: 4,
    });
    expect(upsert.update.verifiedLevel).toBeUndefined();
  });
});

describe('assessments feature', () => {
  const routes = [
    ['get', '/api/v1/manager/team/overview'],
    ['get', '/api/v1/manager/team'],
    ['get', '/api/v1/manager/team/skill-gaps'],
    ['get', '/api/v1/manager/team/export'],
    ['get', `/api/v1/manager/team/members/${ELENA}/capabilities`],
    ['post', `/api/v1/manager/team/members/${ELENA}/capabilities/verify`],
    ['get', '/api/v1/me/capabilities'],
    ['put', '/api/v1/me/capabilities'],
  ];

  it.each(routes)('%s %s is blocked when the plan has no assessments', async (method, path) => {
    const res = await request(app)
      [method](path)
      .set(as({ features: ['reports', 'ld_library'] }))
      .send({});
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FEATURE_NOT_ENABLED');
    expect(prisma.employee.findFirst).not.toHaveBeenCalled();
  });
});
