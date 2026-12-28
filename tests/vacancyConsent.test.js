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
    groupBy: vi.fn(),
  });
  return {
    prisma: {
      user: model(),
      organisation: model(),
      vacancy: model(),
      application: model(),
      cvBankEntry: model(),
      candidateEmail: model(),
      notification: model(),
      $disconnect: vi.fn(),
    },
  };
});

vi.mock('../src/lib/mailer.js', () => ({ sendMail: vi.fn() }));

const { prisma } = await import('../src/lib/prisma.js');
const { createApp } = await import('../src/app.js');
const { signAccessToken } = await import('../src/lib/jwt.js');
const { consentFor, DEFAULT_CONSENT } = await import('../src/modules/recruitment/common.js');
const app = createApp();

const ORG = '22222222-2222-4222-8222-222222222222';
const USER = '11111111-1111-4111-8111-111111111111';
const VAC = '33333333-3333-4333-8333-333333333333';
const OWN = 'Applications to {organisation} are reviewed by our recruiters only, never by AI.';

const careersOrg = {
  id: ORG,
  slug: 'acme',
  name: 'Acme',
  status: 'ACTIVE',
  features: ['talent_assessment'],
  logoMimeType: null,
  updatedAt: new Date(),
  primaryColour: null,
  accentColour: null,
};
const signIn = (permissions) => {
  prisma.user.findUnique.mockResolvedValue({
    id: USER,
    organisationId: ORG,
    isSuperAdmin: false,
    isActive: true,
    organisation: { isActive: true, features: ['talent_assessment'] },
    role: { isSystem: false, permissions },
  });
  return { Authorization: `Bearer ${signAccessToken({ id: USER, organisationId: ORG })}` };
};

beforeEach(() => vi.resetAllMocks());

describe('consent wording', () => {
  it("fills in the organisation's name, and falls back to the default wording", () => {
    expect(consentFor({ consentText: OWN }, 'Acme')).toBe(
      'Applications to Acme are reviewed by our recruiters only, never by AI.',
    );
    expect(consentFor({ consentText: null }, 'Acme')).toBe(
      DEFAULT_CONSENT.replaceAll('{organisation}', 'Acme'),
    );
    expect(consentFor({ consentText: null }, 'Acme')).not.toContain('{organisation}');
  });

  it('shows the vacancy wording on its public page', async () => {
    prisma.organisation.findUnique.mockResolvedValue(careersOrg);
    prisma.vacancy.findFirst.mockResolvedValue({
      id: VAC,
      title: 'Engineer',
      consentText: OWN,
      department: null,
    });
    const res = await request(app).get(`/api/v1/public/careers/acme/vacancies/${VAC}`);
    expect(res.status).toBe(200);
    expect(res.body.vacancy.consentText).toBe(
      'Applications to Acme are reviewed by our recruiters only, never by AI.',
    );
  });

  it('keeps the exact wording the candidate agreed to on the application', async () => {
    prisma.organisation.findUnique.mockResolvedValue(careersOrg);
    prisma.vacancy.findFirst.mockResolvedValue({ id: VAC, title: 'Engineer', consentText: null });
    prisma.cvBankEntry.findUnique.mockResolvedValue(null);
    prisma.application.create.mockResolvedValue({ id: 'app-1' });
    prisma.vacancy.findUnique.mockResolvedValue({ hiringManagerUserId: null, createdById: USER });
    const res = await request(app)
      .post(`/api/v1/public/careers/acme/vacancies/${VAC}/apply`)
      .field('fullName', 'Casey Candidate')
      .field('email', 'casey@example.test')
      .field('consent', 'true')
      .attach('cv', Buffer.from('%PDF-1.4'), { filename: 'cv.pdf', contentType: 'application/pdf' });
    expect(res.status).toBe(201);
    expect(prisma.application.create.mock.calls[0][0].data.consentText).toBe(
      DEFAULT_CONSENT.replaceAll('{organisation}', 'Acme'),
    );
  });

  it('refuses wording too short to be a real consent statement', async () => {
    const headers = signIn(['recruitment.manage']);
    const res = await request(app)
      .patch(`/api/v1/vacancies/${VAC}`)
      .set(headers)
      .send({ consentText: 'I agree' });
    expect(res.status).toBe(400);
    expect(prisma.vacancy.update).not.toHaveBeenCalled();
  });

  it('locks the wording once the vacancy is approved', async () => {
    const headers = signIn(['recruitment.manage']);
    prisma.vacancy.findFirst.mockResolvedValue({ id: VAC, organisationId: ORG, status: 'published' });
    const res = await request(app).patch(`/api/v1/vacancies/${VAC}`).set(headers).send({ consentText: OWN });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('NOT_EDITABLE');
    expect(prisma.vacancy.update).not.toHaveBeenCalled();
  });
});
