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
    updateMany: vi.fn(),
    update: vi.fn(),
  });
  return {
    prisma: {
      user: model(),
      organisation: model(),
      application: model(),
      applicationNote: model(),
      candidateAssessment: model(),
      candidateInterview: model(),
      hiringDecision: model(),
      notification: model(),
      $disconnect: vi.fn(),
    },
  };
});
vi.mock('../src/lib/mailer.js', () => ({ sendMail: vi.fn() }));

const { prisma } = await import('../src/lib/prisma.js');
const { sendMail } = await import('../src/lib/mailer.js');
const { createApp } = await import('../src/app.js');
const { signAccessToken } = await import('../src/lib/jwt.js');
const app = createApp();

const ORG = '22222222-2222-4222-8222-222222222222';
const HM = '11111111-1111-4111-8111-111111111111';
const HR = '11111111-1111-4111-8111-111111111112';
const APP = '44444444-4444-4444-8444-444444444444';
const VAC = '33333333-3333-4333-8333-333333333333';
const WHEN = new Date('2026-12-20T09:00:00Z');

/** Signed in as the vacancy's Hiring Manager (a line manager, no recruitment permissions) by default. */
function signIn({ id = HM, permissions = [] } = {}) {
  prisma.user.findUnique.mockImplementation(async ({ where, select }) => {
    if (select?.firstName) return { firstName: 'Dana', lastName: 'Okafor' };
    return where.id === id
      ? {
          id,
          organisationId: ORG,
          isSuperAdmin: false,
          isActive: true,
          organisation: { isActive: true, features: ['talent_assessment'] },
          role: { isSystem: false, permissions },
        }
      : null;
  });
  return { Authorization: `Bearer ${signAccessToken({ id, organisationId: ORG })}` };
}

const decisionRow = (decision, o = {}) => ({
  id: `d-${decision}`,
  decision,
  note: '',
  fromOutcome: null,
  toOutcome: null,
  byUserId: HM,
  byName: 'Dana Okafor',
  createdAt: WHEN,
  ...o,
});

/** An application as BCMS reads it. Passed the assessment (80 against 70) unless told otherwise. */
function application(o = {}) {
  const row = {
    id: APP,
    vacancyId: VAC,
    fullName: 'Casey Candidate',
    email: 'casey@example.test',
    phone: null,
    status: 'interview',
    assessmentScore: 80,
    cvFileName: 'cv.pdf',
    cvBankEntryId: null,
    consentAt: WHEN,
    createdAt: WHEN,
    updatedAt: WHEN,
    vacancy: {
      id: VAC,
      title: 'Engineer',
      hiringManagerUserId: HM,
      createdById: HR,
      assessment: { passMark: 70 },
    },
    hiringDecisions: [],
    ...o,
  };
  prisma.application.findFirst.mockResolvedValue(row);
  prisma.application.findUnique.mockResolvedValue({ coverLetter: '' });
  return row;
}

const decide = (body, headers = signIn()) =>
  request(app).post(`/api/v1/applications/${APP}/hiring-decision`).set(headers).send(body);
const override = (body, headers = signIn()) =>
  request(app).post(`/api/v1/applications/${APP}/hiring-override`).set(headers).send(body);

beforeEach(() => {
  vi.resetAllMocks();
  sendMail.mockResolvedValue(undefined);
  prisma.organisation.findUnique.mockResolvedValue({ name: 'Acme' });
  prisma.applicationNote.findMany.mockResolvedValue([]);
  prisma.candidateAssessment.findMany.mockResolvedValue([]);
  prisma.candidateInterview.findMany.mockResolvedValue([]);
  prisma.candidateAssessment.updateMany.mockResolvedValue({ count: 0 });
  prisma.candidateInterview.updateMany.mockResolvedValue({ count: 0 });
  prisma.notification.createMany.mockResolvedValue({ count: 1 });
  prisma.hiringDecision.create.mockResolvedValue({});
});

