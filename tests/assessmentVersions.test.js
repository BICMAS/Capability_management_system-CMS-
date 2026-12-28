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
    deleteMany: vi.fn(),
  });
  return {
    prisma: {
      user: model(),
      organisation: model(),
      orgAssessment: model(),
      orgAssessmentQuestion: model(),
      orgAssessmentOption: model(),
      orgAssessmentVersion: model(),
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
const { usable, passMarkOf } = await import('../src/modules/recruitment/assessmentVersions.js');
const { outcomeOf } = await import('../src/modules/recruitment/applications.service.js');
const app = createApp();

const ORG = '22222222-2222-4222-8222-222222222222';
const ME = '11111111-1111-4111-8111-111111111111';
const AUTHOR = '11111111-1111-4111-8111-111111111112';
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
const snapshot = {
  name: 'Screening',
  purpose: 'Checks judgement.',
  durationMinutes: 20,
  passMark: 70,
  questions: [question],
};

beforeEach(() => {
  vi.resetAllMocks();
  prisma.$transaction.mockImplementation(async (ops) =>
    typeof ops === 'function' ? ops(prisma) : Promise.all(ops),
  );
  prisma.orgAssessment.updateMany.mockResolvedValue({ count: 1 });
  prisma.orgAssessment.findUnique.mockResolvedValue(assessment());
  prisma.orgAssessmentQuestion.findMany.mockResolvedValue([question]);
  prisma.orgAssessmentQuestion.count.mockResolvedValue(0);
  prisma.notification.createMany.mockResolvedValue({ count: 1 });
});

describe('assessment versions', () => {
  it('saves each approval as the next version, with the questions and answer key', async () => {
    const headers = signIn();
    prisma.orgAssessment.findFirst.mockResolvedValue(assessment({ status: 'awaiting_approval', version: 1 }));
    const res = await request(app).post(`/api/v1/org-assessments/${A}/approve`).set(headers);
    expect(res.status).toBe(200);
    const saved = prisma.orgAssessmentVersion.create.mock.calls[0][0].data;
    expect(saved).toMatchObject({
      assessmentId: A,
      version: 2,
      approvedById: ME,
      approvedByName: 'Ada Bello',
    });
    expect(saved.snapshot.questions[0].options[0]).toEqual({
      id: 'o1',
      text: 'Agree new dates',
      isCorrect: true,
    });
    expect(prisma.orgAssessment.update.mock.calls[0][0].data).toEqual({ version: 2, approvedPassMark: 70 });
  });

  it('saves nothing when the assessment is returned', async () => {
    const headers = signIn();
    prisma.orgAssessment.findFirst.mockResolvedValue(assessment({ status: 'awaiting_approval' }));
    await request(app).post(`/api/v1/org-assessments/${A}/return`).set(headers).send({ note: 'Fix Q1' });
    expect(prisma.orgAssessmentVersion.create).not.toHaveBeenCalled();
  });

  it('revises an approved assessment, first keeping an older one as version 1', async () => {
    const headers = signIn();
    prisma.orgAssessment.findFirst.mockResolvedValue(assessment());
    const res = await request(app).post(`/api/v1/org-assessments/${A}/revise`).set(headers);
    expect(res.status).toBe(200);
    expect(prisma.orgAssessmentVersion.create.mock.calls[0][0].data.version).toBe(1);
    // Everyone already given it keeps version 1.
    expect(prisma.candidateAssessment.updateMany).toHaveBeenCalledWith({
      where: { assessmentId: A, assessmentVersion: null },
      data: { assessmentVersion: 1 },
    });
    expect(prisma.talentAssessment.updateMany).toHaveBeenCalledWith({
      where: { orgAssessmentId: A, orgAssessmentVersion: null },
      data: { orgAssessmentVersion: 1 },
    });
    expect(prisma.orgAssessment.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: A, status: { in: ['approved'] } },
      data: { status: 'draft' },
    });
  });

  it('does not save again when revising an assessment that already has versions', async () => {
    const headers = signIn();
    prisma.orgAssessment.findFirst.mockResolvedValue(assessment({ version: 3 }));
    await request(app).post(`/api/v1/org-assessments/${A}/revise`).set(headers);
    expect(prisma.orgAssessmentVersion.create).not.toHaveBeenCalled();
    expect(prisma.candidateAssessment.updateMany).not.toHaveBeenCalled();
  });

  it('only revises approved assessments', async () => {
    const headers = signIn();
    prisma.orgAssessment.findFirst.mockResolvedValue(assessment({ status: 'draft' }));
    const res = await request(app).post(`/api/v1/org-assessments/${A}/revise`).set(headers);
    expect(res.status).toBe(409);
  });

  it('discards a revision, putting back the approved version with the same question ids', async () => {
    const headers = signIn();
    prisma.orgAssessment.findFirst.mockResolvedValue(
      assessment({ status: 'returned', version: 2, name: 'Screening v3' }),
    );
    prisma.orgAssessmentVersion.findUnique.mockResolvedValue({
      snapshot: {
        ...snapshot,
        assessmentType: 'TECHNICAL',
        roleFamily: 'ENGINEERING',
        targetProficiency: 'PROFICIENT',
        competencies: ['Planning'],
        questions: [{ ...question, origin: { kind: 'template', source: 'Core Q01' } }],
      },
    });
    const res = await request(app).post(`/api/v1/org-assessments/${A}/discard-revision`).set(headers);
    expect(res.status).toBe(200);
    expect(prisma.orgAssessmentVersion.findUnique.mock.calls[0][0].where).toEqual({
      assessmentId_version: { assessmentId: A, version: 2 },
    });
    const restored = prisma.orgAssessment.updateMany.mock.calls[0][0];
    expect(restored.where).toEqual({ id: A, status: 'returned', version: 2 });
    expect(restored.data).toMatchObject({
      name: 'Screening',
      passMark: 70,
      status: 'approved',
      returnNote: null,
    });
    expect(prisma.orgAssessmentQuestion.deleteMany).toHaveBeenCalledWith({ where: { assessmentId: A } });
    expect(prisma.orgAssessmentQuestion.createMany.mock.calls[0][0].data).toEqual([
      {
        id: Q,
        assessmentId: A,
        position: 0,
        title: 'Deadlines',
        text: 'Two clients need proposals by Friday. What do you do first?',
        responseType: 'MULTIPLE_CHOICE',
        competency: 'Planning',
        difficulty: 'BASIC',
        rubric: '',
        scenarioId: null,
        origin: { kind: 'template', source: 'Core Q01' },
      },
    ]);
    expect(prisma.orgAssessmentOption.createMany.mock.calls[0][0].data).toEqual([
      { id: 'o1', questionId: Q, position: 0, text: 'Agree new dates', isCorrect: true },
      { id: 'o2', questionId: Q, position: 1, text: 'Work the weekend', isCorrect: false },
    ]);
    // Nothing new is saved as a version.
    expect(prisma.orgAssessmentVersion.create).not.toHaveBeenCalled();
  });

  it('discards only a revision that is not in review', async () => {
    const headers = signIn();
    const url = `/api/v1/org-assessments/${A}/discard-revision`;
    prisma.orgAssessment.findFirst.mockResolvedValue(assessment({ status: 'draft', version: 0 }));
    const first = await request(app).post(url).set(headers);
    expect(first.status).toBe(409);
    expect(first.body.error.code).toBe('NOT_A_REVISION');
    prisma.orgAssessment.findFirst.mockResolvedValue(assessment({ status: 'approved', version: 2 }));
    expect((await request(app).post(url).set(headers)).body.error.code).toBe('NOT_A_REVISION');
    prisma.orgAssessment.findFirst.mockResolvedValue(assessment({ status: 'awaiting_approval', version: 2 }));
    expect((await request(app).post(url).set(headers)).body.error.code).toBe('IN_REVIEW');
    expect(prisma.orgAssessmentQuestion.deleteMany).not.toHaveBeenCalled();
  });

  it('changes nothing when someone else changed the revision first', async () => {
    const headers = signIn();
    prisma.orgAssessment.findFirst.mockResolvedValue(assessment({ status: 'draft', version: 1 }));
    prisma.orgAssessmentVersion.findUnique.mockResolvedValue({ snapshot });
    prisma.orgAssessment.updateMany.mockResolvedValue({ count: 0 });
    const res = await request(app).post(`/api/v1/org-assessments/${A}/discard-revision`).set(headers);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CHANGED');
    expect(prisma.orgAssessmentQuestion.deleteMany).not.toHaveBeenCalled();
  });

  it('needs recruitment.manage', async () => {
    const headers = signIn(['recruitment.view']);
    prisma.orgAssessment.findFirst.mockResolvedValue(assessment({ status: 'draft', version: 1 }));
    const res = await request(app).post(`/api/v1/org-assessments/${A}/discard-revision`).set(headers);
    expect(res.status).toBe(403);
  });

  it('lists the versions, newest first', async () => {
    const headers = signIn(['recruitment.view']);
    prisma.orgAssessment.findFirst.mockResolvedValue(assessment({ status: 'draft', version: 2 }));
    prisma.orgAssessmentVersion.findMany.mockResolvedValue([
      { version: 2, snapshot, approvedById: ME, approvedByName: 'Ada Bello', approvedAt: WHEN },
      { version: 1, snapshot, approvedById: null, approvedByName: '', approvedAt: WHEN },
    ]);
    const res = await request(app).get(`/api/v1/org-assessments/${A}/versions`).set(headers);
    expect(res.status).toBe(200);
    expect(res.body.versions).toEqual([
      {
        version: 2,
        current: true,
        name: 'Screening',
        passMark: 70,
        questionCount: 1,
        approvedBy: { id: ME, name: 'Ada Bello' },
        approvedAt: WHEN.toISOString(),
      },
      {
        version: 1,
        current: false,
        name: 'Screening',
        passMark: 70,
        questionCount: 1,
        approvedBy: null,
        approvedAt: WHEN.toISOString(),
      },
    ]);
  });

  it('gives one version in full', async () => {
    const headers = signIn(['recruitment.view']);
    prisma.orgAssessment.findFirst.mockResolvedValue(assessment({ version: 1 }));
    prisma.orgAssessmentVersion.findUnique.mockResolvedValue({
      version: 1,
      snapshot,
      approvedById: ME,
      approvedByName: 'Ada Bello',
      approvedAt: WHEN,
    });
    const res = await request(app).get(`/api/v1/org-assessments/${A}/versions/1`).set(headers);
    expect(res.status).toBe(200);
    expect(res.body.version).toMatchObject({ version: 1, current: true, name: 'Screening', passMark: 70 });
    expect(res.body.version.questions[0]).toMatchObject({ code: 'Q01', title: 'Deadlines' });
    prisma.orgAssessmentVersion.findUnique.mockResolvedValue(null);
    const missing = await request(app).get(`/api/v1/org-assessments/${A}/versions/9`).set(headers);
    expect(missing.status).toBe(404);
  });

  it('will not delete a revision that has approved versions', async () => {
    const headers = signIn();
    prisma.orgAssessment.findFirst.mockResolvedValue(assessment({ status: 'draft', version: 1 }));
    const res = await request(app).delete(`/api/v1/org-assessments/${A}`).set(headers);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('HAS_VERSIONS');
    expect(prisma.orgAssessment.delete).not.toHaveBeenCalled();
  });

  it('shows a candidate the version they were given, not the revision', async () => {
    prisma.candidateAssessment.findUnique.mockResolvedValue({
      id: 'c1',
      assessmentId: A,
      assessmentVersion: 1,
      startedAt: new Date(),
      submittedAt: null,
      expiresAt: new Date(Date.now() + 86400000),
      assessment: { id: A, name: 'Screening (revised)', purpose: '', durationMinutes: 45 },
      application: {
        fullName: 'Casey Candidate',
        vacancy: { title: 'Engineer', organisation: { name: 'Acme' } },
      },
    });
    prisma.orgAssessmentVersion.findUnique.mockResolvedValue({ snapshot });
    const res = await request(app).get(`/api/v1/public/assessments/${'x'.repeat(43)}`);
    expect(res.status).toBe(200);
    expect(res.body.assessment).toMatchObject({ name: 'Screening', durationMinutes: 20 });
    expect(res.body.questions).toEqual([
      {
        id: Q,
        number: 1,
        title: 'Deadlines',
        text: question.text,
        responseType: 'MULTIPLE_CHOICE',
        options: [
          { id: 'o1', text: 'Agree new dates' },
          { id: 'o2', text: 'Work the weekend' },
        ],
      },
    ]);
    expect(prisma.orgAssessmentQuestion.findMany).not.toHaveBeenCalled();
  });

  it('keeps giving an assessment while it is being revised, but not once retired', () => {
    expect(usable({ status: 'approved', version: 0 })).toBe(true);
    expect(usable({ status: 'draft', version: 2 })).toBe(true);
    expect(usable({ status: 'awaiting_approval', version: 1 })).toBe(true);
    expect(usable({ status: 'draft', version: 0 })).toBe(false);
    expect(usable({ status: 'retired', version: 2 })).toBe(false);
  });

  it("judges outcomes against the approved pass mark, not a revision's", () => {
    const revising = { passMark: 90, version: 2, approvedPassMark: 60 };
    expect(passMarkOf(revising)).toBe(60);
    expect(passMarkOf({ passMark: 70, version: 0, approvedPassMark: null })).toBe(70);
    const application = {
      status: 'assessment',
      assessmentScore: 70,
      referredAt: null,
      hiringDecisions: [],
      vacancy: { assessment: revising },
    };
    expect(outcomeOf(application)).toBe('qualified');
  });
});

