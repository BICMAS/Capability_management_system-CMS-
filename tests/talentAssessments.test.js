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
    delete: vi.fn(),
  });
  return {
    prisma: {
      user: model(),
      employee: model(),
      orgAssessment: model(),
      orgAssessmentVersion: model(),
      talentAssessment: model(),
      talentAssessmentReport: model(),
      $transaction: vi.fn(),
      $executeRaw: vi.fn(),
      $disconnect: vi.fn(),
    },
  };
});
vi.mock('../src/lib/mailer.js', () => ({ sendMail: vi.fn() }));

const { prisma } = await import('../src/lib/prisma.js');
const { createApp } = await import('../src/app.js');
const { signAccessToken } = await import('../src/lib/jwt.js');

const app = createApp();
const ORG = '11111111-1111-4111-8111-111111111111';
const USER = 'b0000000-0000-4000-8000-000000000009';
const TA = 'a0000000-0000-4000-8000-000000000001';
const LIB = 'a0000000-0000-4000-8000-000000000002';
const EMP = 'c0000000-0000-4000-8000-000000000001';
const EMP2 = 'c0000000-0000-4000-8000-000000000002';
const EMP3 = 'c0000000-0000-4000-8000-000000000003';
const ROLE = 'e0000000-0000-4000-8000-000000000001';
const Q1 = 'f0000000-0000-4000-8000-000000000001';
const Q2 = 'f0000000-0000-4000-8000-000000000002';
const O1 = '90000000-0000-4000-8000-000000000001';
const O2 = '90000000-0000-4000-8000-000000000002';
const O3 = '90000000-0000-4000-8000-000000000003';
const ROW1 = '80000000-0000-4000-8000-000000000001';
const ROW2 = '80000000-0000-4000-8000-000000000002';

function as({ permissions = [], features = ['talent_assessment'] } = {}) {
  const user = {
    id: USER,
    organisationId: ORG,
    isSuperAdmin: false,
    isActive: true,
    organisation: { isActive: true, features },
    role: { isSystem: false, permissions },
  };
  prisma.user.findUnique.mockImplementation(async ({ where }) => (where.id === user.id ? user : null));
  return { Authorization: `Bearer ${signAccessToken(user)}` };
}
const hr = () => as({ permissions: ['assessments.manage'] });
const employee = () => as();

const questions = [
  {
    id: Q1,
    title: 'Prioritising calls',
    text: 'Three customers call at once. Who do you help first?',
    responseType: 'SITUATIONAL_JUDGEMENT',
    competency: 'Customer focus',
    options: [
      { id: O1, text: 'The angriest', isCorrect: false },
      { id: O2, text: 'The most urgent', isCorrect: true },
    ],
  },
  {
    id: Q2,
    title: 'Refunds',
    text: 'Can you refund without a receipt?',
    responseType: 'TRUE_FALSE',
    competency: 'Policy knowledge',
    options: [{ id: O3, text: 'True', isCorrect: true }],
  },
];

const rubric = [
  {
    rowId: ROW1,
    skillKey: 'name:customer focus',
    name: 'Customer focus',
    requiredLevel: 4,
    score: null,
    scoreSource: null,
  },
  {
    rowId: ROW2,
    skillKey: 'ref:csmg',
    name: 'Complaint handling',
    requiredLevel: 3,
    score: null,
    scoreSource: null,
  },
];

function summary(overrides = {}) {
  return {
    id: TA,
    title: 'Customer Service Screening',
    type: 'development',
    status: 'assigned',
    dueAt: null,
    rubric,
    startedAt: null,
    submittedAt: null,
    createdAt: new Date('2026-12-20T09:00:00Z'),
    employee: { id: EMP, fullName: 'Ola Ola' },
    orgAssessment: { id: LIB, name: 'Customer Service Screening', _count: { questions: 2 } },
    _count: { reports: 0 },
    ...overrides,
  };
}

