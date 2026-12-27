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

const row = (o = {}) => ({
  id: APP,
  vacancyId: VAC,
  fullName: 'Casey Candidate',
  email: 'casey@example.test',
  phone: null,
  status: 'screening',
  assessmentScore: null,
  cvFileName: 'cv.pdf',
  cvBankEntryId: null,
  cvIssueNote: null,
  cvIssueAt: null,
  cvIssueById: null,
  cvIssueByName: null,
  consentAt: WHEN,
  createdAt: WHEN,
  updatedAt: WHEN,
  vacancy: { id: VAC, title: 'Engineer', hiringManagerUserId: null, createdById: HR, assessment: null },
  hiringDecisions: [],
  ...o,
});
const flagged = {
  cvIssueNote: 'Scanned image, no text',
  cvIssueAt: WHEN,
  cvIssueById: HR,
  cvIssueByName: 'Ada Bello',
};

beforeEach(() => {
  vi.resetAllMocks();
  prisma.application.findFirst.mockResolvedValue(row());
  prisma.application.findUnique.mockResolvedValue({ coverLetter: '' });
  prisma.applicationNote.findMany.mockResolvedValue([]);
  prisma.candidateAssessment.findMany.mockResolvedValue([]);
  prisma.candidateInterview.findMany.mockResolvedValue([]);
});

describe('flagging a problem reading the CV', () => {
  it('records the note and who flagged it', async () => {
    const headers = signIn();
    const res = await request(app)
      .put(`/api/v1/applications/${APP}/cv-issue`)
      .set(headers)
      .send({ note: ' Scanned image, no text ' });
    expect(res.status).toBe(200);
    const { data } = prisma.application.update.mock.calls[0][0];
    expect(data).toMatchObject({
      cvIssueNote: 'Scanned image, no text',
      cvIssueById: HR,
      cvIssueByName: 'Ada Bello',
    });
    expect(data.cvIssueAt).toBeInstanceOf(Date);
    expect(prisma.applicationNote.create.mock.calls[0][0].data.text).toBe(
      'Flagged a problem reading the CV: Scanned image, no text',
    );
  });

  it('shows the flag on the application', async () => {
    const headers = signIn(['recruitment.view']);
    prisma.application.findFirst.mockResolvedValue(row(flagged));
    const res = await request(app).get(`/api/v1/applications/${APP}`).set(headers);
    expect(res.body.application.cvIssue).toEqual({
      note: 'Scanned image, no text',
      by: { id: HR, name: 'Ada Bello' },
      at: WHEN.toISOString(),
    });
    prisma.application.findFirst.mockResolvedValue(row());
    const clean = await request(app).get(`/api/v1/applications/${APP}`).set(headers);
    expect(clean.body.application.cvIssue).toBeNull();
  });

  it('clears the flag, and does nothing when there is none', async () => {
    const headers = signIn();
    prisma.application.findFirst.mockResolvedValue(row(flagged));
    const res = await request(app).delete(`/api/v1/applications/${APP}/cv-issue`).set(headers);
    expect(res.status).toBe(200);
    expect(prisma.application.update.mock.calls[0][0].data).toEqual({
      cvIssueNote: null,
      cvIssueAt: null,
      cvIssueById: null,
      cvIssueByName: null,
    });
    expect(prisma.applicationNote.create.mock.calls[0][0].data.text).toBe(
      'Cleared the CV reading problem ("Scanned image, no text")',
    );
    prisma.application.findFirst.mockResolvedValue(row());
    prisma.application.update.mockClear();
    expect((await request(app).delete(`/api/v1/applications/${APP}/cv-issue`).set(headers)).status).toBe(200);
    expect(prisma.application.update).not.toHaveBeenCalled();
  });

  it('needs a note and recruitment.manage', async () => {
    const headers = signIn();
    expect(
      (await request(app).put(`/api/v1/applications/${APP}/cv-issue`).set(headers).send({ note: '' })).status,
    ).toBe(400);
    const viewer = signIn(['recruitment.view']);
    expect(
      (await request(app).put(`/api/v1/applications/${APP}/cv-issue`).set(viewer).send({ note: 'Garbled' }))
        .status,
    ).toBe(403);
    expect((await request(app).delete(`/api/v1/applications/${APP}/cv-issue`).set(viewer)).status).toBe(403);
    expect(prisma.application.update).not.toHaveBeenCalled();
  });
});
