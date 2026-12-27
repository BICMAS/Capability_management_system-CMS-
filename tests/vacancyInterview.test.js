import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

vi.mock('../src/lib/prisma.js', () => {
  const model = () => ({
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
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
      orgAssessment: model(),
      candidateInterview: model(),
      candidateInterviewEvent: model(),
      $disconnect: vi.fn(),
    },
  };
});

const { prisma } = await import('../src/lib/prisma.js');
const { createApp } = await import('../src/app.js');
const { signAccessToken } = await import('../src/lib/jwt.js');
const app = createApp();

const ORG = '22222222-2222-4222-8222-222222222222';
const USER = '11111111-1111-4111-8111-111111111111';
const VAC = '33333333-3333-4333-8333-333333333333';
const SET = '44444444-4444-4444-8444-444444444444';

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
const vacancyRow = (o = {}) => ({
  id: VAC,
  organisationId: ORG,
  title: 'Engineer',
  description: 'Build things',
  location: 'Lagos',
  status: 'draft',
  closingDate: null,
  openings: 1,
  hiringManagerUserId: null,
  createdById: USER,
  jobRole: null,
  department: null,
  assessment: null,
  interviewEnabled: false,
  interviewPassMark: null,
  interviewQuestionSet: null,
  camera: 'off',
  organisation: { slug: 'acme' },
  ...o,
});

beforeEach(() => {
  vi.resetAllMocks();
  prisma.application.groupBy.mockResolvedValue([]);
  prisma.user.findMany.mockResolvedValue([]);
});

describe('vacancy interview stage and camera', () => {
  it('saves the interview stage and camera setting, and shows them on the vacancy', async () => {
    const headers = signIn(['recruitment.manage']);
    prisma.orgAssessment.findFirst.mockResolvedValue({ status: 'approved' });
    prisma.vacancy.create.mockResolvedValue({ id: VAC });
    prisma.vacancy.findFirst.mockResolvedValue(
      vacancyRow({
        interviewEnabled: true,
        interviewPassMark: 60,
        interviewQuestionSet: { id: SET, name: 'Interview questions', status: 'approved' },
        camera: 'required',
      }),
    );
    const res = await request(app)
      .post('/api/v1/vacancies')
      .set(headers)
      .send({
        title: 'Engineer',
        interview: { enabled: true, passMark: 60, questionSetId: SET },
        camera: 'required',
      });
    expect(res.status).toBe(201);
    const data = prisma.vacancy.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      interviewEnabled: true,
      interviewPassMark: 60,
      interviewQuestionSetId: SET,
      camera: 'required',
    });
    expect(data.interview).toBeUndefined();
    expect(res.body.vacancy.interview).toEqual({
      enabled: true,
      passMark: 60,
      questionSet: { id: SET, name: 'Interview questions', status: 'approved' },
    });
    expect(res.body.vacancy.camera).toBe('required');
  });

  it('only takes approved interview questions', async () => {
    const headers = signIn(['recruitment.manage']);
    prisma.orgAssessment.findFirst.mockResolvedValue({ status: 'draft' });
    const res = await request(app)
      .post('/api/v1/vacancies')
      .set(headers)
      .send({ title: 'Engineer', interview: { enabled: true, passMark: 60, questionSetId: SET } });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('QUESTION_SET_NOT_APPROVED');
    expect(prisma.vacancy.create).not.toHaveBeenCalled();
  });

  it('refuses an unknown camera setting', async () => {
    const headers = signIn(['recruitment.manage']);
    const res = await request(app).patch(`/api/v1/vacancies/${VAC}`).set(headers).send({ camera: 'always' });
    expect(res.status).toBe(400);
  });

  it('will not send a vacancy for approval with an interview but no questions or pass mark', async () => {
    const headers = signIn(['recruitment.manage']);
    prisma.vacancy.findFirst.mockResolvedValue(vacancyRow({ interviewEnabled: true }));
    const res = await request(app).post(`/api/v1/vacancies/${VAC}/submit`).set(headers);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('INCOMPLETE');
    expect(res.body.error.details).toEqual({ fields: ['interview'] });
    expect(prisma.vacancy.updateMany).not.toHaveBeenCalled();
  });

  it('tells candidates about the interview and camera before they apply', async () => {
    prisma.organisation.findUnique.mockResolvedValue({
      id: ORG,
      slug: 'acme',
      name: 'Acme',
      status: 'ACTIVE',
      features: ['talent_assessment'],
      logoMimeType: null,
      updatedAt: new Date(),
    });
    prisma.vacancy.findFirst.mockResolvedValue(
      vacancyRow({ status: 'published', interviewEnabled: true, camera: 'optional' }),
    );
    const res = await request(app).get(`/api/v1/public/careers/acme/vacancies/${VAC}`);
    expect(res.status).toBe(200);
    expect(res.body.vacancy).toMatchObject({ hasInterview: true, camera: 'optional' });
  });

  it('gives the camera setting on the candidate interview page', async () => {
    prisma.candidateInterview.findUnique.mockResolvedValue({
      id: 'i1',
      questions: [{ id: 'q1', text: 'Tell us about a project' }],
      submittedAt: null,
      expiresAt: new Date(Date.now() + 86400000),
      application: {
        fullName: 'Casey Candidate',
        vacancy: { title: 'Engineer', camera: 'required', organisation: { name: 'Acme' } },
      },
    });
    const res = await request(app).get(`/api/v1/public/interviews/${'x'.repeat(43)}`);
    expect(res.status).toBe(200);
    expect(res.body.camera).toBe('required');
  });
});