const forSubject = (overrides = {}) => ({
  id: TA,
  title: 'Customer Service Screening',
  type: 'development',
  status: 'assigned',
  dueAt: new Date('2026-12-31T23:59:59Z'),
  startedAt: null,
  orgAssessment: { purpose: 'Checks customer service judgement.', durationMinutes: 20, questions },
  ...overrides,
});

beforeEach(() => {
  vi.resetAllMocks();
  prisma.$executeRaw.mockResolvedValue(1);
  prisma.$transaction.mockImplementation(async (ops) => Promise.all(ops));
});

describe('Giving an assessment to employees', () => {
  const role = (overrides = {}) => ({
    id: ROLE,
    status: 'PUBLISHED',
    profileGeneratedAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
    skills: [
      { id: 's1', skillRef: null, name: 'Customer focus', requiredLevel: 4, isApproved: true },
      { id: 's2', skillRef: 'CSMG', name: 'Complaint handling', requiredLevel: 3, isApproved: true },
      { id: 's3', skillRef: null, name: 'Unreviewed', requiredLevel: 2, isApproved: false },
      { id: 's4', skillRef: null, name: 'No level', requiredLevel: null, isApproved: true },
    ],
    ...overrides,
  });

  it('builds the rubric from the job role and skips anyone who cannot take it', async () => {
    prisma.orgAssessment.findFirst.mockResolvedValue({
      id: LIB,
      name: 'Customer Service Screening',
      status: 'approved',
      _count: { questions: 2 },
    });
    prisma.employee.findMany.mockResolvedValue([
      { id: EMP, fullName: 'Ola Ola', jobRole: role() },
      { id: EMP2, fullName: 'Sam Lee', jobRole: null },
      { id: EMP3, fullName: 'Ada Obi', jobRole: role({ status: 'DRAFT' }) },
    ]);
    prisma.talentAssessment.findMany.mockResolvedValue([]);
    prisma.talentAssessment.create.mockResolvedValue(summary());

    const res = await request(app)
      .post('/api/v1/talent/assessments')
      .set(hr())
      .send({ orgAssessmentId: LIB, employeeIds: [EMP, EMP2, EMP3], dueAt: '2026-12-31' });

    expect(res.status).toBe(201);
    expect(res.body.assessments).toHaveLength(1);
    expect(res.body.assessments[0]).toMatchObject({
      id: TA,
      employee: { id: EMP, name: 'Ola Ola' },
      questionCount: 2,
    });
    expect(res.body.skipped).toEqual([
      { employeeId: EMP2, name: 'Sam Lee', reason: 'Has no job role' },
      { employeeId: EMP3, name: 'Ada Obi', reason: 'Their job role has no agreed skills profile' },
    ]);
    const data = prisma.talentAssessment.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      organisationId: ORG,
      orgAssessmentId: LIB,
      employeeId: EMP,
      jobRoleId: ROLE,
      roleProfileVersion: '2026-12-01T00:00:00.000Z',
      type: 'development',
      title: 'Customer Service Screening',
      dueAt: new Date('2026-12-31T23:59:59Z'),
      assignedById: USER,
    });
    // Only approved skills with a level.
    expect(data.rubric.map((r) => [r.skillKey, r.requiredLevel])).toEqual([
      ['name:customer focus', 4],
      ['ref:csmg', 3],
    ]);
  });

  it('skips someone who already has the same assessment open', async () => {
    prisma.orgAssessment.findFirst.mockResolvedValue({
      id: LIB,
      name: 'X',
      status: 'approved',
      _count: { questions: 2 },
    });
    prisma.employee.findMany.mockResolvedValue([{ id: EMP, fullName: 'Ola Ola', jobRole: role() }]);
    prisma.talentAssessment.findMany.mockResolvedValue([{ employeeId: EMP }]);
    const res = await request(app)
      .post('/api/v1/talent/assessments')
      .set(hr())
      .send({ orgAssessmentId: LIB, employeeIds: [EMP] });
    expect(res.status).toBe(201);
    expect(res.body.skipped[0].reason).toBe('Already has this assessment open');
    expect(prisma.talentAssessment.create).not.toHaveBeenCalled();
  });

  it('only gives approved assessments', async () => {
    prisma.orgAssessment.findFirst.mockResolvedValue({
      id: LIB,
      name: 'X',
      status: 'draft',
      _count: { questions: 2 },
    });
    const res = await request(app)
      .post('/api/v1/talent/assessments')
      .set(hr())
      .send({ orgAssessmentId: LIB, employeeIds: [EMP] });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('ASSESSMENT_NOT_APPROVED');
  });

  it('needs assessments.manage', async () => {
    const res = await request(app)
      .post('/api/v1/talent/assessments')
      .set(as({ permissions: ['assessments.view'] }))
      .send({ orgAssessmentId: LIB, employeeIds: [EMP] });
    expect(res.status).toBe(403);
  });

  it('needs the Talent Assessment feature', async () => {
    const res = await request(app)
      .get('/api/v1/talent/assessments')
      .set(as({ permissions: ['assessments.manage'], features: [] }));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FEATURE_NOT_ENABLED');
  });

  it('lists them for HR and cancels one not yet submitted', async () => {
    prisma.talentAssessment.findMany.mockResolvedValue([summary()]);
    const list = await request(app).get('/api/v1/talent/assessments?status=assigned').set(hr());
    expect(list.status).toBe(200);
    expect(list.body.assessments[0]).toMatchObject({ id: TA, status: 'assigned', reportCount: 0 });
    expect(prisma.talentAssessment.findMany.mock.calls[0][0].where).toEqual({
      organisationId: ORG,
      status: 'assigned',
    });

    prisma.talentAssessment.findFirst.mockResolvedValue({ id: TA, status: 'in_progress' });
    const cancel = await request(app).delete(`/api/v1/talent/assessments/${TA}`).set(hr());
    expect(cancel.status).toBe(204);
    expect(prisma.talentAssessment.delete).toHaveBeenCalledWith({ where: { id: TA } });
  });
});

