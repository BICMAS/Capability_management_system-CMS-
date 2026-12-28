import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/prisma.js', () => {
  const model = () => ({ findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn() });
  return {
    prisma: {
      user: model(),
      organisation: model(),
      vacancy: model(),
      application: model(),
      talentAssessment: model(),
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
const V1 = 'c1000000-0000-4000-8000-000000000001';
const V2 = 'c1000000-0000-4000-8000-000000000002';
const ROLE = 'e0000000-0000-4000-8000-000000000001';

function as(permissions, features = ['talent_assessment']) {
  const user = {
    id: USER,
    organisationId: ORG,
    isSuperAdmin: false,
    isActive: true,
    organisation: { isActive: true, features },
    role: { name: 'Staff', isSystem: false, permissions },
  };
  prisma.user.findUnique.mockImplementation(async ({ where }) => (where.id === USER ? user : null));
  return { Authorization: `Bearer ${signAccessToken(user)}` };
}

const application = (vacancyId, status, score, submitted = score !== null) => ({
  vacancyId,
  status,
  assessmentScore: score ?? null,
  assessments: score === undefined ? [] : [{ submittedAt: submitted ? new Date() : null }],
});

const row = (skillKey, requiredLevel, score) => ({ skillKey, name: skillKey, requiredLevel, score });

beforeEach(() => {
  vi.resetAllMocks();
  prisma.vacancy.findMany.mockResolvedValue([
    {
      id: V1,
      title: 'Sales lead',
      jobRoleId: ROLE,
      status: 'published',
      assessment: { version: 2, passMark: 80, approvedPassMark: 60 },
    },
    { id: V2, title: 'Analyst', jobRoleId: null, status: 'closed', assessment: null },
  ]);
  prisma.application.findMany.mockResolvedValue([
    application(V1, 'hired', 90),
    application(V1, 'rejected', 50),
    application(V1, 'assessment', 70),
    application(V1, 'assessment', null, false),
    application(V2, 'new', undefined),
    application(V2, 'screening', 65),
  ]);
  prisma.talentAssessment.findMany.mockResolvedValue([
    {
      type: 'development',
      status: 'reviewed',
      rubric: [row('name:empathy', 5, 3), row('name:planning', 4, null)],
    },
    {
      type: 'development',
      status: 'reviewed',
      rubric: [row('name:empathy', 5, 5), row('name:planning', 4, 4)],
    },
    { type: 'promotion', status: 'submitted', rubric: [row('name:empathy', 5, 2)] },
  ]);
});

const insights = (query, headers) => request(app).get(`/api/ai/v1/talent/insights${query}`).set(headers);

describe('GET /api/ai/v1/talent/insights (BE-066)', () => {
  it('sums up recruitment and employee assessments, overall and per vacancy', async () => {
    const res = await insights(
      '?from=2026-10-01T00:00:00Z&to=2026-12-01T00:00:00Z',
      as(['recruitment.view', 'assessments.view']),
    );
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      period: { from: '2026-10-01T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z' },
      filters: { vacancy_id: null, role_id: null },
      min_group_size: 3,
      recruitment: {
        applications: 6,
        assessments_sent: 5,
        assessments_submitted: 4,
        assessments_scored: 4,
        average_score: 68.8,
        // Only V1 has a pass mark (the approved version's 60): 2 of its 3 scored passed.
        pass_rate: 66.7,
        by_status: { hired: 1, rejected: 1, assessment: 2, new: 1, screening: 1 },
      },
      talent_assessments: {
        given: 3,
        by_status: { reviewed: 2, submitted: 1 },
        by_type: { development: 2, promotion: 1 },
      },
    });
    expect(res.body.recruitment.vacancies).toEqual([
      expect.objectContaining({
        vacancy_id: V1,
        pass_mark: 60,
        applications: 4,
        average_score: 70,
        pass_rate: 66.7,
      }),
      // Fewer than 3 scored: no average.
      expect.objectContaining({
        vacancy_id: V2,
        pass_mark: null,
        applications: 2,
        average_score: null,
        pass_rate: null,
      }),
    ]);
    expect(res.body.skill_gaps).toEqual([
      {
        skill_id: 'name:empathy',
        skill_name: 'name:empathy',
        scored: 3,
        below_required: 2,
        average_gap: 1.7,
      },
      {
        skill_id: 'name:planning',
        skill_name: 'name:planning',
        scored: 1,
        below_required: null,
        average_gap: null,
      },
    ]);
    const where = prisma.application.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({
      organisationId: ORG,
      createdAt: { gte: new Date('2026-10-01T00:00:00Z'), lt: new Date('2026-12-01T00:00:00Z') },
    });
    expect(JSON.stringify(prisma.application.findMany.mock.calls[0][0].select)).not.toMatch(/fullName|email/);
  });

  it('defaults to the last 90 days and narrows to a role', async () => {
    const res = await insights(`?role_id=${ROLE}`, as(['recruitment.view', 'assessments.view']));
    expect(res.status).toBe(200);
    const days = (new Date(res.body.period.to) - new Date(res.body.period.from)) / 86_400_000;
    expect(days).toBe(90);
    expect(prisma.vacancy.findMany.mock.calls[0][0].where).toMatchObject({ jobRoleId: ROLE });
    expect(prisma.talentAssessment.findMany.mock.calls[0][0].where).toMatchObject({ jobRoleId: ROLE });
  });

  it('gives only the sections the caller may see', async () => {
    const hiring = await insights('', as(['recruitment.view']));
    expect(hiring.body.recruitment).not.toBeNull();
    expect(hiring.body.talent_assessments).toBeNull();
    expect(hiring.body.skill_gaps).toBeNull();
    expect(prisma.talentAssessment.findMany).not.toHaveBeenCalled();

    const people = await insights('', as(['assessments.manage']));
    expect(people.body.recruitment).toBeNull();
    expect(people.body.skill_gaps).not.toBeNull();

    // A vacancy is about recruitment only.
    const vacancy = await insights(`?vacancy_id=${V1}`, as(['recruitment.view', 'assessments.view']));
    expect(vacancy.body.skill_gaps).toBeNull();
  });

  it('needs the feature, a permission, and a period that makes sense', async () => {
    expect((await insights('', as([]))).status).toBe(403);
    expect((await insights('', as(['recruitment.view'], []))).status).toBe(403);
    expect(
      (await insights('?from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z', as(['recruitment.view']))).status,
    ).toBe(400);
    expect((await insights('?role_id=nope', as(['recruitment.view']))).status).toBe(400);
  });
});
