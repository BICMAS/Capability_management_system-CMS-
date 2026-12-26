import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

vi.mock('../src/lib/prisma.js', () => {
  const model = () => ({
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    createMany: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  });
  return {
    prisma: {
      user: model(),
      organisation: model(),
      application: model(),
      applicationNote: model(),
      candidateAssessment: model(),
      candidateAssessmentEvent: model(),
      candidateInterview: model(),
      orgAssessment: model(),
      orgAssessmentQuestion: model(),
      vacancy: model(),
      notification: model(),
      $disconnect: vi.fn(),
    },
  };
});
vi.mock('../src/lib/mailer.js', () => ({ sendMail: vi.fn() }));

const { prisma } = await import('../src/lib/prisma.js');
const { createApp } = await import('../src/app.js');
const { signAccessToken } = await import('../src/lib/jwt.js');
const app = createApp();

const ORG = '22222222-2222-4222-8222-222222222222';
const HR = '11111111-1111-4111-8111-111111111112';
const APP = '44444444-4444-4444-8444-444444444444';
const VAC = '33333333-3333-4333-8333-333333333333';
const ASSESSMENT = '55555555-5555-4555-8555-555555555555';
const CA = '66666666-6666-4666-8666-666666666666';
const CHOICE = '77777777-7777-4777-8777-777777777771';
const WRITTEN_Q = '77777777-7777-4777-8777-777777777772';
const RIGHT = '88888888-8888-4888-8888-888888888881';
const WHEN = new Date('2026-12-20T09:00:00Z');

function signIn(permissions = ['recruitment.manage']) {
  prisma.user.findUnique.mockImplementation(async ({ where, select }) => {
    if (select?.firstName) return { firstName: 'Ada', lastName: 'Bello' };
    return where.id === HR
      ? {
          id: HR,
          organisationId: ORG,
          isSuperAdmin: false,
          isActive: true,
          organisation: { isActive: true, features: ['talent_assessment'] },
          role: { isSystem: false, permissions },
        }
      : null;
  });
  return { Authorization: `Bearer ${signAccessToken({ id: HR, organisationId: ORG })}` };
}

const writtenQuestion = {
  id: WRITTEN_Q,
  assessmentId: ASSESSMENT,
  title: 'A hard call',
  text: 'Describe a difficult customer call and what you did.',
  rubric: 'Names the problem, the action and the result.',
};

/** A submitted attempt: the choice question right, the written one answered and not yet marked. */
const attempt = (o = {}) => ({
  id: CA,
  assessmentId: ASSESSMENT,
  submittedAt: WHEN,
  answers: { [CHOICE]: RIGHT, [WRITTEN_Q]: 'I listened, then fixed the bill.' },
  writtenScores: {},
  correct: 1,
  total: 2,
  score: null,
  ...o,
});

beforeEach(() => {
  vi.resetAllMocks();
  prisma.application.findFirst.mockResolvedValue({
    id: APP,
    vacancyId: VAC,
    fullName: 'Casey Candidate',
    email: 'casey@example.test',
    phone: null,
    status: 'assessment',
    assessmentScore: null,
    cvFileName: 'cv.pdf',
    cvBankEntryId: null,
    consentAt: WHEN,
    createdAt: WHEN,
    updatedAt: WHEN,
    vacancy: { id: VAC, title: 'Engineer', hiringManagerUserId: null, createdById: HR, assessment: null },
    hiringDecisions: [],
  });
  prisma.application.findUnique.mockResolvedValue({ coverLetter: '' });
  prisma.applicationNote.findMany.mockResolvedValue([]);
  prisma.candidateInterview.findMany.mockResolvedValue([]);
  prisma.orgAssessmentQuestion.findMany.mockResolvedValue([writtenQuestion]);
  prisma.candidateAssessment.updateMany.mockResolvedValue({ count: 1 });
});