describe('Taking an assessment', () => {
  it("lists the employee's own assessments (BE-072)", async () => {
    prisma.talentAssessment.findMany.mockResolvedValue([
      {
        id: TA,
        title: 'Screening',
        type: 'development',
        status: 'reviewed',
        dueAt: null,
        orgAssessment: { _count: { questions: 2 } },
      },
    ]);
    const res = await request(app).get('/api/v1/me/assessments').set(employee());
    expect(res.status).toBe(200);
    expect(res.body.assessments).toEqual([
      {
        assessment_id: TA,
        title: 'Screening',
        type: 'development',
        status: 'submitted',
        due_at: null,
        item_count: 2,
      },
    ]);
    expect(prisma.talentAssessment.findMany.mock.calls[0][0].where).toEqual({
      organisationId: ORG,
      employee: { userId: USER, removedAt: null },
    });
  });

  it('gives the questions without the answer key, and starts the assessment (BE-069)', async () => {
    prisma.talentAssessment.findFirst.mockResolvedValue(forSubject());
    const res = await request(app).get(`/api/v1/talent/assessments/${TA}/delivery`).set(employee());
    expect(res.status).toBe(200);
    expect(res.body.assessment).toMatchObject({
      assessment_id: TA,
      status: 'in_progress',
      objectives: ['Checks customer service judgement.'],
      due_at: '2026-12-31T23:59:59.000Z',
    });
    expect(res.body.assessment.items[0]).toEqual({
      item_id: Q1,
      type: 'situational_judgement',
      title: 'Prioritising calls',
      stem: 'Three customers call at once. Who do you help first?',
      competency: 'Customer focus',
      options: [
        { option_key: O1, text: 'The angriest' },
        { option_key: O2, text: 'The most urgent' },
      ],
      rating_scale: null,
      estimated_minutes: 10,
    });
    expect(JSON.stringify(res.body)).not.toContain('isCorrect');
    expect(prisma.talentAssessment.update.mock.calls[0][0].data).toMatchObject({ status: 'in_progress' });
  });

  it('gives the employee the version they were given, not a later revision', async () => {
    prisma.talentAssessment.findFirst.mockResolvedValue(
      forSubject({ orgAssessmentId: 'lib-1', orgAssessmentVersion: 1 }),
    );
    prisma.orgAssessmentVersion.findUnique.mockResolvedValue({
      snapshot: { purpose: 'Version 1 purpose.', durationMinutes: 20, questions: [questions[0]] },
    });
    const res = await request(app).get(`/api/v1/talent/assessments/${TA}/delivery`).set(employee());
    expect(prisma.orgAssessmentVersion.findUnique.mock.calls[0][0].where).toEqual({
      assessmentId_version: { assessmentId: 'lib-1', version: 1 },
    });
    expect(res.body.assessment.objectives).toEqual(['Version 1 purpose.']);
    expect(res.body.assessment.items.map((i) => i.item_id)).toEqual([Q1]);
  });

  it('is not found for anyone else', async () => {
    prisma.talentAssessment.findFirst.mockResolvedValue(null);
    const res = await request(app).get(`/api/v1/talent/assessments/${TA}/delivery`).set(employee());
    expect(res.status).toBe(404);
    expect(prisma.talentAssessment.findFirst.mock.calls[0][0].where).toMatchObject({
      employee: { userId: USER, removedAt: null },
    });
  });

  it('needs every question answered (BE-073)', async () => {
    prisma.talentAssessment.findFirst.mockResolvedValue(forSubject({ status: 'in_progress' }));
    const res = await request(app)
      .post(`/api/v1/talent/assessments/${TA}/responses`)
      .set(employee())
      .send({ responses: [{ item_id: Q1, selected_option_key: O2 }] });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('RESPONSES_INCOMPLETE');
    expect(res.body.error.details).toEqual({ missing: ['Refunds'] });
  });

  describe('with a written question', () => {
    const Q3 = 'f0000000-0000-4000-8000-000000000003';
    const writtenQ = {
      id: Q3,
      title: 'A hard call',
      text: 'Describe a difficult customer call and what you did.',
      responseType: 'WRITTEN',
      competency: 'Customer focus',
      rubric: 'Names the problem, the action and the result.',
      options: [],
    };
    const assessor = () => as({ permissions: ['assessments.view'] });
    const withWritten = (o) =>
      forSubject({
        orgAssessment: { purpose: '', durationMinutes: 30, questions: [...questions, writtenQ] },
        ...o,
      });

    it('delivers it as a scenario item with no options', async () => {
      prisma.talentAssessment.findFirst.mockResolvedValue(withWritten());
      const res = await request(app).get(`/api/v1/talent/assessments/${TA}/delivery`).set(employee());
      expect(res.body.assessment.items[2]).toMatchObject({ item_id: Q3, type: 'scenario', options: null });
    });

    it('needs written text for it', async () => {
      prisma.talentAssessment.findFirst.mockResolvedValue(withWritten({ status: 'in_progress' }));
      const answered = [
        { item_id: Q1, selected_option_key: O2 },
        { item_id: Q2, selected_option_key: O3 },
      ];
      const missing = await request(app)
        .post(`/api/v1/talent/assessments/${TA}/responses`)
        .set(employee())
        .send({ responses: [...answered, { item_id: Q3, response_text: '  ' }] });
      expect(missing.status).toBe(422);
      expect(missing.body.error.details).toEqual({ missing: ['A hard call'] });
      const done = await request(app)
        .post(`/api/v1/talent/assessments/${TA}/responses`)
        .set(employee())
        .send({ responses: [...answered, { item_id: Q3, response_text: 'I listened first.' }] });
      expect(done.status).toBe(200);
    });

    it('gives the AI service its rubric and no options (BE-068)', async () => {
      prisma.talentAssessment.findFirst.mockResolvedValue({
        rubric,
        orgAssessment: { questions: [writtenQ] },
      });
      const res = await request(app).get(`/api/ai/v1/talent/assessments/${TA}/items`).set(assessor());
      expect(res.body.items[0]).toMatchObject({
        type: 'scenario',
        options: null,
        rubric: 'Names the problem, the action and the result.',
      });
    });
  });

  it('refuses an option from another question', async () => {
    prisma.talentAssessment.findFirst.mockResolvedValue(forSubject({ status: 'in_progress' }));
    const res = await request(app)
      .post(`/api/v1/talent/assessments/${TA}/responses`)
      .set(employee())
      .send({ responses: [{ item_id: Q1, selected_option_key: O3 }] });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('UNKNOWN_OPTION');
  });

  it('records the answers and submits', async () => {
    prisma.talentAssessment.findFirst.mockResolvedValue(forSubject({ status: 'in_progress' }));
    const res = await request(app)
      .post(`/api/v1/talent/assessments/${TA}/responses`)
      .set(employee())
      .send({
        responses: [
          { item_id: Q1, selected_option_key: O2, response_text: ' Urgent first ' },
          { item_id: Q2, selected_option_key: O3 },
        ],
      });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('submitted');
    expect(prisma.talentAssessment.update.mock.calls[0][0].data).toMatchObject({
      status: 'submitted',
      responses: {
        [Q1]: { optionId: O2, text: 'Urgent first', rating: null },
        [Q2]: { optionId: O3, text: null, rating: null },
      },
    });
  });

  it('cannot be submitted twice', async () => {
    prisma.talentAssessment.findFirst.mockResolvedValue(forSubject({ status: 'submitted' }));
    const res = await request(app)
      .post(`/api/v1/talent/assessments/${TA}/responses`)
      .set(employee())
      .send({ responses: [] });
    expect(res.status).toBe(409);
  });
});

