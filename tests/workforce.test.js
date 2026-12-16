import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

vi.mock('../src/lib/prisma.js', () => {
  const model = () => ({
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    count: vi.fn(),
    groupBy: vi.fn(),
    aggregate: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    delete: vi.fn(),
  });
  return {
    prisma: {
      user: model(),
      organisation: model(),
      department: model(),
      jobRole: model(),
      jobRoleSkill: model(),
      employee: model(),
      workforceChange: model(),
      avatarSession: model(),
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

const app = createApp();
const ORG = '11111111-1111-4111-8111-111111111111';
const ME = 'b0000000-0000-4000-8000-000000000001';
const OTHER = 'b0000000-0000-4000-8000-000000000002';
const EMP = 'c0000000-0000-4000-8000-000000000001';
const CHANGE = 'f0000000-0000-4000-8000-000000000001';
const ROLE = 'e0000000-0000-4000-8000-000000000001';
const DEPT = 'd0000000-0000-4000-8000-000000000001';

const ALL = [
  'employees.view',
  'employees.manage',
  'employees.approve',
  'structure.view',
  'structure.manage',
  'profiles.approve',
];

function as({ id = ME, permissions = ALL, features = [], isSystem = false } = {}) {
  const user = {
    id,
    organisationId: ORG,
    isSuperAdmin: false,
    isActive: true,
    organisation: { isActive: true, features },
    role: { isSystem, permissions },
  };
  prisma.user.findUnique.mockImplementation(async ({ where }) => (where.id === id ? user : null));
  return { Authorization: `Bearer ${signAccessToken(user)}` };
}

const approvals = (on) => prisma.organisation.findUnique.mockResolvedValue({ employeeApprovals: on });

const dbEmployee = (o = {}) => ({
  id: EMP,
  employeeCode: 'E-1',
  fullName: 'Ada Obi',
  email: 'ada@x.test',
  mappingStatus: 'PENDING',
  location: null,
  startDate: null,
  removedAt: null,
  removalReason: null,
  lastWorkingDay: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  department: { id: DEPT, name: 'IT' },
  jobRole: { id: ROLE, title: 'Engineer', status: 'PUBLISHED', isActive: true },
  manager: null,
  user: null,
  _count: { directReports: 0 },
  ...o,
});

beforeEach(() => vi.resetAllMocks());

describe('employees', () => {
  it('needs employees.view', async () => {
    const res = await request(app)
      .get('/api/v1/employees')
      .set(as({ permissions: [] }));
    expect(res.status).toBe(403);
  });

  it('creates an employee: the job role brings its department and starts pending', async () => {
    approvals(false);
    prisma.employee.findFirst.mockResolvedValue(null);
    prisma.jobRole.findFirst.mockResolvedValue({ id: ROLE, departmentId: DEPT, isActive: true });
    prisma.user.findFirst.mockResolvedValue({ id: OTHER, employee: null });
    prisma.employee.create.mockResolvedValue(dbEmployee());
    const res = await request(app)
      .post('/api/v1/employees')
      .set(as())
      .send({ employeeCode: 'E-1', fullName: 'Ada Obi', email: 'ADA@x.test', jobRoleId: ROLE });
    expect(res.status).toBe(201);
    expect(prisma.employee.create.mock.calls[0][0].data).toMatchObject({
      email: 'ada@x.test',
      departmentId: DEPT,
      jobRoleId: ROLE,
      mappingStatus: 'PENDING',
      userId: OTHER,
    });
    expect(res.body.employee).toMatchObject({ mappingStatus: 'pending', status: 'current' });
  });

  it('refuses a job role from another department', async () => {
    approvals(false);
    prisma.employee.findFirst.mockResolvedValue(null);
    prisma.jobRole.findFirst.mockResolvedValue({ id: ROLE, departmentId: 'other', isActive: true });
    const res = await request(app).post('/api/v1/employees').set(as()).send({
      employeeCode: 'E-1',
      fullName: 'Ada Obi',
      email: 'ada@x.test',
      jobRoleId: ROLE,
      departmentId: DEPT,
    });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('JOB_ROLE_DEPARTMENT_MISMATCH');
  });

  it('answers APPROVAL_REQUIRED when approvals are on', async () => {
    approvals(true);
    const res = await request(app)
      .post('/api/v1/employees')
      .set(as())
      .send({ employeeCode: 'E-1', fullName: 'Ada Obi', email: 'ada@x.test' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('APPROVAL_REQUIRED');
    expect(prisma.employee.create).not.toHaveBeenCalled();
  });

  it('refuses to remove someone with direct reports', async () => {
    approvals(false);
    prisma.employee.findFirst.mockResolvedValue(dbEmployee({ _count: { directReports: 2 } }));
    const res = await request(app)
      .post(`/api/v1/employees/${EMP}/remove`)
      .set(as())
      .send({ reason: 'Leaving', lastWorkingDay: '2026-12-31' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('HAS_DIRECT_REPORTS');
  });

  it('reports import problems by row on a dry run', async () => {
    prisma.department.findMany.mockResolvedValue([{ id: DEPT, name: 'IT' }]);
    prisma.jobRole.findMany.mockResolvedValue([]);
    prisma.employee.findMany.mockResolvedValue([
      { id: EMP, employeeCode: 'E-1', email: 'ada@x.test', removedAt: null, managerId: null },
    ]);
    const res = await request(app)
      .post('/api/v1/employees/import')
      .set(as())
      .send({
        dryRun: true,
        rows: [
          { employeeCode: 'e-1', fullName: 'Copy', email: 'copy@x.test' },
          { employeeCode: 'E-2', fullName: 'B', email: 'b@x.test', department: 'Sales', manager: 'E-3' },
          { employeeCode: 'E-3', fullName: 'Cee Dee', email: 'c@x.test', manager: 'E-4' },
          { employeeCode: 'E-4', fullName: 'Dee Eff', email: 'd@x.test', manager: 'E-3' },
        ],
      });
    expect(res.status).toBe(200);
    expect(res.body.valid).toBe(false);
    expect(res.body.errors.map((e) => `${e.row}:${e.field}`)).toEqual([
      '1:employeeCode',
      '2:fullName',
      '2:department',
      '3:manager',
      '4:manager',
    ]);
  });
});

describe('employee changes', () => {
  const dbChange = (o = {}) => ({
    id: CHANGE,
    kind: 'NEW_EMPLOYEE',
    status: 'PENDING',
    payload: { employeeCode: 'E-9', fullName: 'New Person', email: 'new@x.test' },
    summary: 'New employee: New Person (E-9)',
    result: null,
    createdAt: new Date(),
    decidedAt: null,
    decisionNote: null,
    submittedById: ME,
    employee: null,
    submittedBy: { id: ME, firstName: 'Ada', lastName: 'Admin' },
    decidedBy: null,
    ...o,
  });

  it('tells the submitter why they cannot decide', async () => {
    prisma.workforceChange.findFirst.mockResolvedValue(dbChange());
    const res = await request(app).get(`/api/v1/employee-changes/${CHANGE}`).set(as());
    expect(res.body.change).toMatchObject({ canDecide: false, canCancel: true, kind: 'new_employee' });
    expect(res.body.change.blocker).toMatch(/someone else/);
  });

  it('refuses self-approval', async () => {
    prisma.workforceChange.findFirst.mockResolvedValue(dbChange());
    const res = await request(app).post(`/api/v1/employee-changes/${CHANGE}/approve`).set(as());
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('OWN_CHANGE');
  });

  it('gives a change claimed by someone else 409', async () => {
    prisma.workforceChange.findFirst.mockResolvedValue(dbChange());
    prisma.workforceChange.updateMany.mockResolvedValue({ count: 0 });
    const res = await request(app)
      .post(`/api/v1/employee-changes/${CHANGE}/approve`)
      .set(as({ id: OTHER }));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CHANGE_DECIDED');
  });

  it('puts the change back to pending when it can no longer be applied', async () => {
    prisma.workforceChange.findFirst.mockResolvedValue(dbChange());
    prisma.workforceChange.updateMany.mockResolvedValue({ count: 1 });
    prisma.employee.findFirst.mockResolvedValue({ employeeCode: 'E-9', email: 'x@x.test' }); // now taken
    const res = await request(app)
      .post(`/api/v1/employee-changes/${CHANGE}/approve`)
      .set(as({ id: OTHER }));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMPLOYEE_CODE_TAKEN');
    expect(prisma.workforceChange.updateMany.mock.calls[1][0].data).toMatchObject({ status: 'PENDING' });
  });

  it('only lets Organisation Admins switch approvals', async () => {
    const res = await request(app).put('/api/v1/employee-changes/settings').set(as()).send({ enabled: true });
    expect(res.status).toBe(403);
  });
});

describe('skills profile review', () => {
  it('locks a profile awaiting review', async () => {
    prisma.jobRole.findFirst.mockResolvedValue({ id: ROLE, status: 'AWAITING_REVIEW', isActive: true });
    const res = await request(app)
      .post(`/api/v1/job-roles/${ROLE}/skills`)
      .set(as())
      .send({ name: 'Negotiation', category: 'behavioural', requiredLevel: 3 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('PROFILE_LOCKED');
  });

  it('lists what stops a profile being submitted', async () => {
    prisma.jobRole.findFirst.mockResolvedValue({ id: ROLE, status: 'DRAFT', isActive: true });
    prisma.jobRoleSkill.findMany.mockResolvedValue([
      { name: 'Negotiation', isApproved: false, requiredLevel: 3 },
      { name: 'Excel', isApproved: true, requiredLevel: null },
    ]);
    const res = await request(app).post(`/api/v1/job-roles/${ROLE}/profile/submit`).set(as());
    expect(res.status).toBe(422);
    expect(res.body.error.details.problems).toEqual([
      'Accept or remove "Negotiation"',
      'Give "Excel" a required level',
    ]);
  });

  it('needs profiles.approve to approve', async () => {
    const res = await request(app)
      .post(`/api/v1/job-roles/${ROLE}/profile/approve`)
      .set(as({ permissions: ['structure.view', 'structure.manage'] }));
    expect(res.status).toBe(403);
  });

  it('rejects levels outside 1-7', async () => {
    const res = await request(app)
      .post(`/api/v1/job-roles/${ROLE}/skills`)
      .set(as())
      .send({ name: 'Negotiation', category: 'behavioural', requiredLevel: 8 });
    expect(res.status).toBe(400);
  });
});

describe('avatar sessions', () => {
  it('needs the ai_coaching feature for the coach', async () => {
    const res = await request(app).post('/api/v1/avatar/sessions').set(as()).send({ purpose: 'coach' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FEATURE_NOT_ENABLED');
  });

  it('answers 503 until LiveAvatar is set up', async () => {
    const res = await request(app)
      .post('/api/v1/avatar/sessions')
      .set(as({ features: ['ai_coaching'] }))
      .send({ purpose: 'coach' });
    expect(res.status).toBe(503);
  });
});
