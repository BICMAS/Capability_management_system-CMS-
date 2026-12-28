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
    count: vi.fn(),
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
  extraTime: [],
  assessment: { name: 'Screening' },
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
  prisma.candidateAssessmentEvent.count.mockResolvedValue(0);
  prisma.candidateAssessmentEvent.findMany.mockResolvedValue([]);
});

const TOKEN = 'x'.repeat(43);

/** The attempt behind the candidate's link. */
const linked = (o = {}, camera = 'required') => ({
  id: CA,
  assessmentId: ASSESSMENT,
  assessmentVersion: null,
  startedAt: new Date(Date.now() - 60000),
  submittedAt: null,
  expiresAt: new Date(Date.now() + 86400000),
  extraTime: [],
  events: [],
  assessment: { id: ASSESSMENT, name: 'Screening', purpose: '', durationMinutes: 20 },
  application: {
    id: APP,
    fullName: 'Casey Candidate',
    organisationId: ORG,
    vacancyId: VAC,
    status: 'assessment',
    vacancy: { title: 'Engineer', camera, organisation: { name: 'Acme' } },
  },
  ...o,
});

const row = (kind, type, minutes, o = {}) => ({
  id: `${kind}-${type}-${minutes}`,
  candidateAssessmentId: CA,
  kind,
  type,
  note: null,
  byId: null,
  byName: null,
  createdAt: new Date(WHEN.getTime() + minutes * 60000),
  ...o,
});

