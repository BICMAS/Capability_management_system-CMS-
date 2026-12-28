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
    deleteMany: vi.fn(),
    groupBy: vi.fn(),
  });
  return {
    prisma: {
      user: model(),
      jobRole: model(),
      orgAssessment: model(),
      orgAssessmentQuestion: model(),
      orgAssessmentRole: model(),
      $transaction: vi.fn(),
      $disconnect: vi.fn(),
    },
  };
});

const { prisma } = await import('../src/lib/prisma.js');
const { createApp } = await import('../src/app.js');
const { signAccessToken } = await import('../src/lib/jwt.js');
const app = createApp();

const ORG = '22222222-2222-4222-8222-222222222222';
const ME = '11111111-1111-4111-8111-111111111111';
const A = '55555555-5555-4555-8555-555555555555';
const R1 = '99999999-9999-4999-8999-999999999991';
const R2 = '99999999-9999-4999-8999-999999999992';
const WHEN = new Date('2026-12-20T09:00:00Z');

function signIn(permissions = ['recruitment.manage']) {
  prisma.user.findUnique.mockResolvedValue({
    id: ME,
    organisationId: ORG,
    isSuperAdmin: false,
    isActive: true,
    organisation: { isActive: true, features: ['talent_assessment'] },
    role: { isSystem: false, permissions },
  });
  return { Authorization: `Bearer ${signAccessToken({ id: ME, organisationId: ORG })}` };
}

const assessment = (o = {}) => ({
  id: A,
  organisationId: ORG,
  name: 'Screening',
  purpose: '',
  assessmentType: 'KNOWLEDGE_TEST',
  roleFamily: 'ENGINEERING',
  targetProficiency: 'PROFICIENT',
  durationMinutes: 20,
  competencies: ['Planning'],
  passMark: 70,
  status: 'draft',
  version: 0,
  createdAt: WHEN,
  updatedAt: WHEN,
  _count: { questions: 0 },
  roles: [{ jobRole: { id: R1, title: 'Engineer' } }],
  ...o,
});

beforeEach(() => {
  vi.resetAllMocks();
  prisma.$transaction.mockImplementation(async (ops) => Promise.all(ops));
  prisma.orgAssessmentQuestion.findMany.mockResolvedValue([]);
});

describe('roles linked to an assessment', () => {
  it('links roles when creating, and shows them', async () => {
    const headers = signIn();
    prisma.jobRole.count.mockResolvedValue(2);
    prisma.orgAssessment.create.mockResolvedValue({ id: A });
    prisma.orgAssessment.findFirst.mockResolvedValue(
      assessment({
        roles: [{ jobRole: { id: R1, title: 'Engineer' } }, { jobRole: { id: R2, title: 'Lead' } }],
      }),
    );
    const res = await request(app)
      .post('/api/v1/org-assessments')
      .set(headers)
      .send({
        name: 'Screening',
        assessmentType: 'KNOWLEDGE_TEST',
        roleFamily: 'ENGINEERING',
        targetProficiency: 'PROFICIENT',
        jobRoleIds: [R1, R2, R1],
      });
    expect(res.status).toBe(201);
    expect(prisma.jobRole.count.mock.calls[0][0].where).toEqual({
      id: { in: [R1, R2] },
      organisationId: ORG,
    });
    expect(prisma.orgAssessment.create.mock.calls[0][0].data.roles).toEqual({
      create: [{ jobRoleId: R1 }, { jobRoleId: R2 }],
    });
    expect(res.body.assessment.jobRoles).toEqual([
      { id: R1, title: 'Engineer' },
      { id: R2, title: 'Lead' },
    ]);
  });

  it("refuses another organisation's role", async () => {
    const headers = signIn();
    prisma.jobRole.count.mockResolvedValue(0);
    const res = await request(app)
      .post('/api/v1/org-assessments')
      .set(headers)
      .send({
        name: 'Screening',
        assessmentType: 'KNOWLEDGE_TEST',
        roleFamily: 'ENGINEERING',
        targetProficiency: 'PROFICIENT',
        jobRoleIds: [R1],
      });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('UNKNOWN_JOB_ROLE');
    expect(prisma.orgAssessment.create).not.toHaveBeenCalled();
  });

  it('replaces the linked roles, even on an approved assessment', async () => {
    const headers = signIn();
    prisma.jobRole.count.mockResolvedValue(1);
    prisma.orgAssessment.findFirst.mockResolvedValue(assessment({ status: 'approved', version: 1 }));
    const res = await request(app)
      .patch(`/api/v1/org-assessments/${A}`)
      .set(headers)
      .send({ jobRoleIds: [R2] });
    expect(res.status).toBe(200);
    expect(prisma.orgAssessmentRole.deleteMany).toHaveBeenCalledWith({ where: { assessmentId: A } });
    expect(prisma.orgAssessmentRole.createMany).toHaveBeenCalledWith({
      data: [{ jobRoleId: R2, assessmentId: A }],
    });
    expect(prisma.orgAssessment.update).not.toHaveBeenCalled();
  });

  it('still locks the other fields once approved', async () => {
    const headers = signIn();
    prisma.jobRole.count.mockResolvedValue(1);
    prisma.orgAssessment.findFirst.mockResolvedValue(assessment({ status: 'approved', version: 1 }));
    const res = await request(app)
      .patch(`/api/v1/org-assessments/${A}`)
      .set(headers)
      .send({ jobRoleIds: [R2], name: 'Renamed' });
    expect(res.status).toBe(409);
    expect(prisma.orgAssessmentRole.deleteMany).not.toHaveBeenCalled();
  });

  it('lists the assessments for a role', async () => {
    const headers = signIn(['recruitment.view']);
    prisma.orgAssessment.findMany.mockResolvedValue([assessment()]);
    prisma.orgAssessment.groupBy.mockResolvedValue([]);
    const res = await request(app).get(`/api/v1/org-assessments?jobRoleId=${R1}`).set(headers);
    expect(res.status).toBe(200);
    expect(prisma.orgAssessment.findMany.mock.calls[0][0].where.roles).toEqual({ some: { jobRoleId: R1 } });
    expect(res.body.assessments[0].jobRoles).toEqual([{ id: R1, title: 'Engineer' }]);
  });
});
