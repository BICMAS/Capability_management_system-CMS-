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
    delete: vi.fn(),
  });
  return {
    prisma: {
      user: model(),
      organisation: model(),
      orgAssessment: model(),
      orgAssessmentQuestion: model(),
      orgAssessmentOption: model(),
      orgAssessmentVersion: model(),
      orgAssessmentRole: model(),
      assessmentTemplate: model(),
      jobRole: model(),
      candidateAssessment: model(),
      talentAssessment: model(),
      notification: model(),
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
const AUTHOR = '11111111-1111-4111-8111-111111111112';
const T = '55555555-5555-4555-8555-555555555556';
const A = '55555555-5555-4555-8555-555555555555';
const Q = '77777777-7777-4777-8777-777777777771';
const WHEN = new Date('2026-12-20T09:00:00Z');

function signIn(permissions = ['recruitment.manage', 'recruitment.approve']) {
  prisma.user.findUnique.mockImplementation(async ({ where, select }) => {
    if (select?.firstName) return { firstName: 'Ada', lastName: 'Bello' };
    return where.id === ME
      ? {
          id: ME,
          organisationId: ORG,
          isSuperAdmin: false,
          isActive: true,
          organisation: { isActive: true, features: ['talent_assessment'] },
          role: { isSystem: false, permissions },
        }
      : null;
  });
  return { Authorization: `Bearer ${signAccessToken({ id: ME, organisationId: ORG })}` };
}

const assessment = (o = {}) => ({
  id: A,
  organisationId: ORG,
  name: 'Screening',
  purpose: 'Checks judgement.',
  assessmentType: 'TECHNICAL',
  roleFamily: 'ENGINEERING',
  targetProficiency: 'PROFICIENT',
  durationMinutes: 20,
  competencies: ['Planning'],
  passMark: 70,
  approvedPassMark: null,
  status: 'approved',
  version: 0,
  submittedById: AUTHOR,
  createdAt: WHEN,
  updatedAt: WHEN,
  _count: { questions: 1 },
  ...o,
});
const question = {
  id: Q,
  position: 0,
  title: 'Deadlines',
  text: 'Two clients need proposals by Friday. What do you do first?',
  responseType: 'MULTIPLE_CHOICE',
  competency: 'Planning',
  difficulty: 'BASIC',
  rubric: '',
  options: [
    { id: 'o1', text: 'Agree new dates', isCorrect: true },
    { id: 'o2', text: 'Work the weekend', isCorrect: false },
  ],
};

beforeEach(() => {
  vi.resetAllMocks();
  prisma.$transaction.mockImplementation(async (ops) => Promise.all(ops));
  prisma.orgAssessment.updateMany.mockResolvedValue({ count: 1 });
  prisma.orgAssessment.findUnique.mockResolvedValue(assessment());
  prisma.orgAssessmentQuestion.findMany.mockResolvedValue([question]);
  prisma.orgAssessmentQuestion.count.mockResolvedValue(0);
  prisma.notification.createMany.mockResolvedValue({ count: 1 });
});

const aiOrigin = {
  kind: 'ai',
  model: 'gpt-5-mini',
  promptVersion: 'talent-design-v1.4',
  generatedAt: '2026-12-24T10:00:00.000Z',
  draftId: 'drf_123',
  source: 'Planning level 3 criteria, Sales Lead profile',
};
const newQuestion = {
  title: 'Two deadlines',
  text: 'Two clients need proposals by Friday. What do you do first?',
  responseType: 'MULTIPLE_CHOICE',
  competency: 'Planning',
  difficulty: 'BASIC',
  options: [
    { text: 'Agree new dates', isCorrect: true },
    { text: 'Work the weekend', isCorrect: false },
  ],
};

describe('where a question came from', () => {
  it('keeps the AI origin of a new question and shows it', async () => {
    const headers = signIn();
    prisma.orgAssessment.findFirst.mockResolvedValue(assessment({ status: 'draft' }));
    prisma.orgAssessmentQuestion.findFirst.mockResolvedValue(null);
    prisma.orgAssessmentQuestion.create.mockResolvedValue({ id: Q });
    prisma.orgAssessmentQuestion.findMany.mockResolvedValue([{ ...question, origin: aiOrigin }]);
    const res = await request(app)
      .post(`/api/v1/org-assessments/${A}/questions`)
      .set(headers)
      .send({ ...newQuestion, origin: aiOrigin });
    expect(res.status).toBe(201);
    expect(prisma.orgAssessmentQuestion.create.mock.calls[0][0].data.origin).toEqual(aiOrigin);
    expect(res.body.question.origin).toEqual(aiOrigin);
  });

  it('adds a question without an origin as before', async () => {
    const headers = signIn();
    prisma.orgAssessment.findFirst.mockResolvedValue(assessment({ status: 'draft' }));
    prisma.orgAssessmentQuestion.create.mockResolvedValue({ id: Q });
    const res = await request(app)
      .post(`/api/v1/org-assessments/${A}/questions`)
      .set(headers)
      .send(newQuestion);
    expect(res.status).toBe(201);
    expect(prisma.orgAssessmentQuestion.create.mock.calls[0][0].data).not.toHaveProperty('origin');
    expect(res.body.question.origin).toBeNull();
  });

  it('refuses an origin it cannot read', async () => {
    const headers = signIn();
    prisma.orgAssessment.findFirst.mockResolvedValue(assessment({ status: 'draft' }));
    const url = `/api/v1/org-assessments/${A}/questions`;
    const noModel = await request(app)
      .post(url)
      .set(headers)
      .send({ ...newQuestion, origin: { ...aiOrigin, model: '' } });
    expect(noModel.status).toBe(400);
    const badDate = await request(app)
      .post(url)
      .set(headers)
      .send({ ...newQuestion, origin: { ...aiOrigin, generatedAt: 'yesterday' } });
    expect(badDate.status).toBe(400);
    const unknown = await request(app)
      .post(url)
      .set(headers)
      .send({ ...newQuestion, origin: { kind: 'magic' } });
    expect(unknown.status).toBe(400);
    expect(prisma.orgAssessmentQuestion.create).not.toHaveBeenCalled();
  });

  it('marks questions copied from a master template', async () => {
    const headers = signIn();
    prisma.assessmentTemplate.findUnique.mockResolvedValue({
      id: T,
      name: 'Sales core',
      status: 'PUBLISHED',
      purpose: '',
      assessmentType: 'TECHNICAL',
      roleFamily: 'ENGINEERING',
      targetProficiency: 'PROFICIENT',
      durationMinutes: 20,
      competencies: ['Planning'],
      questions: [{ ...question, options: [{ position: 0, text: 'A', isCorrect: true }] }],
    });
    prisma.orgAssessment.create.mockResolvedValue({ id: A });
    prisma.orgAssessment.findFirst.mockResolvedValue(assessment({ status: 'draft' }));
    await request(app)
      .post('/api/v1/org-assessments')
      .set(headers)
      .send({ templateId: T, name: 'Our sales screen' });
    const created = prisma.orgAssessment.create.mock.calls[0][0].data.questions.create[0];
    expect(created.origin).toEqual({ kind: 'template', source: 'Sales core Q01' });
  });

  it('keeps the origin in each approved version', async () => {
    const headers = signIn();
    prisma.orgAssessment.findFirst.mockResolvedValue(assessment({ status: 'awaiting_approval', version: 1 }));
    await request(app).post(`/api/v1/org-assessments/${A}/approve`).set(headers);
    const reads = prisma.orgAssessmentQuestion.findMany.mock.calls.map((c) => c[0].select).filter(Boolean);
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((select) => select.origin === true)).toBe(true);
  });
});
