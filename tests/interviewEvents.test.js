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
      candidateInterviewEvent: model(),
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
const HM = '11111111-1111-4111-8111-111111111113';
const APP = '44444444-4444-4444-8444-444444444444';
const VAC = '33333333-3333-4333-8333-333333333333';
const CI = '77777777-7777-4777-8777-777777777777';
const WHEN = new Date('2026-12-20T09:00:00Z');
const TOKEN = 'x'.repeat(43);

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

const application = (camera = 'required') => ({
  id: APP,
  vacancyId: VAC,
  fullName: 'Casey Candidate',
  email: 'casey@example.test',
  phone: null,
  status: 'interview',
  assessmentScore: null,
  cvFileName: 'cv.pdf',
  cvBankEntryId: null,
  consentAt: WHEN,
  createdAt: WHEN,
  updatedAt: WHEN,
  vacancy: { id: VAC, title: 'Engineer', hiringManagerUserId: HM, createdById: HR, camera, assessment: null },
  hiringDecisions: [],
});

/** The interview behind the candidate's link. */
const linked = (o = {}, camera = 'required') => ({
  id: CI,
  submittedAt: null,
  expiresAt: new Date(Date.now() + 86400000),
  questions: [{ id: 'q1', text: 'Tell us about a team you led.' }],
  events: [],
  application: {
    id: APP,
    fullName: 'Casey Candidate',
    organisationId: ORG,
    vacancyId: VAC,
    vacancy: { title: 'Engineer', camera, organisation: { name: 'Acme' } },
  },
  ...o,
});

/** The interview as the application detail reads it. */
const stored = (o = {}) => ({
  id: CI,
  applicationId: APP,
  createdAt: WHEN,
  expiresAt: new Date(Date.now() + 86400000),
  questions: [{ id: 'q1', text: 'Tell us about a team you led.' }],
  answers: {},
  scores: {},
  score: null,
  consentAt: null,
  submittedAt: null,
  ...o,
});

const row = (kind, type, minutes, o = {}) => ({
  id: `${kind}-${type}-${minutes}`,
  candidateInterviewId: CI,
  kind,
  type,
  note: null,
  byId: null,
  byName: null,
  createdAt: new Date(WHEN.getTime() + minutes * 60000),
  ...o,
});

beforeEach(() => {
  vi.resetAllMocks();
  prisma.application.findFirst.mockResolvedValue(application());
  prisma.application.findUnique.mockResolvedValue({ coverLetter: '' });
  prisma.applicationNote.findMany.mockResolvedValue([]);
  prisma.candidateAssessment.findMany.mockResolvedValue([]);
  prisma.candidateInterview.findMany.mockResolvedValue([]);
  prisma.candidateInterviewEvent.count.mockResolvedValue(0);
  prisma.candidateInterviewEvent.findMany.mockResolvedValue([]);
  prisma.vacancy.findUnique.mockResolvedValue({ hiringManagerUserId: HM, createdById: HR });
  prisma.notification.createMany.mockResolvedValue({ count: 2 });
});

