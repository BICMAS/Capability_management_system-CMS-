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
  });
  return {
    prisma: {
      user: model(),
      department: model(),
      employee: model(),
      assessmentCycle: model(),
      assessment: model(),
      assessmentItem: model(),
      assessmentEvent: model(),
      employeeCapability: { upsert: vi.fn() },
      notification: model(),
      verification: model(),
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
const { periodOf } = await import('../src/modules/assessments/cycles.service.js');
const { addWorkingDays } = await import('../src/modules/assessments/assessments.service.js');

const app = createApp();
const ORG = '11111111-1111-4111-8111-111111111111';
const REVIEWER = 'b0000000-0000-4000-8000-000000000001';
const EMPLOYEE_USER = 'b0000000-0000-4000-8000-000000000002';
const A = 'a0000000-0000-4000-8000-000000000001';
const ITEM = 'a1000000-0000-4000-8000-000000000001';

function as({ id = REVIEWER, permissions = [], features = ['assessments'] } = {}) {
  const user = {
    id,
    organisationId: ORG,
    isSuperAdmin: false,
    isActive: true,
    firstName: 'Rae',
    lastName: 'Viewer',
    organisation: { isActive: true, features },
    role: { isSystem: false, permissions },
  };
  prisma.user.findUnique.mockImplementation(async ({ where }) => (where.id === id ? user : null));
  return { Authorization: `Bearer ${signAccessToken(user)}` };
}

const dbAssessment = (o = {}) => ({
  id: A,
  organisationId: ORG,
  cycleId: 'c',
  employeeId: 'e',
  jobRoleId: 'j',
  employeeName: 'Marcus Chen',
  departmentName: 'IT',
  jobRoleTitle: 'Platform Engineer',
  profileVersion: null,
  reviewerUserId: REVIEWER,
  submittedAt: new Date(),
  releasedAt: null,
  cycle: {
    id: 'c',
    name: 'Q4',
    period: 'Oct - Dec 2026',
    status: 'ACTIVE',
    startsOn: new Date('2026-01-01'),
    endsOn: new Date('2099-12-31'),
    verifyBy: new Date('2099-12-31'),
    evidenceRequiredFrom: null,
    interviewMinutes: 15,
  },
  reviewer: { id: REVIEWER, firstName: 'Rae', lastName: 'Viewer' },
  employee: { id: 'e', userId: EMPLOYEE_USER },
  items: [
    {
      id: ITEM,
      skillKey: 'name:incident response',
      name: 'Incident Response',
      category: 'technical',
      requiredLevel: 4,
      essential: true,
      selfLevel: 4,
      written: null,
      recommendation: null,
      current: {
        id: 'v',
        decision: 'VERIFIED',
        level: 5,
        feedback: 'Good',
        late: false,
        createdAt: new Date(),
        by: null,
      },
      verifications: [
        {
          id: 'v',
          decision: 'VERIFIED',
          level: 5,
          feedback: 'Good',
          late: false,
          createdAt: new Date(),
          by: null,
        },
      ],
      evidence: [],
    },
  ],
  evidence: [],
  events: [],
  ...o,
});

beforeEach(() => vi.resetAllMocks());

describe('cycles', () => {
  it('splits the year into equal blocks', () => {
    expect(periodOf(2027, 4, 2)).toEqual({
      period: 'Apr - Jun 2027',
      verificationDeadline: new Date('2027-06-30'),
    });
    expect(periodOf(2027, 1, 1).period).toBe('Jan - Dec 2027');
    expect(periodOf(2027, 3, 3).verificationDeadline).toEqual(new Date('2027-12-31'));
  });

  it('needs the assessments feature', async () => {
    const res = await request(app)
      .get('/api/v1/assessment-cycles')
      .set(as({ features: [] }));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FEATURE_NOT_ENABLED');
  });

  it('needs assessments.manage to create a cycle', async () => {
    const res = await request(app)
      .post('/api/v1/assessment-cycles')
      .set(as())
      .send({ name: 'Q1 review', scope: 'all', year: 2027, cyclesPerYear: 4, number: 1 });
    expect(res.status).toBe(403);
  });

  it('keeps number within cyclesPerYear', async () => {
    const res = await request(app)
      .post('/api/v1/assessment-cycles')
      .set(as({ permissions: ['assessments.manage'] }))
      .send({ name: 'Q5 review', scope: 'all', year: 2027, cyclesPerYear: 4, number: 5 });
    expect(res.status).toBe(400);
  });
});

describe('assessments', () => {
  it('hides decisions from the employee until release', async () => {
    prisma.assessment.findFirst.mockResolvedValue(dbAssessment());
    const res = await request(app)
      .get(`/api/v1/assessments/${A}`)
      .set(as({ id: EMPLOYEE_USER }));
    expect(res.status).toBe(200);
    expect(res.body.assessment.items[0].decision).toBeNull();
    expect(res.body.assessment.items[0].history).toEqual([]);
    expect(res.body.assessment.viewer).toEqual({
      isEmployee: true,
      isReviewer: false,
      isSecondReviewer: false,
      canSeeAll: false,
    });
  });

  it('shows the reviewer the decision', async () => {
    prisma.assessment.findFirst.mockResolvedValue(dbAssessment());
    const res = await request(app).get(`/api/v1/assessments/${A}`).set(as());
    expect(res.body.assessment.items[0].decision).toMatchObject({ decision: 'verified', level: 5 });
  });

  it('answers 404 to anyone unrelated', async () => {
    prisma.assessment.findFirst.mockResolvedValue(dbAssessment());
    const res = await request(app)
      .get(`/api/v1/assessments/${A}`)
      .set(as({ id: 'b0000000-0000-4000-8000-000000000009' }));
    expect(res.status).toBe(404);
  });

  it('needs a level below required and a next action for not verified', async () => {
    prisma.assessment.findFirst.mockResolvedValue(dbAssessment());
    const path = `/api/v1/assessments/${A}/items/${encodeURIComponent('name:incident response')}/decision`;
    let res = await request(app)
      .post(path)
      .set(as())
      .send({ decision: 'not_verified', level: 4, feedback: 'x' });
    expect(res.body.error.code).toBe('LEVEL_NOT_BELOW_REQUIRED');
    res = await request(app).post(path).set(as()).send({ decision: 'not_verified', level: 2, feedback: 'x' });
    expect(res.body.error.code).toBe('NEXT_ACTION_REQUIRED');
    res = await request(app)
      .post(path)
      .set(as())
      .send({ decision: 'more_evidence', level: 2, feedback: 'x' });
    expect(res.body.error.code).toBe('NO_LEVEL_FOR_MORE_EVIDENCE');
  });

  it('needs a reason when the level differs from the recommendation', async () => {
    const a = dbAssessment();
    a.items[0].recommendation = { level: 5 };
    prisma.assessment.findFirst.mockResolvedValue(a);
    const res = await request(app)
      .post(`/api/v1/assessments/${A}/items/${ITEM}/decision`)
      .set(as())
      .send({ decision: 'verified', level: 4, feedback: 'Solid' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('ADJUSTMENT_REASON_REQUIRED');
  });

  it('only lets the reviewer decide', async () => {
    prisma.assessment.findFirst.mockResolvedValue(dbAssessment());
    const res = await request(app)
      .post(`/api/v1/assessments/${A}/items/${ITEM}/decision`)
      .set(as({ id: 'b0000000-0000-4000-8000-000000000009', permissions: ['assessments.view'] }))
      .send({ decision: 'verified', feedback: 'Solid' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('NOT_REVIEWER');
  });

  it('lists what stops submission', async () => {
    const a = dbAssessment({ submittedAt: null });
    a.cycle.evidenceRequiredFrom = 4;
    a.items.push({ ...a.items[0], id: 'i2', skillKey: 'name:excel', name: 'Excel', selfLevel: null });
    prisma.assessment.findFirst.mockResolvedValue(a);
    const res = await request(app)
      .post(`/api/v1/assessments/${A}/submit`)
      .set(as({ id: EMPLOYEE_USER }));
    expect(res.status).toBe(422);
    expect(res.body.error.details.problems).toEqual([
      'Rate yourself on "Excel"',
      'Add evidence for "Incident Response" (rated 4)',
    ]);
  });
});

describe('stage 2', () => {
  const CYCLE = 'c1000000-0000-4000-8000-000000000001';
  const manager = () => as({ permissions: ['assessments.manage'] });
  const dbCycle = (o = {}) => ({
    id: CYCLE,
    name: 'Q4',
    departmentId: null,
    year: 2026,
    cyclesPerYear: 4,
    number: 4,
    period: 'Oct - Dec 2026',
    verificationDeadline: new Date('2026-12-31'),
    status: 'ACTIVE',
    startsOn: null,
    endsOn: null,
    verifyBy: null,
    interviewMinutes: 15,
    evidenceRequiredFrom: null,
    excluded: [],
    activatedAt: null,
    closedAt: null,
    calibrationNote: null,
    calibratedById: null,
    calibratedAt: null,
    createdAt: new Date(),
    _count: { assessments: 2 },
    ...o,
  });

  it('needs calibration before release', async () => {
    prisma.assessmentCycle.findFirst.mockResolvedValue(dbCycle());
    const res = await request(app).post(`/api/v1/assessment-cycles/${CYCLE}/release`).set(manager());
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('CALIBRATION_REQUIRED');
  });

  it('releases only complete assessments and copies levels to capabilities', async () => {
    prisma.assessmentCycle.findFirst.mockResolvedValue(dbCycle({ calibratedAt: new Date() }));
    const item = (o) => ({ skillKey: 'name:a', name: 'A', selfLevel: 4, selfRatedAt: new Date(), ...o });
    prisma.assessment.findMany.mockResolvedValue([
      {
        id: 'a1',
        organisationId: ORG,
        employeeId: 'e1',
        employeeName: 'Ready',
        submittedAt: new Date(),
        reviewerUserId: REVIEWER,
        items: [
          item({ current: { decision: 'VERIFIED', level: 5 } }),
          item({ skillKey: 'name:b', current: { decision: 'MORE_EVIDENCE', level: null } }),
        ],
      },
      { id: 'a2', employeeName: 'Undecided', submittedAt: new Date(), items: [item({ current: null })] },
      { id: 'a3', employeeName: 'Not started', submittedAt: null, items: [] },
    ]);
    prisma.$transaction.mockImplementation(async (fn) => fn(prisma));
    prisma.assessment.updateMany.mockResolvedValue({ count: 1 });
    prisma.employee.findMany.mockResolvedValue([{ id: 'e1', userId: 'u1' }]);
    const res = await request(app).post(`/api/v1/assessment-cycles/${CYCLE}/release`).set(manager());
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      released: 1,
      skipped: [
        { assessmentId: 'a2', name: 'Undecided', reason: 'Some skills have no decision yet' },
        { assessmentId: 'a3', name: 'Not started', reason: 'Self-assessment not submitted' },
      ],
    });
    const upserts = prisma.employeeCapability.upsert.mock.calls.map((c) => c[0].update);
    expect(upserts[0]).toMatchObject({ verifiedLevel: 5, selfAssessedLevel: 4 });
    expect(upserts[1].verifiedLevel).toBeUndefined();
    expect(prisma.notification.createMany.mock.calls[0][0].data).toEqual([
      expect.objectContaining({ userId: 'u1', kind: 'results_released', link: '/assessments/a1' }),
    ]);
  });

  it('keeps an extension between endsOn and verifyBy', async () => {
    const a = dbAssessment({ submittedAt: null });
    a.cycle.endsOn = new Date('2099-01-31');
    a.cycle.verifyBy = new Date('2099-02-28');
    prisma.assessment.findFirst.mockResolvedValue(a);
    const res = await request(app)
      .post(`/api/v1/assessments/${A}/extension`)
      .set(as())
      .send({ until: '2099-03-01', reason: 'Leave' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('EXTENSION_OUT_OF_RANGE');
  });
});

describe('stage 3', () => {
  const released = (o = {}) => dbAssessment({ releasedAt: new Date(), ...o });

  it('counts working days, skipping weekends', () => {
    expect(addWorkingDays(new Date('2026-12-16T15:00:00Z'), 10)).toBe('2026-12-30');
    expect(addWorkingDays(new Date('2026-12-18T09:00:00Z'), 1)).toBe('2026-12-21');
  });

  it('closes disagreements 10 working days after release', async () => {
    prisma.assessment.findFirst.mockResolvedValue(released({ releasedAt: new Date('2026-01-02') }));
    const res = await request(app)
      .post(`/api/v1/assessments/${A}/items/${ITEM}/disagreement`)
      .set(as({ id: EMPLOYEE_USER }))
      .send({ reason: 'The level does not reflect my work this year' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('DISAGREEMENT_WINDOW_CLOSED');
  });

  it('lets the second reviewer see the assessment', async () => {
    const a = released();
    a.items[0].disagreementAt = new Date();
    a.items[0].disagreementReviewerId = 'b0000000-0000-4000-8000-000000000007';
    prisma.assessment.findFirst.mockResolvedValue(a);
    const res = await request(app)
      .get(`/api/v1/assessments/${A}`)
      .set(as({ id: 'b0000000-0000-4000-8000-000000000007' }));
    expect(res.status).toBe(200);
    expect(res.body.assessment.viewer.isSecondReviewer).toBe(true);
  });

  it('records an upheld outcome when the level stays', async () => {
    const SECOND = 'b0000000-0000-4000-8000-000000000007';
    const a = released();
    Object.assign(a.items[0], { disagreementAt: new Date(), disagreementReviewerId: SECOND });
    prisma.assessment.findFirst.mockResolvedValue(a);
    prisma.$transaction.mockImplementation(async (fn) => fn(prisma));
    prisma.verification.create.mockResolvedValue({ id: 'v2' });
    await request(app)
      .post(`/api/v1/assessments/${A}/items/${ITEM}/disagreement/decision`)
      .set(as({ id: SECOND }))
      .send({ decision: 'verified', level: 5, feedback: 'Level 5 stands' });
    expect(prisma.verification.create.mock.calls[0][0].data).toMatchObject({ secondReview: true, level: 5 });
    expect(prisma.assessmentItem.update.mock.calls[0][0].data).toMatchObject({
      disagreementOutcome: 'upheld',
    });
  });
});
