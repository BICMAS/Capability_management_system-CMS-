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
  assessment: { name: 'Screening', durationMinutes: 20 },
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
  prisma.candidateAssessment.findMany.mockResolvedValue([]);
  prisma.candidateInterview.findMany.mockResolvedValue([]);
  prisma.organisation.findUnique.mockResolvedValue({ name: 'Acme' });
  prisma.candidateEmail.create.mockResolvedValue({});
  prisma.candidateAssessment.updateMany.mockResolvedValue({ count: 1 });
});

describe('resending an assessment link', () => {
  it('emails a new link that replaces the old one and keeps the attempt', async () => {
    const headers = signIn();
    prisma.candidateAssessment.findFirst.mockResolvedValue(open());
    const res = await request(app)
      .post(`/api/v1/applications/${APP}/assessments/${CA}/resend`)
      .set(headers)
      .send({ expiresInDays: 3 });
    expect(res.status).toBe(200);
    expect(res.body.link).toMatch(/\/candidate\/assessment\?token=/);
    const update = prisma.candidateAssessment.updateMany.mock.calls[0][0];
    expect(update.where).toEqual({ id: CA, submittedAt: null });
    // Only the link and its expiry change; the answers and start time stay.
    expect(Object.keys(update.data).sort()).toEqual(['expiresAt', 'tokenHash']);
    const days = (update.data.expiresAt.getTime() - Date.now()) / 86400000;
    expect(days).toBeGreaterThan(2.99);
    expect(days).toBeLessThanOrEqual(3);
    expect(prisma.applicationNote.create.mock.calls[0][0].data.text).toBe(
      'Sent a new link to the assessment "Screening"',
    );
    await vi.waitFor(() =>
      expect(prisma.candidateEmail.create.mock.calls[0][0].data).toMatchObject({
        to: 'casey@example.test',
        kind: 'assessment_invite',
        applicationId: APP,
      }),
    );
  });

  it('refuses once the candidate has submitted', async () => {
    const headers = signIn();
    prisma.candidateAssessment.findFirst.mockResolvedValue(open({ submittedAt: WHEN }));
    const res = await request(app)
      .post(`/api/v1/applications/${APP}/assessments/${CA}/resend`)
      .set(headers)
      .send({});
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ALREADY_SUBMITTED');
    expect(prisma.candidateAssessment.updateMany).not.toHaveBeenCalled();
  });

  it('refuses if the candidate submits in the meantime', async () => {
    const headers = signIn();
    prisma.candidateAssessment.findFirst.mockResolvedValue(open());
    prisma.candidateAssessment.updateMany.mockResolvedValue({ count: 0 });
    const res = await request(app)
      .post(`/api/v1/applications/${APP}/assessments/${CA}/resend`)
      .set(headers)
      .send({});
    expect(res.status).toBe(409);
    expect(prisma.candidateEmail.create).not.toHaveBeenCalled();
  });

  it("does not resend another application's assessment", async () => {
    const headers = signIn();
    prisma.candidateAssessment.findFirst.mockResolvedValue(null);
    const res = await request(app)
      .post(`/api/v1/applications/${APP}/assessments/${CA}/resend`)
      .set(headers)
      .send({});
    expect(res.status).toBe(404);
    expect(prisma.candidateAssessment.findFirst.mock.calls[0][0].where).toEqual({
      id: CA,
      applicationId: APP,
    });
  });

  it('needs recruitment.manage', async () => {
    const headers = signIn(['recruitment.view']);
    const res = await request(app)
      .post(`/api/v1/applications/${APP}/assessments/${CA}/resend`)
      .set(headers)
      .send({});
    expect(res.status).toBe(403);
    expect(prisma.candidateAssessment.updateMany).not.toHaveBeenCalled();
  });

  it('says which link is open when inviting again', async () => {
    const headers = signIn();
    prisma.vacancy.findUnique.mockResolvedValue({ assessmentId: ASSESSMENT });
    prisma.orgAssessment.findFirst.mockResolvedValue({
      id: ASSESSMENT,
      name: 'Screening',
      status: 'approved',
      version: 1,
      durationMinutes: 20,
    });
    prisma.candidateAssessment.findFirst.mockResolvedValue({ id: CA });
    const res = await request(app)
      .post(`/api/v1/applications/${APP}/assessment-invite`)
      .set(headers)
      .send({});
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ALREADY_INVITED');
    expect(res.body.error.details).toEqual({ candidateAssessmentId: CA });
  });
});