describe('withdrawing an assessment from review', () => {
  it('lets the submitter take it back to draft, and tells the approvers', async () => {
    const headers = signIn(['recruitment.manage']);
    prisma.orgAssessment.findFirst.mockResolvedValue(
      assessment({ status: 'awaiting_approval', submittedById: ME }),
    );
    prisma.user.findMany.mockResolvedValue([{ id: AUTHOR }]);
    const res = await request(app).post(`/api/v1/org-assessments/${A}/withdraw`).set(headers);
    expect(res.status).toBe(200);
    expect(prisma.orgAssessment.updateMany.mock.calls[0][0]).toEqual({
      where: { id: A, status: { in: ['awaiting_approval'] } },
      data: { status: 'draft', submittedAt: null, submittedById: null },
    });
    expect(prisma.notification.createMany.mock.calls[0][0].data[0]).toMatchObject({
      userId: AUTHOR,
      kind: 'recruitment_assessment_withdrawn',
    });
  });

  it('is only for the person who submitted it', async () => {
    const headers = signIn(['recruitment.manage']);
    prisma.orgAssessment.findFirst.mockResolvedValue(
      assessment({ status: 'awaiting_approval', submittedById: AUTHOR }),
    );
    const res = await request(app).post(`/api/v1/org-assessments/${A}/withdraw`).set(headers);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('NOT_SUBMITTER');
    expect(prisma.orgAssessment.updateMany).not.toHaveBeenCalled();
  });

  it('only works while it is awaiting approval', async () => {
    const headers = signIn(['recruitment.manage']);
    prisma.orgAssessment.findFirst.mockResolvedValue(assessment({ status: 'approved', submittedById: ME }));
    const res = await request(app).post(`/api/v1/org-assessments/${A}/withdraw`).set(headers);
    expect(res.status).toBe(409);
  });
});

