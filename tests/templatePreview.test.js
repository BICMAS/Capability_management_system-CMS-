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
    deleteMany: vi.fn(),
    groupBy: vi.fn(),
  });
  return {
    prisma: {
      user: model(),
      jobRole: model(),
      orgAssessment: model(),
      orgAssessmentQuestion: model(),
      orgAssessmentRole: model(),
      assessmentTemplate: model(),
      $transaction: vi.fn(),
      $disconnect: vi.fn(),
    },
  };
});

const { prisma } = await import('../src/lib/prisma.js');
const { createApp } = await import('../src/app.js');
const { signAccessToken } = await import('../src/lib/jwt.js');
const app = createApp();

const ORG = '22222222-2222-4222-8222-222222222222';
const ME = '11111111-1111-4111-8111-111111111111';
const T = '55555555-5555-4555-8555-555555555556';
const WHEN = new Date('2026-12-20T09:00:00Z');

function signIn(permissions = ['recruitment.manage']) {
  prisma.user.findUnique.mockResolvedValue({
    id: ME,
    organisationId: ORG,
    isSuperAdmin: false,
    isActive: true,
    organisation: { isActive: true, features: ['talent_assessment'] },
    role: { isSystem: false, permissions },
  });
  return { Authorization: `Bearer ${signAccessToken({ id: ME, organisationId: ORG })}` };
}

const template = (o = {}) => ({
  id: T,
  name: 'Sales core',
  purpose: 'Screens sales applicants.',
  assessmentType: 'SITUATIONAL_JUDGEMENT',
  roleFamily: 'SALES',
  targetProficiency: 'PROFICIENT',
  durationMinutes: 25,
  competencies: ['Negotiation', 'Customer focus'],
  status: 'PUBLISHED',
  createdAt: WHEN,
  questions: [
    {
      id: 'q-a',
      position: 0,
      title: 'Discount request',
      text: 'A customer asks for 30% off. What do you do?',
      responseType: 'SITUATIONAL_JUDGEMENT',
      competency: 'Negotiation',
      difficulty: 'INTERMEDIATE',
      rubric: '',
      options: [
        { id: 'o2', position: 1, text: 'Offer value instead', isCorrect: true },
        { id: 'o1', position: 0, text: 'Agree at once', isCorrect: false },
      ],
    },
    {
      id: 'q-b',
      position: 1,
      title: 'A lost deal',
      text: 'Describe a deal you lost and what you learnt.',
      responseType: 'WRITTEN',
      competency: 'Customer focus',
      difficulty: 'BASIC',
      rubric: 'Names the cause and a change.',
      options: [],
    },
  ],
  ...o,
});

beforeEach(() => {
  vi.resetAllMocks();
});

describe('previewing a master template', () => {
  it('shows a published template with its questions, answer keys and marking guides', async () => {
    const headers = signIn(['recruitment.view']);
    prisma.assessmentTemplate.findUnique.mockResolvedValue(template());
    const res = await request(app).get(`/api/v1/org-assessments/templates/${T}`).set(headers);
    expect(res.status).toBe(200);
    const t = res.body.template;
    expect(t).toMatchObject({
      id: T,
      name: 'Sales core',
      questionCount: 2,
      competencies: ['Negotiation', 'Customer focus'],
    });
    expect(t.questions.map((q) => q.code)).toEqual(['Q01', 'Q02']);
    expect(t.questions[0].options).toEqual([
      { id: 'o1', text: 'Agree at once', isCorrect: false },
      { id: 'o2', text: 'Offer value instead', isCorrect: true },
    ]);
    expect(t.questions[1]).toMatchObject({
      responseType: 'WRITTEN',
      rubric: 'Names the cause and a change.',
      options: [],
    });
  });

  it('does not show drafts or archived templates', async () => {
    const headers = signIn(['recruitment.view']);
    for (const status of ['DRAFT', 'ARCHIVED']) {
      prisma.assessmentTemplate.findUnique.mockResolvedValue(template({ status }));
      const res = await request(app).get(`/api/v1/org-assessments/templates/${T}`).set(headers);
      expect(res.status).toBe(404);
    }
    prisma.assessmentTemplate.findUnique.mockResolvedValue(null);
    expect((await request(app).get(`/api/v1/org-assessments/templates/${T}`).set(headers)).status).toBe(404);
  });

  it('needs the recruitment library', async () => {
    const res = await request(app).get(`/api/v1/org-assessments/templates/${T}`).set(signIn([]));
    expect(res.status).toBe(403);
    expect(prisma.assessmentTemplate.findUnique).not.toHaveBeenCalled();
  });
});
