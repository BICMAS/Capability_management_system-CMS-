import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

vi.mock('../src/lib/prisma.js', () => {
  const model = () => ({
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    count: vi.fn(),
    create: vi.fn(),
    createMany: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    deleteMany: vi.fn(),
    groupBy: vi.fn(),
  });
  return {
    prisma: {
      user: model(),
      organisation: model(),
      employee: model(),
      employeeCapability: model(),
      jobRoleSkill: model(),
      skill: model(),
      goal: model(),
      personalEvidence: model(),
      notification: model(),
      department: model(),
      jobRole: model(),
      $transaction: vi.fn(),
      $disconnect: vi.fn(),
    },
  };
});

const { prisma } = await import('../src/lib/prisma.js');
const { createApp } = await import('../src/app.js');
const { signAccessToken } = await import('../src/lib/jwt.js');
const { frameworkOf } = await import('../src/lib/levels.js');
const app = createApp();

const ORG = '22222222-2222-4222-8222-222222222222';
const USER = '11111111-1111-4111-8111-111111111111';
const as = (o = {}) => {
  const user = {
    id: USER,
    organisationId: ORG,
    isSuperAdmin: false,
    isActive: true,
    organisation: { isActive: true, features: ['assessments'] },
    role: { isSystem: false, permissions: [] },
    ...o,
  };
  prisma.user.findUnique.mockResolvedValue(user);
  return { Authorization: `Bearer ${signAccessToken(user)}` };
};

beforeEach(() => vi.resetAllMocks());

describe('level framework', () => {
  it('keeps SFIA defaults for levels the organisation has not renamed', () => {
    const levels = frameworkOf([{ level: 2, label: 'Practitioner', description: 'Does it' }]);
    expect(levels).toHaveLength(7);
    expect(levels[1]).toMatchObject({ level: 2, label: 'Practitioner', isDefault: false });
    expect(levels[0]).toMatchObject({ level: 1, label: 'Follow', isDefault: true });
  });
});

describe('skills library', () => {
  it('needs structure.manage to add a skill', async () => {
    const res = await request(app)
      .post('/api/v1/skills')
      .set(as())
      .send({ name: 'Go', category: 'technical' });
    expect(res.status).toBe(403);
  });

  it('collapses spaces in names and reports duplicates', async () => {
    const headers = as({ role: { isSystem: false, permissions: ['structure.manage'] } });
    prisma.skill.create.mockRejectedValue(Object.assign(new Error('dup'), { code: 'P2002' }));
    const res = await request(app)
      .post('/api/v1/skills')
      .set(headers)
      .send({ name: ' Data   Modelling ', category: 'technical' });
    expect(res.status).toBe(409);
    expect(prisma.skill.create.mock.calls[0][0].data).toMatchObject({
      name: 'Data Modelling',
      nameKey: 'data modelling',
    });
  });
});

describe('skills library usage', () => {
  const R1 = 'r1';
  const R2 = 'r2';
  const skill = (o) => ({
    id: o.id,
    name: o.name,
    category: 'technical',
    description: '',
    ref: o.ref ?? null,
    isActive: true,
  });

  it('counts the employees in the roles that use each skill, and the levels they require', async () => {
    const headers = as();
    prisma.skill.findMany.mockResolvedValue([
      skill({ id: 's1', name: 'Negotiation' }),
      skill({ id: 's2', name: 'Forecasting', ref: 'FCST' }),
      skill({ id: 's3', name: 'Welding' }),
    ]);
    prisma.jobRoleSkill.findMany.mockResolvedValue([
      { name: 'Negotiation', skillRef: null, jobRoleId: R1, requiredLevel: 3 },
      { name: 'negotiation', skillRef: null, jobRoleId: R2, requiredLevel: 5 },
      // the same role listing it twice counts its employees once
      { name: 'Negotiation', skillRef: null, jobRoleId: R2, requiredLevel: null },
      { name: 'Demand forecasting', skillRef: 'FCST', jobRoleId: R1, requiredLevel: null },
    ]);
    prisma.employee.groupBy.mockResolvedValue([
      { jobRoleId: R1, _count: { _all: 4 } },
      { jobRoleId: R2, _count: { _all: 2 } },
    ]);
    const res = await request(app).get('/api/v1/skills').set(headers);
    expect(res.status).toBe(200);
    const by = Object.fromEntries(res.body.skills.map((s) => [s.name, s]));
    expect(by.Negotiation).toMatchObject({
      jobRoleCount: 2,
      employeeCount: 6,
      requiredLevels: { min: 3, max: 5 },
    });
    expect(by.Forecasting).toMatchObject({ jobRoleCount: 1, employeeCount: 4, requiredLevels: null });
    expect(by.Welding).toMatchObject({ jobRoleCount: 0, employeeCount: 0, requiredLevels: null });
    expect(prisma.employee.groupBy.mock.calls[0][0].where).toEqual({
      organisationId: ORG,
      removedAt: null,
      jobRoleId: { not: null },
    });
  });
});

