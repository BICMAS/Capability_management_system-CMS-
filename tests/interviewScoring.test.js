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
      candidateInterviewEvent: model(),
      orgAssessment: model(),
      orgAssessmentQuestion: model(),
      vacancy: model(),
      notification: model(),
      candidateEmail: model(),
      orgAssessmentVersion: model(),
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
const INTERVIEW = '66666666-6666-4666-8666-666666666667';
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

/** A submitted interview: q1 and q2 answered, q3 left blank. */
const interview = (o = {}) => ({
  id: INTERVIEW,
  applicationId: APP,
  questions: [
    { id: 'q1', text: 'Tell us about a team you led.' },
    { id: 'q2', text: 'Describe a deal you lost.' },
    { id: 'q3', text: 'What would you change first?' },
  ],
  answers: { q1: 'Six reps, weekly reviews.', q2: 'Priced too high; now I qualify earlier.', q3: '  ' },
  scores: {},
  score: null,
  submittedAt: WHEN,
  expiresAt: WHEN,
  createdAt: WHEN,
  ...o,
});
const mark = (score) => ({
  score,
  maxScore: 5,
  comment: '',
  scoredById: HR,
  scoredByName: 'Ada Bello',
  scoredAt: WHEN.toISOString(),
});
const url = (q = 'q1') => `/api/v1/applications/${APP}/interviews/${INTERVIEW}/answers/${q}`;

beforeEach(() => {
  vi.resetAllMocks();
  prisma.application.findFirst.mockResolvedValue({
    id: APP,
    vacancyId: VAC,
    fullName: 'Casey Candidate',
    email: 'casey@example.test',
    phone: null,
    status: 'interview',
    assessmentScore: null,
    cvFileName: 'cv.pdf',
    cvBankEntryId: null,
    consentAt: WHEN,
    createdAt: WHEN,
    updatedAt: WHEN,
    vacancy: {
      id: VAC,
      title: 'Engineer',
      hiringManagerUserId: null,
      createdById: HR,
      interviewPassMark: 60,
      assessment: null,
    },
    hiringDecisions: [],
  });
  prisma.application.findUnique.mockResolvedValue({ coverLetter: '' });
  prisma.applicationNote.findMany.mockResolvedValue([]);
  prisma.candidateAssessment.findMany.mockResolvedValue([]);
  prisma.candidateInterview.findMany.mockResolvedValue([]);
  prisma.candidateInterview.updateMany.mockResolvedValue({ count: 1 });
});

describe('marking interview answers', () => {
  it('keeps the mark and waits while other answers are unmarked', async () => {
    const headers = signIn();
    prisma.candidateInterview.findFirst.mockResolvedValue(interview());
    const res = await request(app).put(url('q1')).set(headers).send({ score: 4, comment: 'Clear' });
    expect(res.status).toBe(200);
    const update = prisma.candidateInterview.updateMany.mock.calls[0][0];
    expect(update.where).toEqual({ id: INTERVIEW, scores: { equals: {} } });
    expect(update.data.scores.q1).toMatchObject({
      score: 4,
      maxScore: 5,
      comment: 'Clear',
      scoredById: HR,
      scoredByName: 'Ada Bello',
    });
    expect(update.data.score).toBeNull();
    expect(prisma.applicationNote.create).not.toHaveBeenCalled();
  });

  it('scores the interview once the last answer is marked, counting blanks as 0', async () => {
    const headers = signIn();
    prisma.candidateInterview.findFirst.mockResolvedValue(interview({ scores: { q1: mark(4) } }));
    await request(app).put(url('q2')).set(headers).send({ score: 5 });
    // (4/5 + 5/5 + 0) / 3 = 60%.
    expect(prisma.candidateInterview.updateMany.mock.calls[0][0].data.score).toBe(60);
    expect(prisma.applicationNote.create.mock.calls[0][0].data.text).toBe(
      'Interview answers marked: the interview scores 60%',
    );
  });

  it('shows HR the marks, the score and the pass mark result', async () => {
    const headers = signIn();
    prisma.candidateInterview.findMany.mockResolvedValue([
      interview({ scores: { q1: mark(4), q2: mark(5) }, score: 60 }),
    ]);
    const res = await request(app).get(`/api/v1/applications/${APP}`).set(headers);
    const [i] = res.body.application.interviews;
    expect(i).toMatchObject({ score: 60, passed: true, awaitingMarking: 0 });
    expect(i.questions[0]).toMatchObject({
      id: 'q1',
      maxScore: 5,
      mark: { score: 4, scoredByName: 'Ada Bello' },
    });
    expect(i.questions[2].mark).toBeNull();
  });

  it('counts what is left to mark', async () => {
    const headers = signIn();
    prisma.candidateInterview.findMany.mockResolvedValue([interview()]);
    const res = await request(app).get(`/api/v1/applications/${APP}`).set(headers);
    expect(res.body.application.interviews[0]).toMatchObject({
      score: null,
      passed: null,
      awaitingMarking: 2,
    });
  });

  it('does not mark a blank answer or an unsubmitted interview', async () => {
    const headers = signIn();
    prisma.candidateInterview.findFirst.mockResolvedValue(interview());
    const blank = await request(app).put(url('q3')).set(headers).send({ score: 2 });
    expect(blank.status).toBe(422);
    expect(blank.body.error.code).toBe('NOT_ANSWERED');
    prisma.candidateInterview.findFirst.mockResolvedValue(interview({ submittedAt: null }));
    const early = await request(app).put(url('q1')).set(headers).send({ score: 2 });
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('NOT_SUBMITTED');
    expect(prisma.candidateInterview.updateMany).not.toHaveBeenCalled();
  });

  it('refuses an unknown question, a bad score, or a mark made meanwhile', async () => {
    const headers = signIn();
    prisma.candidateInterview.findFirst.mockResolvedValue(interview());
    expect((await request(app).put(url('q9')).set(headers).send({ score: 2 })).status).toBe(404);
    expect((await request(app).put(url('x1')).set(headers).send({ score: 2 })).status).toBe(400);
    expect((await request(app).put(url('q1')).set(headers).send({ score: 6 })).status).toBe(400);
    prisma.candidateInterview.updateMany.mockResolvedValue({ count: 0 });
    const meanwhile = await request(app).put(url('q1')).set(headers).send({ score: 3 });
    expect(meanwhile.status).toBe(409);
    expect(meanwhile.body.error.code).toBe('CHANGED');
  });

  it("needs recruitment.manage, and only this application's interview", async () => {
    expect(
      (
        await request(app)
          .put(url())
          .set(signIn(['recruitment.view']))
          .send({ score: 3 })
      ).status,
    ).toBe(403);
    const headers = signIn();
    prisma.candidateInterview.findFirst.mockResolvedValue(null);
    expect((await request(app).put(url()).set(headers).send({ score: 3 })).status).toBe(404);
    expect(prisma.candidateInterview.findFirst.mock.calls[0][0].where).toEqual({
      id: INTERVIEW,
      applicationId: APP,
    });
  });
});