describe("the candidate's event and camera log", () => {
  it('records what the page reports', async () => {
    prisma.candidateAssessment.findUnique.mockResolvedValue(linked());
    const res = await request(app)
      .post(`/api/v1/public/assessments/${TOKEN}/events`)
      .send({ type: 'support_requested', note: 'The page froze' });
    expect(res.status).toBe(204);
    expect(prisma.candidateAssessmentEvent.create.mock.calls[0][0].data).toEqual({
      candidateAssessmentId: CA,
      kind: 'attempt',
      type: 'support_requested',
      note: 'The page froze',
    });
  });

  it('records the camera going on and off', async () => {
    prisma.candidateAssessment.findUnique.mockResolvedValue(linked());
    const res = await request(app).post(`/api/v1/public/assessments/${TOKEN}/camera`).send({ type: 'off' });
    expect(res.status).toBe(204);
    expect(prisma.candidateAssessmentEvent.create.mock.calls[0][0].data).toMatchObject({
      kind: 'camera',
      type: 'off',
    });
  });

  it('takes only the events the page may report', async () => {
    prisma.candidateAssessment.findUnique.mockResolvedValue(linked());
    const started = await request(app)
      .post(`/api/v1/public/assessments/${TOKEN}/events`)
      .send({ type: 'submitted' });
    expect(started.status).toBe(400);
    const waived = await request(app)
      .post(`/api/v1/public/assessments/${TOKEN}/camera`)
      .send({ type: 'waived' });
    expect(waived.status).toBe(400);
    expect(prisma.candidateAssessmentEvent.create).not.toHaveBeenCalled();
  });

  it('refuses camera events when the vacancy does not use the camera', async () => {
    prisma.candidateAssessment.findUnique.mockResolvedValue(linked({}, 'off'));
    const res = await request(app).post(`/api/v1/public/assessments/${TOKEN}/camera`).send({ type: 'on' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('CAMERA_OFF');
  });

  it('refuses events after submission, and past the limit', async () => {
    prisma.candidateAssessment.findUnique.mockResolvedValue(linked({ submittedAt: WHEN }));
    const after = await request(app)
      .post(`/api/v1/public/assessments/${TOKEN}/events`)
      .send({ type: 'opened' });
    expect(after.status).toBe(409);
    prisma.candidateAssessment.findUnique.mockResolvedValue(linked());
    prisma.candidateAssessmentEvent.count.mockResolvedValue(500);
    const full = await request(app)
      .post(`/api/v1/public/assessments/${TOKEN}/events`)
      .send({ type: 'autosaved' });
    expect(full.status).toBe(409);
    expect(full.body.error.code).toBe('TOO_MANY_EVENTS');
    expect(prisma.candidateAssessmentEvent.create).not.toHaveBeenCalled();
  });

  it('records the start, and a resume when the candidate comes back', async () => {
    prisma.candidateAssessment.findUnique.mockResolvedValue(linked({ startedAt: null }));
    prisma.orgAssessmentQuestion.findMany.mockResolvedValue([]);
    await request(app).post(`/api/v1/public/assessments/${TOKEN}/start`);
    expect(prisma.candidateAssessmentEvent.create.mock.calls[0][0].data).toMatchObject({ type: 'started' });
    prisma.candidateAssessment.findUnique.mockResolvedValue(linked());
    await request(app).post(`/api/v1/public/assessments/${TOKEN}/start`);
    expect(prisma.candidateAssessmentEvent.create.mock.calls[1][0].data).toMatchObject({ type: 'resumed' });
  });

  it('tells the candidate when HR waived the camera', async () => {
    prisma.candidateAssessment.findUnique.mockResolvedValue(linked({ events: [{ id: 'w' }] }));
    prisma.orgAssessmentQuestion.findMany.mockResolvedValue([]);
    const res = await request(app).get(`/api/v1/public/assessments/${TOKEN}`);
    expect(res.body.cameraWaived).toBe(true);
  });
});

describe('the event and camera log for HR', () => {
  it('lists the attempt events after the invitation, and the camera log', async () => {
    const headers = signIn();
    prisma.application.findFirst.mockResolvedValue({
      ...(await prisma.application.findFirst()),
      vacancy: {
        id: VAC,
        title: 'Engineer',
        hiringManagerUserId: null,
        createdById: HR,
        camera: 'required',
        assessment: null,
      },
    });
    prisma.candidateAssessment.findMany.mockResolvedValue([
      {
        id: CA,
        assessmentId: ASSESSMENT,
        assessmentVersion: null,
        createdAt: WHEN,
        expiresAt: new Date(Date.now() + 86400000),
        startedAt: WHEN,
        submittedAt: null,
        answers: {},
        writtenScores: {},
        extraTime: [],
        score: null,
        correct: null,
        total: null,
        assessment: { id: ASSESSMENT, name: 'Screening', durationMinutes: 20, passMark: 50 },
      },
    ]);
    prisma.candidateAssessmentEvent.findMany.mockResolvedValue([
      row('attempt', 'started', 1),
      row('camera', 'agreed', 1),
      row('camera', 'on', 2),
      row('camera', 'off', 5),
      row('attempt', 'support_requested', 6, { note: 'Froze' }),
    ]);
    const res = await request(app).get(`/api/v1/applications/${APP}`).set(headers);
    expect(res.status).toBe(200);
    const [a] = res.body.application.assessments;
    expect(a.events.map((e) => e.type)).toEqual(['invited', 'started', 'support_requested']);
    expect(a.events[2].note).toBe('Froze');
    expect(a.camera).toMatchObject({ policy: 'required', waived: null, on: false });
    expect(a.camera.agreedAt).toBe(new Date(WHEN.getTime() + 60000).toISOString());
    expect(a.camera.events.map((e) => e.type)).toEqual(['agreed', 'on', 'off']);
  });
});

describe("HR's camera waiver", () => {
  const required = async () => {
    prisma.application.findFirst.mockResolvedValue({
      ...(await prisma.application.findFirst()),
      vacancy: {
        id: VAC,
        title: 'Engineer',
        hiringManagerUserId: null,
        createdById: HR,
        camera: 'required',
        assessment: null,
      },
    });
  };

  it('lets the candidate continue without the camera, with the reason', async () => {
    const headers = signIn();
    await required();
    prisma.candidateAssessment.findFirst.mockResolvedValue(open());
    const res = await request(app)
      .post(`/api/v1/applications/${APP}/assessments/${CA}/camera-waiver`)
      .set(headers)
      .send({ reason: 'No working camera' });
    expect(res.status).toBe(200);
    expect(prisma.candidateAssessmentEvent.create.mock.calls[0][0].data).toEqual({
      candidateAssessmentId: CA,
      kind: 'camera',
      type: 'waived',
      note: 'No working camera',
      byId: HR,
      byName: 'Ada Bello',
    });
    expect(prisma.applicationNote.create.mock.calls[0][0].data.text).toBe(
      'Allowed "Screening" without the camera: No working camera',
    );
  });

  it('only when the vacancy requires the camera, and once', async () => {
    const headers = signIn();
    prisma.candidateAssessment.findFirst.mockResolvedValue(open());
    const url = `/api/v1/applications/${APP}/assessments/${CA}/camera-waiver`;
    const optional = await request(app).post(url).set(headers).send({ reason: 'No camera' });
    expect(optional.status).toBe(422);
    expect(optional.body.error.code).toBe('CAMERA_NOT_REQUIRED');
    await required();
    prisma.candidateAssessmentEvent.findFirst.mockResolvedValue({ id: 'w' });
    const again = await request(app).post(url).set(headers).send({ reason: 'No camera' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ALREADY_WAIVED');
  });
});