describe('POST /applications/:id/hiring-decision', () => {
  it('lets the Hiring Manager select a qualified candidate, and emails them', async () => {
    application();
    const res = await decide({ decision: 'selected', note: 'Strong on incident handling' });

    expect(res.status).toBe(200);
    expect(prisma.hiringDecision.create).toHaveBeenCalledWith({
      data: {
        applicationId: APP,
        byUserId: HM,
        byName: 'Dana Okafor',
        decision: 'selected',
        note: 'Strong on incident handling',
      },
    });
    // The status stays: HR arranges the interview.
    expect(prisma.application.updateMany).not.toHaveBeenCalled();
    expect(prisma.notification.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          userId: HR,
          kind: 'hiring_decision',
          title: 'Casey Candidate was selected for a physical interview for Engineer',
        }),
      ],
    });
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ to: 'casey@example.test' }));
    expect(sendMail.mock.calls[0][0].subject).toBe('Next step: interview for Engineer');
    expect(res.body.application).toMatchObject({ id: APP, outcome: 'qualified' });
  });

  it("is only for the vacancy's Hiring Manager, not HR", async () => {
    application();
    const res = await decide(
      { decision: 'selected' },
      signIn({ id: HR, permissions: ['recruitment.manage'] }),
    );
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('NOT_HIRING_MANAGER');
    expect(prisma.hiringDecision.create).not.toHaveBeenCalled();
  });

  it('will not select a candidate below the pass mark until the outcome is overridden', async () => {
    application({ assessmentScore: 50 });
    const res = await decide({ decision: 'selected' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('NOT_QUALIFIED');

    application({
      assessmentScore: 50,
      hiringDecisions: [decisionRow('override', { fromOutcome: 'not_progressed', toOutcome: 'qualified' })],
    });
    expect((await decide({ decision: 'selected' })).status).toBe(200);
  });

  it('waits until the candidate has finished the stages', async () => {
    application({ status: 'assessment', assessmentScore: null });
    const res = await decide({ decision: 'hold', note: 'Waiting on references' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('NOT_READY');
  });

  it('needs a reason to hold or not progress, and holding changes nothing else', async () => {
    application();
    expect((await decide({ decision: 'hold' })).status).toBe(400);
    expect((await decide({ decision: 'not_progressed', note: '  ' })).status).toBe(400);

    const res = await decide({ decision: 'hold', note: 'Waiting on references' });
    expect(res.status).toBe(200);
    expect(prisma.application.updateMany).not.toHaveBeenCalled();
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('rejects the application when not progressed, closing its open links', async () => {
    application();
    prisma.application.updateMany.mockResolvedValue({ count: 1 });
    const res = await decide({
      decision: 'not_progressed',
      note: 'Not enough cloud experience',
      notifyCandidate: false,
    });

    expect(res.status).toBe(200);
    expect(prisma.application.updateMany).toHaveBeenCalledWith({
      where: { id: APP, status: { in: ['new', 'screening', 'assessment', 'interview', 'offer'] } },
      data: { status: 'rejected' },
    });
    expect(prisma.candidateAssessment.updateMany).toHaveBeenCalled();
    expect(prisma.candidateInterview.updateMany).toHaveBeenCalled();
    expect(prisma.hiringDecision.create.mock.calls[0][0].data).toMatchObject({ decision: 'not_progressed' });
    expect(sendMail).not.toHaveBeenCalled(); // notifyCandidate: false
  });

  it('refuses closed applications', async () => {
    application({ status: 'hired' });
    const res = await decide({ decision: 'hold', note: 'Already hired' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('APPLICATION_CLOSED');
  });
});

describe('POST /applications/:id/hiring-override', () => {
  it('records the outcome before and after, with the reason', async () => {
    application({ assessmentScore: 50 });
    const res = await override({
      to: 'qualified',
      reason: 'Scored low on one question that was badly worded',
    });

    expect(res.status).toBe(200);
    expect(prisma.hiringDecision.create.mock.calls[0][0].data).toMatchObject({
      decision: 'override',
      note: 'Scored low on one question that was badly worded',
      fromOutcome: 'not_progressed',
      toOutcome: 'qualified',
    });
    expect(prisma.application.updateMany).not.toHaveBeenCalled();
  });

  it('needs a clear reason and a different outcome', async () => {
    application();
    expect((await override({ to: 'not_progressed', reason: 'too short' })).status).toBe(400);
    const same = await override({ to: 'qualified', reason: 'They are already qualified anyway' });
    expect(same.status).toBe(409);
    expect(same.body.error.code).toBe('SAME_OUTCOME');
  });
});

describe('reading applications', () => {
  it('gives each application its outcome, latest decision and decision history', async () => {
    const row = application({
      assessmentScore: 50,
      hiringDecisions: [
        decisionRow('override', {
          fromOutcome: 'not_progressed',
          toOutcome: 'qualified',
          note: 'Badly worded question',
        }),
        decisionRow('hold', { id: 'd-2', note: 'Waiting on references' }),
      ],
    });
    const headers = signIn();
    prisma.application.count.mockResolvedValue(1);
    prisma.application.findMany.mockResolvedValue([row]);

    const list = await request(app).get('/api/v1/applications').set(headers);
    expect(list.body.applications[0]).toMatchObject({
      outcome: 'qualified',
      hiringDecision: { id: 'd-2', decision: 'hold', note: 'Waiting on references', override: null },
    });

    const one = await request(app).get(`/api/v1/applications/${APP}`).set(headers);
    expect(one.body.application.hiringDecisions).toEqual([
      {
        id: 'd-override',
        decision: 'override',
        note: 'Badly worded question',
        override: { from: 'not_progressed', to: 'qualified' },
        by: { id: HM, name: 'Dana Okafor' },
        at: WHEN.toISOString(),
      },
      {
        id: 'd-2',
        decision: 'hold',
        note: 'Waiting on references',
        override: null,
        by: { id: HM, name: 'Dana Okafor' },
        at: WHEN.toISOString(),
      },
    ]);
  });

  it('works out the outcome from the stage when there is no assessment score', async () => {
    application({ status: 'offer', assessmentScore: null });
    prisma.application.findMany.mockResolvedValue([
      application({ status: 'offer', assessmentScore: null }),
      { ...application({ status: 'screening', assessmentScore: null }), id: 'b' },
      { ...application({ status: 'withdrawn', assessmentScore: null }), id: 'c' },
    ]);
    prisma.application.count.mockResolvedValue(3);
    const res = await request(app).get('/api/v1/applications').set(signIn());
    expect(res.body.applications.map((a) => a.outcome)).toEqual(['qualified', 'pending', 'not_progressed']);
  });
});

describe('POST /applications/:id/refer (human review)', () => {
  const asHr = () => signIn({ id: HR, permissions: ['recruitment.view', 'recruitment.manage'] });
  const refer = (body, headers = asHr()) =>
    request(app).post(`/api/v1/applications/${APP}/refer`).set(headers).send(body);
  const reason = 'Strong references; the test was taken on a phone.';

  it('sends a candidate below the pass mark to the Hiring Manager, who is notified', async () => {
    const headers = asHr();
    application({ status: 'assessment', assessmentScore: 50 });
    prisma.application.update.mockResolvedValue({});
    const res = await refer({ reason }, headers);

    expect(res.status).toBe(200);
    expect(prisma.application.update).toHaveBeenCalledWith({
      where: { id: APP },
      data: {
        referredAt: expect.any(Date),
        referralReason: reason,
        referredById: HR,
        referredByName: 'Dana Okafor',
      },
    });
    expect(prisma.notification.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          userId: HM,
          kind: 'hiring_review',
          link: `/manager/recruitment/${VAC}/${APP}`,
        }),
      ],
    });
  });

  it('refers only open candidates below the pass mark, once, and only for HR', async () => {
    application({ status: 'assessment', assessmentScore: 80 });
    expect((await refer({ reason })).body.error.code).toBe('NOT_BELOW_PASS_MARK');

    application({ status: 'assessment', assessmentScore: 50, referredAt: WHEN });
    expect((await refer({ reason })).body.error.code).toBe('ALREADY_REFERRED');

    application({ status: 'rejected', assessmentScore: 50 });
    expect((await refer({ reason })).body.error.code).toBe('APPLICATION_CLOSED');

    application({ status: 'assessment', assessmentScore: 50 });
    expect((await refer({ reason }, signIn())).status).toBe(403);
    expect((await refer({ reason: 'short' })).status).toBe(400);
    expect(prisma.application.update).not.toHaveBeenCalled();
  });

  it('shows human_review with the referral until the Hiring Manager overrides it', async () => {
    const referred = {
      status: 'assessment',
      assessmentScore: 50,
      referredAt: WHEN,
      referralReason: reason,
      referredById: HR,
      referredByName: 'Priya Shah',
    };
    application(referred);
    let res = await request(app).get(`/api/v1/applications/${APP}`).set(signIn());
    expect(res.body.application).toMatchObject({
      outcome: 'human_review',
      referral: { reason, by: { id: HR, name: 'Priya Shah' }, at: WHEN.toISOString() },
    });

    // The Hiring Manager overrides from human review.
    const later = new Date(WHEN.getTime() + 60_000);
    await override({ to: 'qualified', reason: 'References outweigh the score.' });
    expect(prisma.hiringDecision.create.mock.calls[0][0].data).toMatchObject({
      fromOutcome: 'human_review',
      toOutcome: 'qualified',
    });
    application({
      ...referred,
      hiringDecisions: [
        decisionRow('override', { fromOutcome: 'human_review', toOutcome: 'qualified', createdAt: later }),
      ],
    });
    res = await request(app).get(`/api/v1/applications/${APP}`).set(signIn());
    expect(res.body.application.outcome).toBe('qualified');
  });
});
