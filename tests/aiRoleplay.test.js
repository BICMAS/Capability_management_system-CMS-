import { createHash } from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const { generateKeyPairSync: keys } = require('node:crypto');
  process.env.AI_SIGNING_KEY = keys('ec', { namedCurve: 'P-256' })
    .privateKey.export({ type: 'pkcs8', format: 'pem' })
    .replace(/\n/g, '\\n');
  process.env.AI_SERVICE_AUDIENCE = 'cfp-ai';
});

vi.mock('../src/lib/prisma.js', () => {
  const model = () => ({
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    count: vi.fn(),
    updateMany: vi.fn(),
  });
  return {
    prisma: {
      user: model(),
      organisation: model(),
      candidateAssessment: model(),
      talentAssessment: model(),
      jobRole: model(),
      orgAssessment: model(),
      orgAssessmentQuestion: model(),
      orgAssessmentVersion: model(),
      $disconnect: vi.fn(),
    },
  };
});
vi.mock('../src/lib/mailer.js', () => ({ sendMail: vi.fn() }));

const { prisma } = await import('../src/lib/prisma.js');
const { createApp } = await import('../src/app.js');
const { signAccessToken } = await import('../src/lib/jwt.js');
const { createOrgQuestionSchema, createQuestionSchema } =
  await import('../src/modules/assessmentTemplates/questions.schemas.js');

const app = createApp();
const ORG = '11111111-1111-4111-8111-111111111111';
const ATTEMPT = 'c0000000-0000-4000-8000-000000000001';
const APPLICATION = 'a0000000-0000-4000-8000-000000000001';
const ASSESSMENT = 'd0000000-0000-4000-8000-000000000001';
const ROLE = 'e0000000-0000-4000-8000-000000000001';
const ROLEPLAY_Q = 'f0000000-0000-4000-8000-000000000001';
const CHOICE_Q = 'f0000000-0000-4000-8000-000000000002';
const TALENT = '90000000-0000-4000-8000-000000000001';
const USER = 'b0000000-0000-4000-8000-000000000001';
const LINK = 'a-candidate-assessment-link-token-0123456789';

const snapshot = {
  name: 'Customer conversations',
  purpose: 'Handle a difficult customer',
  durationMinutes: 30,
  questions: [
    { id: ROLEPLAY_Q, responseType: 'AI_ROLEPLAY', scenarioId: 'scn-angry-customer', options: [] },
    { id: CHOICE_Q, responseType: 'MULTIPLE_CHOICE', scenarioId: null, options: [{ id: 'o1' }] },
  ],
};

let attempt;
function candidateAttempt(changes = {}) {
  attempt = {
    id: ATTEMPT,
    assessmentId: ASSESSMENT,
    assessmentVersion: 2,
    expiresAt: new Date(Date.now() + 86_400_000),
    startedAt: new Date(Date.now() - 5 * 60_000),
    submittedAt: null,
    extraTime: [],
    answers: { [CHOICE_Q]: 'o1' },
    roleplays: {},
    application: { id: APPLICATION, organisationId: ORG, vacancy: { jobRoleId: ROLE } },
    ...changes,
  };
}

const transcript = {
  library_item_id: ROLEPLAY_Q,
  item_type: 'ai_roleplay',
  transcript: [
    { role: 'persona', text: 'My order is late again.', created_at: '2026-12-27T10:00:00Z' },
    { role: 'participant', text: 'I am sorry, let me check.', created_at: '2026-12-27T10:00:20Z' },
  ],
  roleplay_id: 'rp-1',
  started_at: '2026-12-27T10:00:00Z',
  ended_at: '2026-12-27T10:05:00Z',
  source: { type: 'ai', model: 'claude', prompt_version: 't2.v1' },
};

beforeEach(() => {
  vi.resetAllMocks();
  candidateAttempt();
  prisma.organisation.findUnique.mockResolvedValue({ isActive: true, features: ['talent_assessment'] });
  prisma.candidateAssessment.findUnique.mockImplementation(async ({ where }) =>
    where.tokenHash === createHash('sha256').update(LINK).digest('hex') ? attempt : null,
  );
  prisma.candidateAssessment.findFirst.mockImplementation(async ({ where }) =>
    where.id === ATTEMPT ? attempt : null,
  );
  prisma.candidateAssessment.updateMany.mockResolvedValue({ count: 1 });
  prisma.orgAssessmentVersion.findUnique.mockResolvedValue({ snapshot });
  prisma.jobRole.findFirst.mockResolvedValue({
    id: ROLE,
    status: 'AGREED',
    profileGeneratedAt: new Date('2026-11-01T00:00:00Z'),
    updatedAt: new Date('2026-11-02T00:00:00Z'),
    skills: [
      { skillRef: null, name: 'Customer Empathy', requiredLevel: 4, isApproved: true },
      { skillRef: null, name: 'Unreviewed', requiredLevel: 3, isApproved: false },
    ],
  });
});