describe('reviewing questions one by one', () => {
  const review = (body, headers = signIn()) =>
    request(app).post(`/api/v1/org-assessments/${A}/questions/${Q}/review`).set(headers).send(body);

  beforeEach(() => {
    prisma.orgAssessment.findFirst.mockResolvedValue(assessment({ status: 'awaiting_approval' }));
    prisma.orgAssessmentQuestion.findFirst.mockResolvedValue(question);
  });

  it("records an approver's decision on one question", async () => {
    prisma.orgAssessmentQuestion.findMany.mockResolvedValue([
      {
        ...question,
        reviewDecision: 'returned',
        reviewComment: 'Option 2 is also right',
        reviewedById: ME,
        reviewedByName: 'Ada Bello',
        reviewedAt: WHEN,
      },
    ]);
    const res = await review({ decision: 'returned', comment: 'Option 2 is also right' });
    expect(res.status).toBe(200);
    expect(prisma.orgAssessmentQuestion.update.mock.calls[0][0]).toMatchObject({
      where: { id: Q },
      data: { reviewDecision: 'returned', reviewComment: 'Option 2 is also right', reviewedById: ME },
    });
    expect(res.body.question.review).toEqual({
      decision: 'returned',
      comment: 'Option 2 is also right',
      reviewer: { id: ME, name: 'Ada Bello' },
      at: WHEN.toISOString(),
    });
  });

  it('needs a comment to return or reject a question', async () => {
    const res = await review({ decision: 'rejected' });
    expect(res.status).toBe(400);
    expect(prisma.orgAssessmentQuestion.update).not.toHaveBeenCalled();
  });

  it('is for approvers, and not on their own submission', async () => {
    expect((await review({ decision: 'approved' }, signIn(['recruitment.manage']))).status).toBe(403);
    prisma.orgAssessment.findFirst.mockResolvedValue(
      assessment({ status: 'awaiting_approval', submittedById: ME }),
    );
    const own = await review({ decision: 'approved' });
    expect(own.body.error.code).toBe('OWN_SUBMISSION');
  });

  it('only happens while the assessment awaits approval', async () => {
    prisma.orgAssessment.findFirst.mockResolvedValue(assessment({ status: 'draft' }));
    expect((await review({ decision: 'approved' })).status).toBe(409);
  });

  it('blocks approval while a question is returned or rejected', async () => {
    prisma.orgAssessmentQuestion.count.mockResolvedValue(1);
    const res = await request(app).post(`/api/v1/org-assessments/${A}/approve`).set(signIn());
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('QUESTIONS_NOT_APPROVED');
    expect(prisma.orgAssessment.updateMany).not.toHaveBeenCalled();
  });

  it('clears the decision when the question is changed', async () => {
    prisma.orgAssessment.findFirst.mockResolvedValue(assessment({ status: 'returned' }));
    prisma.orgAssessmentOption.count.mockResolvedValue(2);
    const res = await request(app)
      .patch(`/api/v1/org-assessments/${A}/questions/${Q}`)
      .set(signIn())
      .send({ text: 'Two clients both need proposals by Friday. What do you do first?' });
    expect(res.status).toBe(200);
    expect(prisma.orgAssessmentQuestion.update.mock.calls[0][0].data).toMatchObject({
      reviewDecision: null,
      reviewComment: null,
      reviewedAt: null,
    });
  });
});