describe('Scoring and reports', () => {
  it('saves a confirmed score (BE-063), and is reviewed once every row is scored', async () => {
    prisma.talentAssessment.findFirst.mockResolvedValue({
      id: TA,
      status: 'submitted',
      rubric: [{ ...rubric[0] }, { ...rubric[1], score: 3, scoreSource: 'human' }],
    });
    prisma.talentAssessment.update.mockImplementation(async ({ data }) => summary(data));
    const res = await request(app).patch(`/api/v1/talent/assessments/${TA}/rubric/${ROW1}`).set(hr()).send({
      score: 4,
      score_source: 'ai_accepted',
      comment: 'Clear reasoning',
      ai_scoring_set_id: 'set-1',
    });
    expect(res.status).toBe(200);
    const data = prisma.talentAssessment.update.mock.calls[0][0].data;
    expect(data.status).toBe('reviewed');
    expect(data.rubric[0]).toMatchObject({
      score: 4,
      scoreSource: 'ai_accepted',
      comment: 'Clear reasoning',
      scoredById: USER,
    });
    expect(res.body.assessment.rubric[0]).toMatchObject({ score: 4, scoreSource: 'ai_accepted' });
  });

  it('cannot score before the employee submits', async () => {
    prisma.talentAssessment.findFirst.mockResolvedValue({ id: TA, status: 'in_progress', rubric });
    const res = await request(app)
      .patch(`/api/v1/talent/assessments/${TA}/rubric/${ROW1}`)
      .set(hr())
      .send({ score: 4 });
    expect(res.status).toBe(409);
  });

  it('attaches an accepted report (BE-067)', async () => {
    prisma.talentAssessment.findFirst.mockResolvedValue({ id: TA, status: 'reviewed' });
    prisma.talentAssessmentReport.create.mockResolvedValue({
      id: 'r1',
      createdAt: new Date('2026-12-22T10:00:00Z'),
    });
    const res = await request(app)
      .post(`/api/v1/talent/assessments/${TA}/reports`)
      .set(hr())
      .send({ report: { summary: 'Strong judgement' }, source: { type: 'ai', draft_id: 'd1' } });
    expect(res.status).toBe(201);
    expect(res.body.report).toEqual({ id: 'r1', created_at: '2026-12-22T10:00:00.000Z' });
    expect(prisma.talentAssessmentReport.create.mock.calls[0][0].data).toMatchObject({
      talentAssessmentId: TA,
      report: { summary: 'Strong judgement' },
      createdById: USER,
    });
  });
});

