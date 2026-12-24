import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

vi.mock('../src/lib/prisma.js', () => {
  const model = () => ({ findUnique: vi.fn(), findMany: vi.fn() });
  return { prisma: { user: model(), department: model(), assessment: model(), $disconnect: vi.fn() } };
});

const { prisma } = await import('../src/lib/prisma.js');
const { createApp } = await import('../src/app.js');
const { signAccessToken } = await import('../src/lib/jwt.js');
const app = createApp();

const ORG = '22222222-2222-4222-8222-222222222222';
const USER = '11111111-1111-4111-8111-111111111111';
const ENG = '33333333-3333-4333-8333-333333333333';
const OPS = '44444444-4444-4444-8444-444444444444';
const signIn = (permissions = ['reports.view'], features = ['reports']) => {
  prisma.user.findUnique.mockResolvedValue({
    id: USER,
    organisationId: ORG,
    isSuperAdmin: false,
    isActive: true,
    organisation: { isActive: true, features },
    role: { isSystem: false, permissions },
  });
  return { Authorization: `Bearer ${signAccessToken({ id: USER, organisationId: ORG })}` };
};

const cycle = (n, endsOn, status = 'COMPLETED') => ({
  id: `c${n}`,
  name: `2026 Cycle ${n}`,
  status,
  endsOn: new Date(`${endsOn}T00:00:00Z`),
  closedAt: null,
});
const item = (skillKey, requiredLevel, level) => ({
  skillKey,
  name: skillKey.replace('name:', ''),
  requiredLevel,
  current: level === null ? null : { level },
});
const assessment = (employeeId, name, departmentId, c, items) => ({
  id: `${employeeId}-${c.id}`,
  employeeId,
  employeeName: name,
  releasedAt: new Date(c.endsOn.getTime() + 86400000),
  employee: { fullName: name, departmentId },
  cycle: c,
  items,
});

const c1 = cycle(1, '2026-03-28');
const c2 = cycle(2, '2026-06-28');
const c3 = cycle(3, '2026-09-28');
const c4 = cycle(4, '2026-12-20', 'ACTIVE');

beforeEach(() => {
  vi.resetAllMocks();
  prisma.department.findMany.mockResolvedValue([
    { id: ENG, name: 'Engineering', shortName: 'Eng', parentId: null },
    { id: OPS, name: 'Operations', shortName: null, parentId: null },
  ]);
  prisma.assessment.findMany.mockResolvedValue([
    // Ana (Engineering): cloud 2 -> 3 -> 4 (required 4), networking 3 -> 3.
    assessment('ana', 'Ana Diaz', ENG, c1, [item('name:cloud', 4, 2), item('name:net', 3, 3)]),
    assessment('ana', 'Ana Diaz', ENG, c2, [item('name:cloud', 4, 3), item('name:net', 3, 3)]),
    assessment('ana', 'Ana Diaz', ENG, c3, [item('name:cloud', 4, 4), item('name:net', 3, 3)]),
    // Ben (Operations): only in cycle 2 and the active cycle 4; required level changed 3 -> 4.
    assessment('ben', 'Ben Ode', OPS, c2, [item('name:ops', 3, 2)]),
    assessment('ben', 'Ben Ode', OPS, c4, [item('name:ops', 4, 3)]),
    // Cy (Operations): nothing verified.
    assessment('cy', 'Cy Lee', OPS, c3, [item('name:ops', 3, null)]),
  ]);
});

describe('GET /insights/cycles', () => {
  it('needs reports.view and the Reports feature', async () => {
    expect((await request(app).get('/api/v1/insights/cycles').set(signIn([]))).status).toBe(403);
    const off = await request(app)
      .get('/api/v1/insights/cycles')
      .set(signIn(['reports.view'], []));
    expect(off.body.error.code).toBe('FEATURE_NOT_ENABLED');
  });

  it('scores the latest completed cycles, oldest first, overall and per department', async () => {
    const res = await request(app).get('/api/v1/insights/cycles?limit=3').set(signIn());
    expect(res.status).toBe(200);
    const { cycles } = res.body;
    // Cycle 4 is still active, so it is left out.
    expect(cycles.map((c) => c.name)).toEqual(['2026 Cycle 1', '2026 Cycle 2', '2026 Cycle 3']);
    // Cycle 1: Ana (2/4=50%, 3/3=100%) -> 75.
    expect(cycles[0]).toMatchObject({ people: 1, capabilityScore: 75, endsOn: '2026-03-28' });
    // Cycle 2: Ana (75%, 100%) = 88, Ben 2/3 = 67 -> 77.5.
    expect(cycles[1].capabilityScore).toBe(77.5);
    const eng2 = cycles[1].departments.find((d) => d.id === ENG);
    const ops2 = cycles[1].departments.find((d) => d.id === OPS);
    expect(eng2).toMatchObject({ people: 1, capabilityScore: 88, shortName: 'Eng' });
    expect(ops2).toMatchObject({ people: 1, capabilityScore: 67, shortName: 'Operations' });
    // Cycle 3: Cy has no verified skills, so Operations has people but no score.
    expect(cycles[2].departments.find((d) => d.id === OPS)).toMatchObject({
      people: 1,
      capabilityScore: null,
    });
    expect(cycles[2].capabilityScore).toBe(100);
  });

  it('compares each person’s latest two released assessments', async () => {
    const res = await request(app).get('/api/v1/insights/cycles').set(signIn());
    const { improvements } = res.body;
    expect(improvements.compared).toBe(2);
    // Ana closed the cloud gap (3 < 4, now 4); Ben went up but is still below the new required level.
    expect(improvements.gapsClosed).toBe(1);
    expect(improvements.list).toEqual([
      expect.objectContaining({
        employee: { id: 'ana', name: 'Ana Diaz' },
        from: 3,
        to: 4,
        fromCycle: '2026 Cycle 2',
        toCycle: '2026 Cycle 3',
      }),
      expect.objectContaining({
        employee: { id: 'ben', name: 'Ben Ode' },
        from: 2,
        to: 3,
        toCycle: '2026 Cycle 4',
      }),
    ]);
  });

  it('flags a cycle whose required levels changed since the previous one', async () => {
    prisma.assessment.findMany.mockResolvedValue([
      assessment('ben', 'Ben Ode', OPS, c1, [item('name:ops', 3, 2)]),
      assessment('ben', 'Ben Ode', OPS, c2, [item('name:ops', 4, 3)]),
    ]);
    const { cycles } = (await request(app).get('/api/v1/insights/cycles').set(signIn())).body;
    expect(cycles.map((c) => [c.requirementsChanged, c.changedRequirements])).toEqual([
      [false, 0],
      [true, 1],
    ]);
  });

  it('filters by department, including sub-departments', async () => {
    await request(app).get(`/api/v1/insights/cycles?departmentId=${ENG}`).set(signIn());
    expect(prisma.assessment.findMany.mock.calls[0][0].where.employee).toEqual({
      departmentId: { in: [ENG] },
    });
  });
});