const session = () => request(app).post(`/api/ai/v1/talent/invites/${LINK}/session`);
async function candidateToken() {
  const res = await session();
  expect(res.status).toBe(200);
  return res.body.access_token;
}

describe('candidate session (BE-006)', () => {
  it("exchanges a running attempt's link for a token scoped to that attempt", async () => {
    const res = await session();
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatchObject({ token_type: 'Bearer', assessment_id: ATTEMPT });
    // 30 minutes, started 5 ago, plus 2 minutes' grace
    expect(res.body.expires_in).toBeGreaterThan(26 * 60);
    expect(res.body.expires_in).toBeLessThanOrEqual(27 * 60);
    const claims = jwt.decode(res.body.access_token);
    expect(claims).toMatchObject({
      sub: `candidate:${ATTEMPT}`,
      tenant_id: ORG,
      roles: ['candidate'],
      scope: `assessment:${ATTEMPT}`,
      token_use: 'candidate',
      aud: ['bcms', 'cfp-ai'],
      iss: 'bcms',
    });
    expect(jwt.decode(res.body.access_token, { complete: true }).header.alg).toBe('ES256');
  });

  it('needs a valid link, an organisation using AI, and an attempt in progress', async () => {
    expect((await request(app).post(`/api/ai/v1/talent/invites/${'x'.repeat(40)}/session`)).status).toBe(404);
    prisma.organisation.findUnique.mockResolvedValue({ isActive: true, features: [] });
    expect((await session()).status).toBe(404);
    prisma.organisation.findUnique.mockResolvedValue({ isActive: true, features: ['talent_assessment'] });
    candidateAttempt({ startedAt: null });
    expect((await session()).body.error.code).toBe('NOT_STARTED');
    candidateAttempt({ submittedAt: new Date() });
    expect((await session()).body.error.code).toBe('ALREADY_SUBMITTED');
    candidateAttempt({ startedAt: new Date(Date.now() - 40 * 60_000) });
    expect((await session()).status).toBe(410);
  });
});

describe('a candidate token on /api/ai/v1', () => {
  it('reads its own attempt as a recruitment assessment (BE-060), with no scores', async () => {
    const token = await candidateToken();
    const res = await request(app)
      .get(`/api/ai/v1/talent/assessments/${ATTEMPT}`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: ATTEMPT,
      type: 'recruitment',
      subject: { type: 'candidate', id: APPLICATION },
      role_id: ROLE,
      status: 'in_progress',
      library_item_ids: [ROLEPLAY_Q, CHOICE_Q],
      title: 'Customer conversations',
      objectives: ['Handle a difficult customer'],
    });
    expect(res.body.rubric).toEqual([
      expect.objectContaining({ skill_id: 'name:customer empathy', required_level: 4, score: null }),
    ]);
  });

  it('cannot read another attempt or anything else', async () => {
    const token = await candidateToken();
    const other = await request(app)
      .get('/api/ai/v1/talent/assessments/c0000000-0000-4000-8000-000000000009')
      .set('Authorization', `Bearer ${token}`);
    expect(other.status).toBe(404);
    const me = await request(app).get('/api/ai/v1/me').set('Authorization', `Bearer ${token}`);
    expect(me.status).toBe(403);
    expect(me.body.error.code).toBe('CANDIDATE_TOKEN_NOT_ALLOWED');
  });

  it("saves a role-play's transcript as the question's answer (BE-062)", async () => {
    const token = await candidateToken();
    const res = await request(app)
      .post(`/api/ai/v1/talent/assessments/${ATTEMPT}/responses`)
      .set('Authorization', `Bearer ${token}`)
      .send(transcript);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ library_item_id: ROLEPLAY_Q, roleplay_id: 'rp-1' });
    const { where, data } = prisma.candidateAssessment.updateMany.mock.calls[0][0];
    expect(where).toEqual({ id: ATTEMPT, submittedAt: null });
    expect(data.answers).toEqual({
      [CHOICE_Q]: 'o1',
      [ROLEPLAY_Q]: 'AI: My order is late again.\n\nParticipant: I am sorry, let me check.',
    });
    expect(data.roleplays[ROLEPLAY_Q]).toMatchObject({
      roleplayId: 'rp-1',
      transcript: [
        expect.objectContaining({ role: 'persona', createdAt: '2026-12-27T10:00:00Z' }),
        expect.anything(),
      ],
      source: transcript.source,
    });
  });

  it('only for a role-play question of the attempt, while it runs', async () => {
    const token = await candidateToken();
    const send = (body) =>
      request(app)
        .post(`/api/ai/v1/talent/assessments/${ATTEMPT}/responses`)
        .set('Authorization', `Bearer ${token}`)
        .send(body);
    expect((await send({ ...transcript, library_item_id: CHOICE_Q })).body.error.code).toBe('NOT_A_ROLEPLAY');
    expect((await send({ ...transcript, library_item_id: TALENT })).body.error.code).toBe('UNKNOWN_ITEM');
    expect((await send({ ...transcript, transcript: [] })).status).toBe(400);
    candidateAttempt({ submittedAt: new Date() });
    expect((await send(transcript)).body.error.code).toBe('ALREADY_SUBMITTED');
    expect(prisma.candidateAssessment.updateMany).not.toHaveBeenCalled();
  });
});

