import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

vi.mock('../src/lib/prisma.js', () => {
  const model = () => ({
    findUnique: vi.fn(),
    findMany: vi.fn(),
    groupBy: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  });
  return {
    prisma: { user: model(), assessmentTemplate: model(), $executeRaw: vi.fn(), $disconnect: vi.fn() },
  };
});
vi.mock('../src/lib/mailer.js', () => ({ sendMail: vi.fn() }));

const { prisma } = await import('../src/lib/prisma.js');
const { createApp } = await import('../src/app.js');
const { signAccessToken } = await import('../src/lib/jwt.js');

const app = createApp();
const ADMIN = 'b0000000-0000-4000-8000-000000000001';
const T = 'a1000000-0000-4000-8000-000000000001';
const WHEN = new Date('2026-12-13T09:00:00Z');
const BASE = '/api/v1/assessment-templates';

function as({ isSuperAdmin = true } = {}) {
  const user = {
    id: ADMIN,
    organisationId: isSuperAdmin ? null : '11111111-1111-4111-8111-111111111111',
    isSuperAdmin,
    isActive: true,
    firstName: 'Ada',
    lastName: 'Admin',
    organisation: isSuperAdmin ? null : { isActive: true, features: [] },
    role: isSuperAdmin ? null : { isSystem: true, permissions: [] },
  };
  prisma.user.findUnique.mockImplementation(async ({ where }) => (where.id === ADMIN ? user : null));
  return { Authorization: `Bearer ${signAccessToken(user)}` };
}

const dbTemplate = (overrides = {}) => ({
  id: T,
  name: 'Sales Discovery Judgement',
  purpose: 'Checks how reps qualify a lead',
  assessmentType: 'SITUATIONAL_JUDGEMENT',
  roleFamily: 'SALES',
  targetProficiency: 'PROFICIENT',
  durationMinutes: 30,
  competencies: ['Planning', 'Customer focus'],
  status: 'DRAFT',
  publishedAt: null,
  createdAt: WHEN,
  updatedAt: WHEN,
  createdBy: { id: ADMIN, firstName: 'Ada', lastName: 'Admin' },
  _count: { questions: 3 },
  ...overrides,
});

const valid = {
  name: 'Sales Discovery Judgement',
  purpose: 'Checks how reps qualify a lead',
  assessmentType: 'SITUATIONAL_JUDGEMENT',
  roleFamily: 'SALES',
  targetProficiency: 'PROFICIENT',
  durationMinutes: 30,
  competencies: ' Planning, Customer focus,, planning , Problem   solving ',
};

beforeEach(() => vi.resetAllMocks());

describe('access', () => {
  it('is for super admins only', async () => {
    expect((await request(app).get(BASE)).status).toBe(401);
    expect(
      (
        await request(app)
          .get(BASE)
          .set(as({ isSuperAdmin: false }))
      ).status,
    ).toBe(403);
  });
});

describe('GET /options', () => {
  it('lists the dropdown values', async () => {
    const res = await request(app).get(`${BASE}/options`).set(as());
    expect(res.status).toBe(200);
    expect(res.body.assessmentTypes).toContainEqual({
      value: 'SITUATIONAL_JUDGEMENT',
      label: 'Situational Judgement',
    });
    expect(res.body.roleFamilies).toContainEqual({ value: 'SALES', label: 'Sales' });
    expect(res.body.difficultyLevels).toContainEqual({ value: 'INTERMEDIATE', label: 'Intermediate' });
    expect(res.body.proficiencyLevels).toContainEqual({ value: 'PROFICIENT', label: 'Proficient' });
  });
});