describe('candidate written answers', () => {
  it('holds the score until the written answers are marked', async () => {
    prisma.candidateAssessment.findUnique.mockResolvedValue({
      id: CA,
      assessmentId: ASSESSMENT,
      startedAt: new Date(),
      submittedAt: null,
      expiresAt: new Date(Date.now() + 86400000),
      assessment: { id: ASSESSMENT, name: 'Screening', purpose: '', durationMinutes: 20 },
      application: {
        id: APP,
        fullName: 'Casey Candidate',
        organisationId: ORG,
        vacancyId: VAC,
        vacancy: { title: 'Engineer', organisation: { name: 'Acme' } },
      },
    });
    prisma.orgAssessmentQuestion.findMany.mockResolvedValue([
      { id: CHOICE, responseType: 'MULTIPLE_CHOICE', options: [{ id: RIGHT, isCorrect: true }] },
      { id: WRITTEN_Q, responseType: 'WRITTEN', options: [] },
    ]);
    prisma.orgAssessment.findUnique.mockResolvedValue({ name: 'Screening', durationMinutes: 20 });
    prisma.vacancy.findUnique.mockResolvedValue({ hiringManagerUserId: null, createdById: HR });
    const res = await request(app)
      .post(`/api/v1/public/assessments/${'x'.repeat(43)}/submit`)
      .send({ answers: { [CHOICE]: RIGHT, [WRITTEN_Q]: ' I listened, then fixed the bill. ' } });
    expect(res.status).toBe(200);
    expect(prisma.candidateAssessment.updateMany.mock.calls[0][0].data).toMatchObject({
      answers: { [CHOICE]: RIGHT, [WRITTEN_Q]: 'I listened, then fixed the bill.' },
      correct: 1,
      total: 2,
      score: null,
    });
    expect(prisma.application.update).not.toHaveBeenCalled();
    expect(prisma.notification.createMany.mock.calls[0][0].data[0].title).toContain(
      '1 written answer to mark',
    );
  });

  it('shows HR each written answer to mark', async () => {
    const headers = signIn();
    prisma.candidateAssessment.findMany.mockResolvedValue([
      attempt({
        createdAt: WHEN,
        expiresAt: WHEN,
        startedAt: WHEN,
        assessment: { id: ASSESSMENT, name: 'Screening', durationMinutes: 20, passMark: 70 },
      }),
    ]);
    const res = await request(app).get(`/api/v1/applications/${APP}`).set(headers);
    expect(res.status).toBe(200);
    const [a] = res.body.application.assessments;
    expect(a.awaitingMarking).toBe(1);
    expect(a.written).toEqual([
      {
        questionId: WRITTEN_Q,
        title: 'A hard call',
        text: 'Describe a difficult customer call and what you did.',
        rubric: 'Names the problem, the action and the result.',
        answer: 'I listened, then fixed the bill.',
        maxScore: 5,
        mark: null,
      },
    ]);
  });

  it('scores the assessment once the last written answer is marked', async () => {
    const headers = signIn();
    prisma.candidateAssessment.findFirst.mockResolvedValue(attempt());
    prisma.candidateAssessment.findMany.mockResolvedValue([]);
    const res = await request(app)
      .put(`/api/v1/applications/${APP}/assessments/${CA}/written/${WRITTEN_Q}`)
      .set(headers)
      .send({ score: 3, comment: 'Clear, but no result.' });
    expect(res.status).toBe(200);
    const update = prisma.candidateAssessment.updateMany.mock.calls[0][0];
    expect(update.where).toEqual({ id: CA, writtenScores: { equals: {} } });
    expect(update.data.writtenScores[WRITTEN_Q]).toMatchObject({
      score: 3,
      maxScore: 5,
      comment: 'Clear, but no result.',
      scoredById: HR,
      scoredByName: 'Ada Bello',
    });
    // One right answer and 3/5 out of two questions: (1 + 0.6) / 2 = 80%.
    expect(update.data.score).toBe(80);
    expect(prisma.application.update).toHaveBeenCalledWith({
      where: { id: APP },
      data: { assessmentScore: 80 },
    });
  });

  it('keeps waiting while other written answers are unmarked', async () => {
    const headers = signIn();
    const second = { ...writtenQuestion, id: '77777777-7777-4777-8777-777777777773', title: 'Another' };
    prisma.orgAssessmentQuestion.findMany.mockResolvedValue([writtenQuestion, second]);
    prisma.candidateAssessment.findFirst.mockResolvedValue(
      attempt({ answers: { [WRITTEN_Q]: 'One', [second.id]: 'Two' }, correct: 0, total: 2 }),
    );
    prisma.candidateAssessment.findMany.mockResolvedValue([]);
    await request(app)
      .put(`/api/v1/applications/${APP}/assessments/${CA}/written/${WRITTEN_Q}`)
      .set(headers)
      .send({ score: 5 });
    expect(prisma.candidateAssessment.updateMany.mock.calls[0][0].data.score).toBeNull();
    expect(prisma.application.update).not.toHaveBeenCalled();
  });

  it('does not mark a question the candidate left blank', async () => {
    const headers = signIn();
    prisma.candidateAssessment.findFirst.mockResolvedValue(attempt({ answers: { [CHOICE]: RIGHT } }));
    const res = await request(app)
      .put(`/api/v1/applications/${APP}/assessments/${CA}/written/${WRITTEN_Q}`)
      .set(headers)
      .send({ score: 2 });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('NOT_ANSWERED');
  });

  it('refuses if someone else marked it meanwhile', async () => {
    const headers = signIn();
    prisma.candidateAssessment.findFirst.mockResolvedValue(attempt());
    prisma.candidateAssessment.updateMany.mockResolvedValue({ count: 0 });
    const res = await request(app)
      .put(`/api/v1/applications/${APP}/assessments/${CA}/written/${WRITTEN_Q}`)
      .set(headers)
      .send({ score: 4 });
    expect(res.status).toBe(409);
    expect(prisma.application.update).not.toHaveBeenCalled();
  });

  it('needs recruitment.manage', async () => {
    const headers = signIn(['recruitment.view']);
    const res = await request(app)
      .put(`/api/v1/applications/${APP}/assessments/${CA}/written/${WRITTEN_Q}`)
      .set(headers)
      .send({ score: 4 });
    expect(res.status).toBe(403);
  });
});
