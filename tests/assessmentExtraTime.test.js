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
const ASSESSMENT = '55555555-5555-4555-8555-555555555555';
const CA = '66666666-6666-4666-8666-666666666666';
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

const open = (o = {}) => ({
  id: CA,
  submittedAt: null,
  extraTime: [],
  assessment: { name: 'Screening' },
  ...o,
});
const given = (minutes, reason = 'Screen reader') => ({
  minutes,
  reason,
  byId: HR,
  byName: 'Ada Bello',
  at: WHEN.toISOString(),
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
  prisma.candidateAssessment.findMany.mockResolvedValue([]);
  prisma.candidateInterview.findMany.mockResolvedValue([]);
  prisma.organisation.findUnique.mockResolvedValue({ name: 'Acme' });
  prisma.candidateEmail.create.mockResolvedValue({});
  prisma.candidateAssessment.updateMany.mockResolvedValue({ count: 1 });
});

describe('extra time on an assessment', () => {
  it('records the extra minutes with the reason and who gave them', async () => {
    const headers = signIn();
    prisma.candidateAssessment.findFirst.mockResolvedValue(open({ extraTime: [given(10)] }));
    const res = await request(app)
      .post(`/api/v1/applications/${APP}/assessments/${CA}/extra-time`)
      .set(headers)
      .send({ minutes: 15, reason: ' Needs a reader ' });
    expect(res.status).toBe(200);
    const update = prisma.candidateAssessment.updateMany.mock.calls[0][0];
    // Only if no one submitted or gave time meanwhile.
    expect(update.where).toEqual({ id: CA, submittedAt: null, extraTime: { equals: [given(10)] } });
    expect(update.data.extraTime).toHaveLength(2);
    expect(update.data.extraTime[1]).toMatchObject({
      minutes: 15,
      reason: 'Needs a reader',
      byId: HR,
      byName: 'Ada Bello',
    });
    expect(prisma.applicationNote.create.mock.calls[0][0].data.text).toBe(
      'Gave 15 extra minutes on "Screening": Needs a reader',
    );
  });

  it('caps extra time at 120 minutes in total', async () => {
    const headers = signIn();
    prisma.candidateAssessment.findFirst.mockResolvedValue(open({ extraTime: [given(100)] }));
    const res = await request(app)
      .post(`/api/v1/applications/${APP}/assessments/${CA}/extra-time`)
      .set(headers)
      .send({ minutes: 30, reason: 'More time' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('TOO_MUCH_EXTRA_TIME');
    expect(res.body.error.details).toEqual({ given: 100, max: 120 });
    expect(prisma.candidateAssessment.updateMany).not.toHaveBeenCalled();
  });

  it('needs a reason and whole minutes', async () => {
    const headers = signIn();
    const url = `/api/v1/applications/${APP}/assessments/${CA}/extra-time`;
    expect((await request(app).post(url).set(headers).send({ minutes: 10, reason: '' })).status).toBe(400);
    expect((await request(app).post(url).set(headers).send({ minutes: 2.5, reason: 'Reader' })).status).toBe(
      400,
    );
    expect((await request(app).post(url).set(headers).send({ minutes: 0, reason: 'Reader' })).status).toBe(
      400,
    );
  });

  it('refuses once the candidate has submitted', async () => {
    const headers = signIn();
    prisma.candidateAssessment.findFirst.mockResolvedValue(open({ submittedAt: WHEN }));
    const res = await request(app)
      .post(`/api/v1/applications/${APP}/assessments/${CA}/extra-time`)
      .set(headers)
      .send({ minutes: 10, reason: 'Reader' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ALREADY_SUBMITTED');
  });

  it('refuses if the attempt changed meanwhile', async () => {
    const headers = signIn();
    prisma.candidateAssessment.findFirst.mockResolvedValue(open());
    prisma.candidateAssessment.updateMany.mockResolvedValue({ count: 0 });
    const res = await request(app)
      .post(`/api/v1/applications/${APP}/assessments/${CA}/extra-time`)
      .set(headers)
      .send({ minutes: 10, reason: 'Reader' });
    expect(res.status).toBe(409);
    expect(prisma.applicationNote.create).not.toHaveBeenCalled();
  });

  it('counts the extra time in the late flag and lists it for HR', async () => {
    const headers = signIn();
    const started = new Date('2026-12-20T09:00:00Z');
    // 20 minutes allowed, 30 extra, submitted after 45: not late.
    prisma.candidateAssessment.findMany.mockResolvedValue([
      {
        id: CA,
        assessmentId: ASSESSMENT,
        assessmentVersion: null,
        createdAt: WHEN,
        expiresAt: WHEN,
        startedAt: started,
        submittedAt: new Date(started.getTime() + 45 * 60000),
        answers: {},
        writtenScores: {},
        extraTime: [given(30)],
        score: 100,
        correct: 1,
        total: 1,
        assessment: { id: ASSESSMENT, name: 'Screening', durationMinutes: 20, passMark: 50 },
      },
    ]);
    prisma.orgAssessmentQuestion.findMany.mockResolvedValue([]);
    const res = await request(app).get(`/api/v1/applications/${APP}`).set(headers);
    expect(res.status).toBe(200);
    const [a] = res.body.application.assessments;
    expect(a.late).toBe(false);
    expect(a.extraTime).toEqual([
      { minutes: 30, reason: 'Screen reader', by: { id: HR, name: 'Ada Bello' }, at: WHEN.toISOString() },
    ]);
  });

  it("moves the candidate's end time by the extra minutes", async () => {
    const started = new Date(Date.now() - 5 * 60000);
    prisma.candidateAssessment.findUnique.mockResolvedValue({
      id: CA,
      assessmentId: ASSESSMENT,
      assessmentVersion: null,
      startedAt: started,
      submittedAt: null,
      expiresAt: new Date(Date.now() + 86400000),
      extraTime: [given(15), given(10)],
      assessment: { id: ASSESSMENT, name: 'Screening', purpose: '', durationMinutes: 20 },
      application: {
        id: APP,
        fullName: 'Casey Candidate',
        organisationId: ORG,
        vacancyId: VAC,
        status: 'assessment',
        vacancy: { title: 'Engineer', camera: 'off', organisation: { name: 'Acme' } },
      },
    });
    prisma.orgAssessmentQuestion.findMany.mockResolvedValue([]);
    const res = await request(app).get(`/api/v1/public/assessments/${'x'.repeat(43)}`);
    expect(res.status).toBe(200);
    expect(res.body.extraMinutes).toBe(25);
    expect(new Date(res.body.endsAt).getTime()).toBe(started.getTime() + 45 * 60000);
  });
});
