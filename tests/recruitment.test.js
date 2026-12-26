import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

vi.mock('../src/lib/prisma.js', () => {
  const model = () => ({
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    count: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    deleteMany: vi.fn(),
    groupBy: vi.fn(),
  });
  return {
    prisma: {
      user: model(),
      organisation: model(),
      vacancy: model(),
      application: model(),
      orgAssessment: model(),
      orgAssessmentQuestion: model(),
      candidateAssessment: model(),
      cvBankEntry: model(),
      notification: model(),
      $disconnect: vi.fn(),
    },
  };
});

const { prisma } = await import('../src/lib/prisma.js');
const { createApp } = await import('../src/app.js');
const { signAccessToken } = await import('../src/lib/jwt.js');
const { hashOf } = await import('../src/modules/recruitment/common.js');
const { purgeExpired } = await import('../src/modules/recruitment/cvBank.service.js');
const app = createApp();

const ORG = '22222222-2222-4222-8222-222222222222';
const USER = '11111111-1111-4111-8111-111111111111';
const VAC = '33333333-3333-4333-8333-333333333333';
const org = (features = ['talent_assessment']) => ({
  id: ORG,
  slug: 'acme',
  name: 'Acme',
  status: 'ACTIVE',
  features,
  logoMimeType: null,
  updatedAt: new Date(),
  primaryColour: null,
  accentColour: null,
});
const signIn = (permissions, features = ['talent_assessment']) => {
  prisma.user.findUnique.mockResolvedValue({
    id: USER,
    organisationId: ORG,
    isSuperAdmin: false,
    isActive: true,
    organisation: { isActive: true, features },
    role: { isSystem: false, permissions },
  });
  return { Authorization: `Bearer ${signAccessToken({ id: USER, organisationId: ORG })}` };
};

beforeEach(() => vi.resetAllMocks());

describe('public careers pages', () => {
  it('hides the careers page when Talent Assessment is off', async () => {
    prisma.organisation.findUnique.mockResolvedValue(org([]));
    const res = await request(app).get('/api/v1/public/careers/acme');
    expect(res.status).toBe(404);
  });

  it('requires consent and a CV to apply', async () => {
    prisma.organisation.findUnique.mockResolvedValue(org());
    const noConsent = await request(app)
      .post(`/api/v1/public/careers/acme/vacancies/${VAC}/apply`)
      .field('fullName', 'Casey Candidate')
      .field('email', 'casey@example.test')
      .field('consent', 'false');
    expect(noConsent.status).toBe(400);
    prisma.vacancy.findFirst.mockResolvedValue({ id: VAC, title: 'Engineer' });
    const noCv = await request(app)
      .post(`/api/v1/public/careers/acme/vacancies/${VAC}/apply`)
      .field('fullName', 'Casey Candidate')
      .field('email', 'casey@example.test')
      .field('consent', 'true');
    expect(noCv.status).toBe(400);
    expect(prisma.application.create).not.toHaveBeenCalled();
  });

  it('never sends the correct answers to a candidate', async () => {
    const token = 'x'.repeat(43);
    prisma.candidateAssessment.findUnique.mockResolvedValue({
      id: 'c1',
      assessmentId: 'a1',
      startedAt: new Date(),
      submittedAt: null,
      expiresAt: new Date(Date.now() + 86400000),
      assessment: { id: 'a1', name: 'Screening', purpose: '', durationMinutes: 20 },
      application: {
        fullName: 'Casey Candidate',
        vacancy: { title: 'Engineer', organisation: { name: 'Acme' } },
      },
    });
    prisma.orgAssessment.findUnique.mockResolvedValue({ name: 'Screening', durationMinutes: 20 });
    prisma.orgAssessmentQuestion.findMany.mockResolvedValue([
      {
        id: 'q1',
        title: 'T',
        text: 'Text',
        responseType: 'MULTIPLE_CHOICE',
        options: [{ id: 'o1', text: 'A', isCorrect: true }],
      },
    ]);
    const res = await request(app).get(`/api/v1/public/assessments/${token}`);
    expect(res.status).toBe(200);
    expect(prisma.candidateAssessment.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tokenHash: hashOf(token) } }),
    );
    expect(res.body.questions[0].options).toEqual([{ id: 'o1', text: 'A' }]);
    expect(JSON.stringify(res.body)).not.toContain('isCorrect');
  });
});

