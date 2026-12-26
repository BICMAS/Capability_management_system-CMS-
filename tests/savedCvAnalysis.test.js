import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

vi.mock('../src/lib/prisma.js', () => {
  const model = () => ({
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    update: vi.fn(),
    upsert: vi.fn(),
  });
  return {
    prisma: {
      user: model(),
      application: model(),
      applicationNote: model(),
      candidateAssessment: model(),
      candidateInterview: model(),
      cvBankEntry: model(),
      cvBankFitCheck: model(),
      vacancy: model(),
      $disconnect: vi.fn(),
    },
  };
});

const { prisma } = await import('../src/lib/prisma.js');
const { createApp } = await import('../src/app.js');
const { signAccessToken } = await import('../src/lib/jwt.js');
const app = createApp();

const ORG = '22222222-2222-4222-8222-222222222222';
const HM = '11111111-1111-4111-8111-111111111111';
const HR = '11111111-1111-4111-8111-111111111112';
const APP = '44444444-4444-4444-8444-444444444444';
const VAC = '33333333-3333-4333-8333-333333333333';
const ENTRY = '55555555-5555-4555-8555-555555555555';
const WHEN = new Date('2026-12-20T09:00:00Z');

function signIn({ id = HR, permissions = ['recruitment.view', 'recruitment.manage'] } = {}) {
  prisma.user.findUnique.mockImplementation(async ({ where, select }) => {
    if (select?.firstName) return { firstName: 'Priya', lastName: 'Shah' };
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

const analysis = { role_title: 'Engineer', skills: [{ skill: 'Go', status: 'found' }], coverage_pct: 60 };

function application(o = {}) {
  const row = {
    id: APP,
    vacancyId: VAC,
    fullName: 'Casey Candidate',
    email: 'casey@example.test',
    phone: null,
    status: 'screening',
    assessmentScore: null,
    cvFileName: 'cv.pdf',
    cvBankEntryId: null,
    cvAnalysis: null,
    consentAt: WHEN,
    createdAt: WHEN,
    updatedAt: WHEN,
    vacancy: { id: VAC, title: 'Engineer', hiringManagerUserId: HM, createdById: HR, assessment: null },
    hiringDecisions: [],
    ...o,
  };
  prisma.application.findFirst.mockResolvedValue(row);
  prisma.application.findUnique.mockResolvedValue({ coverLetter: '' });
  return row;
}

function entry(o = {}) {
  const row = {
    id: ENTRY,
    fullName: 'Tunde Bello',
    email: 'tunde@example.test',
    phone: null,
    skills: [],
    notes: '',
    cvFileName: 'cv.pdf',
    source: 'manual',
    sourceVacancyId: null,
    consentAt: WHEN,
    consentUntil: new Date('2999-01-01T00:00:00Z'),
    lastInvitedAt: null,
    createdAt: WHEN,
    updatedAt: WHEN,
    fitChecks: [],
    ...o,
  };
  prisma.cvBankEntry.findFirst.mockResolvedValue(row);
  return row;
}

beforeEach(() => {
  vi.resetAllMocks();
  prisma.applicationNote.findMany.mockResolvedValue([]);
  prisma.candidateAssessment.findMany.mockResolvedValue([]);
  prisma.candidateInterview.findMany.mockResolvedValue([]);
});

describe('PUT /applications/:id/cv-analysis', () => {
  it('keeps the analysis with the role, who ran it and when', async () => {
    const headers = signIn();
    application();
    prisma.application.update.mockResolvedValue({});
    const res = await request(app)
      .put(`/api/v1/applications/${APP}/cv-analysis`)
      .set(headers)
      .send({ result: analysis, roleTitle: 'Engineer' });
    expect(res.status).toBe(200);
    expect(prisma.application.update).toHaveBeenCalledWith({
      where: { id: APP },
      data: {
        cvAnalysis: {
          result: analysis,
          roleTitle: 'Engineer',
          analysedAt: expect.any(String),
          analysedBy: { id: HR, name: 'Priya Shah' },
        },
      },
    });
  });

  it('lets the Hiring Manager save one too, but not someone who cannot see the application', async () => {
    application();
    prisma.application.update.mockResolvedValue({});
    const res = await request(app)
      .put(`/api/v1/applications/${APP}/cv-analysis`)
      .set(signIn({ id: HM, permissions: [] }))
      .send({ result: analysis, roleTitle: 'Engineer' });
    expect(res.status).toBe(200);

    prisma.application.findFirst.mockResolvedValue(null);
    const hidden = await request(app)
      .put(`/api/v1/applications/${APP}/cv-analysis`)
      .set(signIn({ id: HM, permissions: [] }))
      .send({ result: analysis, roleTitle: 'Engineer' });
    expect(hidden.status).toBe(404);
  });

  it('needs the analysis object and the role title', async () => {
    const headers = signIn();
    for (const body of [
      { roleTitle: 'Engineer' },
      { result: 'text', roleTitle: 'Engineer' },
      { result: analysis },
    ]) {
      const res = await request(app).put(`/api/v1/applications/${APP}/cv-analysis`).set(headers).send(body);
      expect(res.status).toBe(400);
    }
    expect(prisma.application.update).not.toHaveBeenCalled();
  });

  it('shows the saved analysis on the list and the detail', async () => {
    const headers = signIn();
    const saved = {
      result: analysis,
      roleTitle: 'Engineer',
      analysedAt: WHEN.toISOString(),
      analysedBy: { id: HR, name: 'Priya Shah' },
    };
    application({ cvAnalysis: saved });
    const res = await request(app).get(`/api/v1/applications/${APP}`).set(headers);
    expect(res.body.application.cvAnalysis).toEqual(saved);
  });
});

describe('PUT /cv-bank/:id/fit-checks/:vacancyId', () => {
  it('keeps the latest fit check per vacancy and shows it on the entry', async () => {
    const headers = signIn();
    entry();
    prisma.vacancy.findFirst.mockResolvedValue({ id: VAC });
    prisma.cvBankFitCheck.upsert.mockResolvedValue({});
    await request(app)
      .put(`/api/v1/cv-bank/${ENTRY}/fit-checks/${VAC}`)
      .set(headers)
      .send({ result: analysis, roleTitle: 'Engineer' });
    const call = prisma.cvBankFitCheck.upsert.mock.calls[0][0];
    expect(call.where).toEqual({ cvBankEntryId_vacancyId: { cvBankEntryId: ENTRY, vacancyId: VAC } });
    expect(call.update).toMatchObject({
      result: analysis,
      roleTitle: 'Engineer',
      analysedById: HR,
      analysedByName: 'Priya Shah',
    });

    entry({
      fitChecks: [
        {
          result: analysis,
          roleTitle: 'Engineer',
          analysedAt: WHEN,
          analysedById: HR,
          analysedByName: 'Priya Shah',
          vacancy: { id: VAC, title: 'Engineer' },
        },
      ],
    });
    const res = await request(app).get(`/api/v1/cv-bank/${ENTRY}`).set(headers);
    expect(res.body.entry.fitChecks).toEqual([
      {
        vacancy: { id: VAC, title: 'Engineer' },
        result: analysis,
        roleTitle: 'Engineer',
        analysedAt: WHEN.toISOString(),
        analysedBy: { id: HR, name: 'Priya Shah' },
      },
    ]);
  });

  it('needs recruitment.manage and a vacancy in the organisation', async () => {
    entry();
    const viewer = await request(app)
      .put(`/api/v1/cv-bank/${ENTRY}/fit-checks/${VAC}`)
      .set(signIn({ permissions: ['recruitment.view'] }))
      .send({ result: analysis, roleTitle: 'Engineer' });
    expect(viewer.status).toBe(403);

    prisma.vacancy.findFirst.mockResolvedValue(null);
    const missing = await request(app)
      .put(`/api/v1/cv-bank/${ENTRY}/fit-checks/${VAC}`)
      .set(signIn())
      .send({ result: analysis, roleTitle: 'Engineer' });
    expect(missing.status).toBe(404);
    expect(prisma.cvBankFitCheck.upsert).not.toHaveBeenCalled();
  });
});