describe("the candidate's interview events and camera log", () => {
  it('records the link being opened, without telling anyone', async () => {
    prisma.candidateInterview.findUnique.mockResolvedValue(linked());
    const res = await request(app).post(`/api/v1/public/interviews/${TOKEN}/events`).send({ type: 'opened' });
    expect(res.status).toBe(204);
    expect(prisma.candidateInterviewEvent.create.mock.calls[0][0].data).toEqual({
      candidateInterviewId: CI,
      kind: 'attempt',
      type: 'opened',
      note: null,
    });
    expect(prisma.notification.createMany).not.toHaveBeenCalled();
  });

  it("records a request and tells the hiring team, with the candidate's message", async () => {
    prisma.candidateInterview.findUnique.mockResolvedValue(linked());
    const res = await request(app)
      .post(`/api/v1/public/interviews/${TOKEN}/events`)
      .send({ type: 'reschedule_requested', note: 'I am travelling this week' });
    expect(res.status).toBe(204);
    expect(prisma.candidateInterviewEvent.create.mock.calls[0][0].data).toMatchObject({
      type: 'reschedule_requested',
      note: 'I am travelling this week',
    });
    const sent = prisma.notification.createMany.mock.calls[0][0].data;
    expect(sent.map((n) => n.userId).sort()).toEqual([HR, HM].sort());
    expect(sent[0]).toMatchObject({
      kind: 'candidate_interview_request',
      title: 'Casey Candidate asked to reschedule the interview for Engineer',
      body: 'I am travelling this week',
      link: `/recruitment/applications/${APP}`,
    });
  });

  it('records the camera, and tells the hiring team when the candidate asks for an alternative', async () => {
    prisma.candidateInterview.findUnique.mockResolvedValue(linked());
    const on = await request(app).post(`/api/v1/public/interviews/${TOKEN}/camera`).send({ type: 'on' });
    expect(on.status).toBe(204);
    expect(prisma.notification.createMany).not.toHaveBeenCalled();
    const ask = await request(app)
      .post(`/api/v1/public/interviews/${TOKEN}/camera`)
      .send({ type: 'alternative_requested', note: 'No webcam' });
    expect(ask.status).toBe(204);
    expect(prisma.candidateInterviewEvent.create.mock.calls.map((c) => c[0].data.type)).toEqual([
      'on',
      'alternative_requested',
    ]);
    expect(prisma.notification.createMany.mock.calls[0][0].data[0].title).toBe(
      'Casey Candidate asked for an alternative to the camera in the interview for Engineer',
    );
  });

  it('takes only the events the page may report', async () => {
    prisma.candidateInterview.findUnique.mockResolvedValue(linked());
    const submitted = await request(app)
      .post(`/api/v1/public/interviews/${TOKEN}/events`)
      .send({ type: 'submitted' });
    expect(submitted.status).toBe(400);
    const waived = await request(app)
      .post(`/api/v1/public/interviews/${TOKEN}/camera`)
      .send({ type: 'waived' });
    expect(waived.status).toBe(400);
    expect(prisma.candidateInterviewEvent.create).not.toHaveBeenCalled();
  });

  it('refuses camera events when the vacancy does not use the camera', async () => {
    prisma.candidateInterview.findUnique.mockResolvedValue(linked({}, 'off'));
    const res = await request(app).post(`/api/v1/public/interviews/${TOKEN}/camera`).send({ type: 'on' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('CAMERA_OFF');
  });

  it('refuses events once sent, once expired, and past the limit', async () => {
    const url = `/api/v1/public/interviews/${TOKEN}/events`;
    prisma.candidateInterview.findUnique.mockResolvedValue(linked({ submittedAt: WHEN }));
    expect((await request(app).post(url).send({ type: 'opened' })).status).toBe(409);
    prisma.candidateInterview.findUnique.mockResolvedValue(
      linked({ expiresAt: new Date(Date.now() - 1000) }),
    );
    expect((await request(app).post(url).send({ type: 'opened' })).status).toBe(410);
    prisma.candidateInterview.findUnique.mockResolvedValue(linked());
    prisma.candidateInterviewEvent.count.mockResolvedValue(500);
    const full = await request(app).post(url).send({ type: 'opened' });
    expect(full.status).toBe(409);
    expect(full.body.error.code).toBe('TOO_MANY_EVENTS');
    expect(prisma.candidateInterviewEvent.create).not.toHaveBeenCalled();
  });

  it('records when the candidate sends their answers', async () => {
    prisma.candidateInterview.findUnique.mockResolvedValue(linked());
    prisma.candidateInterview.updateMany.mockResolvedValue({ count: 1 });
    const res = await request(app)
      .post(`/api/v1/public/interviews/${TOKEN}/submit`)
      .send({ consent: true, answers: { q1: 'I led six reps.' } });
    expect(res.status).toBe(200);
    expect(prisma.candidateInterviewEvent.create.mock.calls[0][0].data).toMatchObject({
      candidateInterviewId: CI,
      kind: 'attempt',
      type: 'submitted',
    });
  });

  it('tells the candidate the camera setting, and when HR waived it', async () => {
    prisma.candidateInterview.findUnique.mockResolvedValue(linked());
    const before = await request(app).get(`/api/v1/public/interviews/${TOKEN}`);
    expect(before.body).toMatchObject({ camera: 'required', cameraWaived: false });
    prisma.candidateInterview.findUnique.mockResolvedValue(linked({ events: [{ id: 'w' }] }));
    const after = await request(app).get(`/api/v1/public/interviews/${TOKEN}`);
    expect(after.body.cameraWaived).toBe(true);
  });
});

describe('the interview event and camera log for HR', () => {
  it('lists the events after the invitation, and the camera log', async () => {
    const headers = signIn();
    prisma.candidateInterview.findMany.mockResolvedValue([stored()]);
    prisma.candidateInterviewEvent.findMany.mockResolvedValue([
      row('attempt', 'opened', 1),
      row('camera', 'agreed', 2),
      row('camera', 'on', 2),
      row('attempt', 'technical_issue', 4, { note: 'Audio cut out' }),
    ]);
    const res = await request(app).get(`/api/v1/applications/${APP}`).set(headers);
    expect(res.status).toBe(200);
    const [i] = res.body.application.interviews;
    expect(i.events.map((e) => e.type)).toEqual(['invited', 'opened', 'technical_issue']);
    expect(i.events[2].note).toBe('Audio cut out');
    expect(i.camera).toMatchObject({ policy: 'required', waived: null, on: true });
    expect(i.camera.events.map((e) => e.type)).toEqual(['agreed', 'on']);
    expect(prisma.candidateInterviewEvent.findMany.mock.calls[0][0].where).toEqual({
      candidateInterviewId: { in: [CI] },
    });
  });
});

describe("HR's interview camera waiver", () => {
  const url = `/api/v1/applications/${APP}/interviews/${CI}/camera-waiver`;

  it('lets the candidate continue without the camera, with the reason', async () => {
    const headers = signIn();
    prisma.candidateInterview.findFirst.mockResolvedValue({ id: CI, submittedAt: null });
    const res = await request(app).post(url).set(headers).send({ reason: 'No working camera' });
    expect(res.status).toBe(200);
    expect(prisma.candidateInterviewEvent.create.mock.calls[0][0].data).toEqual({
      candidateInterviewId: CI,
      kind: 'camera',
      type: 'waived',
      note: 'No working camera',
      byId: HR,
      byName: 'Ada Bello',
    });
    expect(prisma.applicationNote.create.mock.calls[0][0].data.text).toBe(
      'Allowed the written interview without the camera: No working camera',
    );
  });

  it('only when the vacancy requires the camera, before it is sent, and once', async () => {
    const headers = signIn();
    prisma.application.findFirst.mockResolvedValue(application('optional'));
    prisma.candidateInterview.findFirst.mockResolvedValue({ id: CI, submittedAt: null });
    const optional = await request(app).post(url).set(headers).send({ reason: 'No camera' });
    expect(optional.status).toBe(422);
    expect(optional.body.error.code).toBe('CAMERA_NOT_REQUIRED');
    prisma.application.findFirst.mockResolvedValue(application());
    prisma.candidateInterview.findFirst.mockResolvedValue({ id: CI, submittedAt: WHEN });
    const sent = await request(app).post(url).set(headers).send({ reason: 'No camera' });
    expect(sent.status).toBe(409);
    expect(sent.body.error.code).toBe('ALREADY_SUBMITTED');
    prisma.candidateInterview.findFirst.mockResolvedValue({ id: CI, submittedAt: null });
    prisma.candidateInterviewEvent.findFirst.mockResolvedValue({ id: 'w' });
    const again = await request(app).post(url).set(headers).send({ reason: 'No camera' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ALREADY_WAIVED');
    expect(prisma.candidateInterviewEvent.create).not.toHaveBeenCalled();
  });

  it('needs recruitment.manage, and an interview of this application', async () => {
    const viewer = signIn(['recruitment.view']);
    expect((await request(app).post(url).set(viewer).send({ reason: 'No camera' })).status).toBe(403);
    const headers = signIn();
    prisma.candidateInterview.findFirst.mockResolvedValue(null);
    expect((await request(app).post(url).set(headers).send({ reason: 'No camera' })).status).toBe(404);
  });
});