describe('recruitment permissions', () => {
  it('needs the Talent Assessment feature', async () => {
    const res = await request(app)
      .get('/api/v1/vacancies')
      .set(signIn(['recruitment.view'], []));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FEATURE_NOT_ENABLED');
  });

  it('shows hiring managers only their own vacancies', async () => {
    prisma.vacancy.count.mockResolvedValue(0);
    prisma.vacancy.findMany.mockResolvedValue([]);
    prisma.vacancy.groupBy.mockResolvedValue([]);
    prisma.application.groupBy.mockResolvedValue([]);
    prisma.user.findMany.mockResolvedValue([]);
    const res = await request(app).get('/api/v1/vacancies').set(signIn([]));
    expect(res.status).toBe(200);
    expect(prisma.vacancy.findMany.mock.calls[0][0].where).toMatchObject({
      organisationId: ORG,
      hiringManagerUserId: USER,
    });
  });

  it('stops creating vacancies without recruitment.manage', async () => {
    const res = await request(app)
      .post('/api/v1/vacancies')
      .set(signIn(['recruitment.view']))
      .send({ title: 'Engineer' });
    expect(res.status).toBe(403);
    expect(prisma.vacancy.create).not.toHaveBeenCalled();
  });
});

describe('closing a vacancy', () => {
  const vacancyRow = (o = {}) => ({
    id: VAC,
    organisationId: ORG,
    title: 'Engineer',
    status: 'published',
    closingDate: null,
    openings: 1,
    hiringManagerUserId: null,
    createdById: USER,
    jobRole: null,
    department: null,
    assessment: null,
    organisation: { slug: 'acme' },
    publishedAt: new Date(),
    closedAt: null,
    closeReason: null,
    ...o,
  });

  beforeEach(() => {
    prisma.vacancy.updateMany.mockResolvedValue({ count: 1 });
    prisma.application.groupBy.mockResolvedValue([]);
    prisma.user.findMany.mockResolvedValue([]);
  });

  it('keeps the reason given and shows it on the vacancy', async () => {
    const headers = signIn(['recruitment.manage']);
    prisma.vacancy.findFirst
      .mockResolvedValueOnce(vacancyRow())
      .mockResolvedValue(
        vacancyRow({ status: 'closed', closedAt: new Date(), closeReason: 'Filled internally' }),
      );
    const res = await request(app)
      .post(`/api/v1/vacancies/${VAC}/close`)
      .set(headers)
      .send({ reason: ' Filled internally ' });
    expect(res.status).toBe(200);
    expect(prisma.vacancy.updateMany.mock.calls[0][0].data).toMatchObject({
      status: 'closed',
      closeReason: 'Filled internally',
    });
    expect(res.body.vacancy.closeReason).toBe('Filled internally');
  });

  it('still closes without a reason', async () => {
    const headers = signIn(['recruitment.manage']);
    prisma.vacancy.findFirst.mockResolvedValue(vacancyRow());
    const res = await request(app).post(`/api/v1/vacancies/${VAC}/close`).set(headers);
    expect(res.status).toBe(200);
    expect(prisma.vacancy.updateMany.mock.calls[0][0].data).toMatchObject({
      status: 'closed',
      closeReason: null,
    });
  });
});

describe('CV bank', () => {
  it('deletes entries whose consent has expired', async () => {
    prisma.cvBankEntry.deleteMany.mockResolvedValue({ count: 2 });
    expect(await purgeExpired()).toBe(2);
    expect(prisma.cvBankEntry.deleteMany.mock.calls[0][0].where.consentUntil.lte).toBeInstanceOf(Date);
  });
});