describe("an employee's own role-play (BE-062)", () => {
  function employee() {
    prisma.user.findUnique.mockResolvedValue({
      id: USER,
      organisationId: ORG,
      isSuperAdmin: false,
      isActive: true,
      organisation: { isActive: true, features: ['talent_assessment'] },
      role: { name: 'Staff', isSystem: false, permissions: [] },
      tokensValidAfter: null,
      revokedTokens: [],
    });
    return { Authorization: `Bearer ${signAccessToken({ id: USER, organisationId: ORG })}` };
  }

  it('keeps the transcript on their open assessment', async () => {
    prisma.talentAssessment.findFirst.mockResolvedValue({
      id: TALENT,
      status: 'assigned',
      roleplays: {},
      orgAssessmentId: ASSESSMENT,
      orgAssessmentVersion: 2,
    });
    prisma.talentAssessment.updateMany.mockResolvedValue({ count: 1 });
    const res = await request(app)
      .post(`/api/ai/v1/talent/assessments/${TALENT}/responses`)
      .set(employee())
      .send(transcript);
    expect(res.status).toBe(201);
    expect(prisma.talentAssessment.findFirst.mock.calls[0][0].where).toMatchObject({
      id: TALENT,
      employee: { userId: USER, removedAt: null },
    });
    const { data } = prisma.talentAssessment.updateMany.mock.calls[0][0];
    expect(data).toMatchObject({ status: 'in_progress', roleplays: { [ROLEPLAY_Q]: expect.any(Object) } });
  });

  it("is refused for someone else's assessment", async () => {
    prisma.talentAssessment.findFirst.mockResolvedValue(null);
    const res = await request(app)
      .post(`/api/ai/v1/talent/assessments/${TALENT}/responses`)
      .set(employee())
      .send(transcript);
    expect(res.status).toBe(404);
  });
});

describe('AI role-play questions (BE-082)', () => {
  const question = {
    title: 'Angry customer',
    text: 'Talk with a customer whose order is late.',
    competency: 'Customer Empathy',
    difficulty: 'INTERMEDIATE',
    responseType: 'AI_ROLEPLAY',
    rubric: 'Acknowledges the problem and offers a next step.',
  };

  it('organisation assessments take them, with a scenario and a marking guide', () => {
    expect(createOrgQuestionSchema.safeParse({ ...question, scenarioId: 'scn-1' }).success).toBe(true);
    expect(createOrgQuestionSchema.safeParse(question).error.issues[0].path).toEqual(['scenarioId']);
    expect(createOrgQuestionSchema.safeParse({ ...question, scenarioId: 'scn-1', rubric: 'x' }).success).toBe(
      false,
    );
  });

  it('master templates do not', () => {
    expect(createQuestionSchema.safeParse({ ...question, scenarioId: 'scn-1' }).success).toBe(false);
  });
});