describe('goals', () => {
  it('needs an employee record', async () => {
    const headers = as();
    prisma.employee.findFirst.mockResolvedValue(null);
    const res = await request(app).get('/api/v1/me/goals').set(headers);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('NO_EMPLOYEE_RECORD');
  });

  it('completing a goal sets progress to 100', async () => {
    const headers = as();
    const goal = {
      id: 'g1',
      title: 'Goal',
      description: '',
      status: 'active',
      progress: 30,
      skillKey: null,
      _count: { evidence: 0 },
    };
    prisma.employee.findFirst.mockResolvedValue({ id: 'e1', organisationId: ORG, jobRoleId: null });
    prisma.goal.findFirst.mockResolvedValue(goal);
    prisma.personalEvidence.findMany.mockResolvedValue([]);
    await request(app)
      .patch('/api/v1/me/goals/a0000000-0000-4000-8000-000000000001')
      .set(headers)
      .send({ status: 'completed' });
    expect(prisma.goal.update.mock.calls[0][0].data).toMatchObject({ status: 'completed', progress: 100 });
  });
});

describe('notifications', () => {
  it("lists only the caller's, with the unread count", async () => {
    const headers = as();
    prisma.notification.findMany.mockResolvedValue([]);
    prisma.notification.count.mockResolvedValue(3);
    const res = await request(app).get('/api/v1/notifications?unread=true').set(headers);
    expect(res.body).toEqual({ notifications: [], unreadCount: 3, nextBefore: null });
    expect(prisma.notification.findMany.mock.calls[0][0].where).toEqual({ userId: USER, readAt: null });
  });

  it('dismisses one of your own', async () => {
    const headers = as();
    const id = '99999999-9999-4999-8999-999999999999';
    prisma.notification.deleteMany.mockResolvedValue({ count: 1 });
    const res = await request(app).delete(`/api/v1/notifications/${id}`).set(headers);
    expect(res.status).toBe(204);
    expect(prisma.notification.deleteMany.mock.calls[0][0].where).toEqual({ id, userId: USER });
  });

  it("says not found for someone else's or a missing one", async () => {
    const headers = as();
    prisma.notification.deleteMany.mockResolvedValue({ count: 0 });
    const res = await request(app)
      .delete('/api/v1/notifications/99999999-9999-4999-8999-999999999999')
      .set(headers);
    expect(res.status).toBe(404);
    const bad = await request(app).delete('/api/v1/notifications/not-an-id').set(headers);
    expect(bad.status).toBe(400);
  });
});

describe('org import', () => {
  it('reports rows naming a department that does not exist', async () => {
    const headers = as({ role: { isSystem: false, permissions: ['structure.manage'] } });
    prisma.department.findMany.mockResolvedValue([]);
    prisma.jobRole.findMany.mockResolvedValue([]);
    const res = await request(app)
      .post('/api/v1/org/import')
      .set(headers)
      .send({ dryRun: true, jobRoles: [{ title: 'Analyst', department: 'Finance' }] });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      valid: false,
      errors: [{ sheet: 'jobRoles', row: 1, field: 'department' }],
    });
  });
});