describe('What the AI service reads', () => {
  const assessor = () => as({ permissions: ['assessments.view'] });

  it('gives the record and rubric (BE-060)', async () => {
    prisma.talentAssessment.findFirst.mockResolvedValue({
      id: TA,
      type: 'development',
      title: 'Screening',
      status: 'submitted',
      employeeId: EMP,
      jobRoleId: ROLE,
      roleProfileVersion: '2026-12-01T00:00:00.000Z',
      rubric,
      assignedById: USER,
      createdAt: new Date('2026-12-20T09:00:00Z'),
      orgAssessment: { purpose: '', questions: [{ id: Q1 }, { id: Q2 }] },
    });
    const res = await request(app).get(`/api/ai/v1/talent/assessments/${TA}`).set(assessor());
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      id: TA,
      type: 'development',
      subject: { type: 'employee', id: EMP },
      role_id: ROLE,
      role_profile_version: '2026-12-01T00:00:00.000Z',
      status: 'submitted',
      rubric_version: '2026-12-20T09:00:00.000Z',
      rubric: [
        { row_id: ROW1, skill_id: 'name:customer focus', required_level: 4, score: null, score_source: null },
        { row_id: ROW2, skill_id: 'ref:csmg', required_level: 3, score: null, score_source: null },
      ],
      library_item_ids: [Q1, Q2],
      created_by: USER,
      title: 'Screening',
      objectives: [],
    });
  });

  it('gives the submitted responses (BE-061)', async () => {
    prisma.talentAssessment.findFirst.mockResolvedValue({
      submittedAt: new Date('2026-12-21T09:00:00Z'),
      responses: { [Q1]: { optionId: O2, text: 'Urgent first', rating: null } },
      orgAssessment: { questions: [{ id: Q1, responseType: 'SITUATIONAL_JUDGEMENT' }] },
    });
    const res = await request(app).get(`/api/ai/v1/talent/assessments/${TA}/responses`).set(assessor());
    expect(res.body).toEqual({
      items: [
        {
          item_id: Q1,
          library_item_id: Q1,
          item_type: 'situational_judgement',
          response_text: 'Urgent first',
          file_ids: [],
          submitted_at: '2026-12-21T09:00:00.000Z',
          respondent: 'subject',
          selected_option_key: O2,
          rating: null,
        },
      ],
      next_cursor: null,
    });
  });

  it('gives the questions with the answer key, matched to the rubric (BE-068)', async () => {
    prisma.talentAssessment.findFirst.mockResolvedValue({ rubric, orgAssessment: { questions } });
    const res = await request(app).get(`/api/ai/v1/talent/assessments/${TA}/items`).set(assessor());
    expect(res.body.items[0]).toMatchObject({
      library_item_id: Q1,
      skill_ids: ['name:customer focus'],
      target_level: 4,
      options: [
        { option_key: O1, text: 'The angriest', score: 1, indicator_ids: [] },
        { option_key: O2, text: 'The most urgent', score: 5, indicator_ids: [] },
      ],
    });
    // No rubric skill called "Policy knowledge".
    expect(res.body.items[1]).toMatchObject({ skill_ids: [], target_level: null });
  });

  it('is not found for someone who cannot see assessments', async () => {
    const res = await request(app).get(`/api/ai/v1/talent/assessments/${TA}`).set(employee());
    expect(res.status).toBe(404);
    expect(prisma.talentAssessment.findFirst).not.toHaveBeenCalled();
  });
});