describe('POST /', () => {
  it('creates a draft, splitting the competencies', async () => {
    prisma.assessmentTemplate.create.mockResolvedValue(dbTemplate());
    const res = await request(app).post(BASE).set(as()).send(valid);
    expect(res.status).toBe(201);
    expect(prisma.assessmentTemplate.create.mock.calls[0][0].data).toEqual({
      ...valid,
      competencies: ['Planning', 'Customer focus', 'Problem solving'],
      createdById: ADMIN,
    });
    expect(res.body.template).toMatchObject({
      status: 'DRAFT',
      assessmentTypeLabel: 'Situational Judgement',
      roleFamilyLabel: 'Sales',
      targetProficiencyLabel: 'Proficient',
      createdBy: { id: ADMIN, name: 'Ada Admin' },
    });
  });

  it('fills in defaults', async () => {
    prisma.assessmentTemplate.create.mockResolvedValue(dbTemplate());
    const { name, assessmentType, roleFamily, targetProficiency } = valid;
    await request(app).post(BASE).set(as()).send({ name, assessmentType, roleFamily, targetProficiency });
    expect(prisma.assessmentTemplate.create.mock.calls[0][0].data).toMatchObject({
      purpose: '',
      durationMinutes: 30,
      competencies: [],
    });
  });

  it('rejects unknown options and bad durations', async () => {
    const res = await request(app)
      .post(BASE)
      .set(as())
      .send({ ...valid, assessmentType: 'QUIZ', durationMinutes: 2 });
    expect(res.status).toBe(400);
    expect(prisma.assessmentTemplate.create).not.toHaveBeenCalled();
  });

  it('refuses a name already in use', async () => {
    prisma.assessmentTemplate.create.mockRejectedValue({ code: 'P2002' });
    const res = await request(app).post(BASE).set(as()).send(valid);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('TEMPLATE_NAME_TAKEN');
  });
});

describe('GET /', () => {
  it('lists templates with a status summary', async () => {
    prisma.assessmentTemplate.findMany.mockResolvedValue([dbTemplate()]);
    prisma.assessmentTemplate.groupBy.mockResolvedValue([
      { status: 'DRAFT', _count: { _all: 2 } },
      { status: 'PUBLISHED', _count: { _all: 3 } },
    ]);
    const res = await request(app).get(`${BASE}?search=sales&status=DRAFT`).set(as());
    expect(res.status).toBe(200);
    expect(res.body.summary).toEqual({ total: 5, draft: 2, published: 3, archived: 0 });
    expect(res.body.templates).toHaveLength(1);
    expect(prisma.assessmentTemplate.findMany.mock.calls[0][0].where).toMatchObject({
      status: 'DRAFT',
      OR: [{ name: { contains: 'sales', mode: 'insensitive' } }, expect.anything()],
    });
  });
});

describe('status changes', () => {
  it('publishes a draft', async () => {
    prisma.assessmentTemplate.findUnique.mockResolvedValue(dbTemplate());
    prisma.assessmentTemplate.update.mockResolvedValue(
      dbTemplate({ status: 'PUBLISHED', publishedAt: WHEN }),
    );
    const res = await request(app).post(`${BASE}/${T}/publish`).set(as());
    expect(res.status).toBe(200);
    expect(prisma.assessmentTemplate.update.mock.calls[0][0].data).toMatchObject({ status: 'PUBLISHED' });
  });

  it('needs competencies to publish', async () => {
    prisma.assessmentTemplate.findUnique.mockResolvedValue(dbTemplate({ competencies: [] }));
    const res = await request(app).post(`${BASE}/${T}/publish`).set(as());
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('NO_COMPETENCIES');
  });

  it('needs questions to publish', async () => {
    prisma.assessmentTemplate.findUnique.mockResolvedValue(dbTemplate({ _count: { questions: 0 } }));
    const res = await request(app).post(`${BASE}/${T}/publish`).set(as());
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('NO_QUESTIONS');
  });

  it('refuses a transition that does not apply', async () => {
    prisma.assessmentTemplate.findUnique.mockResolvedValue(dbTemplate({ status: 'PUBLISHED' }));
    const res = await request(app).post(`${BASE}/${T}/restore`).set(as());
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVALID_STATUS');
  });

  it('does not edit archived templates', async () => {
    prisma.assessmentTemplate.findUnique.mockResolvedValue(dbTemplate({ status: 'ARCHIVED' }));
    const res = await request(app).patch(`${BASE}/${T}`).set(as()).send({ durationMinutes: 45 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('TEMPLATE_ARCHIVED');
  });
});

describe('DELETE /:id', () => {
  it('deletes drafts only', async () => {
    prisma.assessmentTemplate.findUnique.mockResolvedValue(dbTemplate());
    expect((await request(app).delete(`${BASE}/${T}`).set(as())).status).toBe(204);
    prisma.assessmentTemplate.findUnique.mockResolvedValue(dbTemplate({ status: 'PUBLISHED' }));
    const res = await request(app).delete(`${BASE}/${T}`).set(as());
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('TEMPLATE_NOT_DRAFT');
  });

  it('answers 404 for an unknown template', async () => {
    prisma.assessmentTemplate.findUnique.mockResolvedValue(null);
    expect((await request(app).delete(`${BASE}/${T}`).set(as())).status).toBe(404);
  });
});
