import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

vi.mock('../src/lib/prisma.js', () => {
  const model = () => ({ findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn() });
  return {
    prisma: {
      user: model(),
      application: model(),
      vacancy: model(),
      cvBankEntry: model(),
      candidateEmail: model(),
      $disconnect: vi.fn(),
    },
  };
});
vi.mock('../src/lib/mailer.js', () => ({ sendMail: vi.fn() }));

const { prisma } = await import('../src/lib/prisma.js');
const { sendMail } = await import('../src/lib/mailer.js');
const { emailCandidate } = await import('../src/modules/recruitment/common.js');
const { createApp } = await import('../src/app.js');
const { signAccessToken } = await import('../src/lib/jwt.js');
const app = createApp();

const ORG = '22222222-2222-4222-8222-222222222222';
const HR = '11111111-1111-4111-8111-111111111112';
const APP = '44444444-4444-4444-8444-444444444444';
const VAC = '33333333-3333-4333-8333-333333333333';
const ENTRY = '55555555-5555-4555-8555-555555555555';
const WHEN = new Date('2026-12-20T09:00:00Z');

function signIn(permissions = ['recruitment.view', 'recruitment.manage']) {
  prisma.user.findUnique.mockImplementation(async ({ where }) =>
    where.id === HR
      ? {
          id: HR,
          organisationId: ORG,
          isSuperAdmin: false,
          isActive: true,
          organisation: { isActive: true, features: ['talent_assessment'] },
          role: { isSystem: false, permissions },
        }
      : null,
  );
  return { Authorization: `Bearer ${signAccessToken({ id: HR, organisationId: ORG })}` };
}

const message = {
  subject: 'Acme: an assessment for Engineer',
  heading: 'Your assessment',
  paragraphs: ['Please take it.'],
  button: { label: 'Start', link: 'https://app.example/candidate/assessment?token=secret' },
};
const sent = {
  id: 'm1',
  to: 'casey@example.test',
  subject: message.subject,
  kind: 'assessment_invite',
  status: 'sent',
  sentAt: WHEN,
  applicationId: APP,
};

beforeEach(() => vi.resetAllMocks());

describe('emailing a candidate', () => {
  it('logs what was sent, about what, without the body or its links', async () => {
    sendMail.mockResolvedValue(undefined);
    await emailCandidate('casey@example.test', message, 'assessment_invite', {
      organisationId: ORG,
      applicationId: APP,
      vacancyId: VAC,
    });
    expect(prisma.candidateEmail.create).toHaveBeenCalledWith({
      data: {
        organisationId: ORG,
        applicationId: APP,
        vacancyId: VAC,
        to: 'casey@example.test',
        subject: 'Acme: an assessment for Engineer',
        kind: 'assessment_invite',
        status: 'sent',
      },
    });
    expect(JSON.stringify(prisma.candidateEmail.create.mock.calls)).not.toContain('secret');
  });

  it('logs a refused email as failed, and never throws', async () => {
    sendMail.mockRejectedValue(new Error('mail server down'));
    prisma.candidateEmail.create.mockRejectedValue(new Error('database down'));
    await expect(
      emailCandidate('casey@example.test', message, 'assessment_invite', { organisationId: ORG }),
    ).resolves.toBeUndefined();
    expect(prisma.candidateEmail.create.mock.calls[0][0].data.status).toBe('failed');
  });
});

describe('reading the email log', () => {
  it('lists what one candidate was sent, newest first', async () => {
    const headers = signIn();
    prisma.application.findFirst.mockResolvedValue({
      id: APP,
      vacancyId: VAC,
      hiringDecisions: [],
      vacancy: {},
    });
    prisma.candidateEmail.findMany.mockResolvedValue([sent]);
    const res = await request(app).get(`/api/v1/applications/${APP}/emails`).set(headers);
    expect(res.status).toBe(200);
    expect(res.body.emails).toEqual([{ ...sent, sentAt: WHEN.toISOString() }]);
    expect(prisma.candidateEmail.findMany.mock.calls[0][0]).toMatchObject({
      where: { applicationId: APP },
      orderBy: { sentAt: 'desc' },
    });
  });

  it('is not found for an application the person cannot see', async () => {
    const headers = signIn([]);
    prisma.application.findFirst.mockResolvedValue(null);
    expect((await request(app).get(`/api/v1/applications/${APP}/emails`).set(headers)).status).toBe(404);
    expect(prisma.candidateEmail.findMany).not.toHaveBeenCalled();
  });

  it('lists every email about a vacancy, and about a CV bank entry', async () => {
    const headers = signIn();
    prisma.vacancy.findFirst.mockResolvedValue({ id: VAC });
    prisma.candidateEmail.findMany.mockResolvedValue([]);
    await request(app).get(`/api/v1/vacancies/${VAC}/emails`).set(headers);
    expect(prisma.candidateEmail.findMany.mock.calls[0][0].where).toEqual({ vacancyId: VAC });

    prisma.cvBankEntry.findFirst.mockResolvedValue({ id: ENTRY });
    await request(app).get(`/api/v1/cv-bank/${ENTRY}/emails`).set(headers);
    expect(prisma.candidateEmail.findMany.mock.calls[1][0].where).toEqual({ cvBankEntryId: ENTRY });
  });
});
