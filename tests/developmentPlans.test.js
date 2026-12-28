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
    delete: vi.fn(),
  });
  const prisma = {
    user: model(),
    employee: model(),
    jobRoleSkill: model(),
    skill: model(),
    learningResource: model(),
    trainingItem: model(),
    goal: model(),
    developmentPlan: model(),
    developmentPlanAction: model(),
    notification: model(),
    $transaction: vi.fn(),
    $executeRaw: vi.fn(),
    $disconnect: vi.fn(),
  };
  prisma.$transaction.mockImplementation(async (fn) => fn(prisma));
  return { prisma };
});
vi.mock('../src/lib/mailer.js', () => ({ sendMail: vi.fn() }));

const { prisma } = await import('../src/lib/prisma.js');
const { createApp } = await import('../src/app.js');
const { signAccessToken } = await import('../src/lib/jwt.js');

const app = createApp();
const ORG = '11111111-1111-4111-8111-111111111111';
const USER = 'b0000000-0000-4000-8000-000000000009';
const EMP_USER = 'b0000000-0000-4000-8000-000000000001';
const MANAGER = 'c0000000-0000-4000-8000-000000000009';
const EMP = 'c0000000-0000-4000-8000-000000000001';
const ROLE = 'e0000000-0000-4000-8000-000000000001';
const RES = 'd0000000-0000-4000-8000-000000000001';
const PLAN = 'a0000000-0000-4000-8000-000000000001';
const GOAL = 'a1000000-0000-4000-8000-000000000001';
const ACT1 = 'a2000000-0000-4000-8000-000000000001';
const ACT2 = 'a2000000-0000-4000-8000-000000000002';
const TRAIN = 'a3000000-0000-4000-8000-000000000001';

function as({ permissions = [], features = ['ld_library'] } = {}) {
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

const employeeRecord = {
  id: EMP,
  organisationId: ORG,
  jobRoleId: ROLE,
  managerId: MANAGER,
  userId: EMP_USER,
  fullName: 'Ana Diaz',
};

/** The caller is the employee's line manager unless told otherwise. */
function people({ caller = MANAGER } = {}) {
  prisma.employee.findFirst.mockImplementation(async ({ where }) => {
    if (where.userId) return caller ? { id: caller, jobRoleId: null } : null;
    if (where.id === EMP) return employeeRecord;
    return null;
  });
  prisma.jobRoleSkill.findMany.mockResolvedValue([{ name: 'Customer focus', skillRef: null }]);
  prisma.skill.findMany.mockResolvedValue([]);
}

const body = (o = {}) => ({
  employee_id: EMP,
  owner_id: EMP,
  role_id: ROLE,
  role_profile_version: 'v3',
  start_date: '2027-01-04',
  end_date: '2027-06-30',
  objectives: ['Handle escalations alone'],
  goals: [
    {
      skill_id: 'name:customer focus',
      from_level: 2,
      to_level: 4,
      priority: 'critical',
      objective: 'Resolve escalated complaints without help',
      due_date: '2027-05-31',
      expected_outcomes: ['Fewer escalations'],
      success_indicator_ids: ['name:customer focus#L4'],
      milestones: [{ title: 'Shadow a senior', due_date: '2027-02-01', measure: 'Two sessions' }],
      actions: [
        {
          type: 'learning',
          title: 'Customer service course',
          catalogue_item_id: RES,
          due_date: '2027-03-01',
        },
        { type: 'workplace_practice', title: 'Take the next escalation', due_date: '2027-04-01' },
      ],
    },
  ],
  source: { type: 'ai', draft_id: 'draft-1', model: 'claude', prompt_version: 'p1' },
  ...o,
});

const at = new Date('2027-01-04T09:00:00.000Z');
function storedPlan(o = {}) {
  return {
    id: PLAN,
    organisationId: ORG,
    employeeId: EMP,
    ownerEmployeeId: EMP,
    jobRoleId: ROLE,
    profileVersion: 'v3',
    startDate: new Date('2027-01-04T00:00:00Z'),
    endDate: new Date('2027-06-30T00:00:00Z'),
    objectives: ['Handle escalations alone'],
    status: 'active',
    source: { type: 'ai', draft_id: 'draft-1' },
    history: [],
    createdAt: at,
    updatedAt: at,
    goals: [
      {
        id: GOAL,
        skillKey: 'name:customer focus',
        skillName: 'Customer focus',
        status: 'active',
        fromLevel: 2,
        targetLevel: 4,
        priority: 'critical',
        description: 'Resolve escalated complaints without help',
        dueDate: new Date('2027-05-31T00:00:00Z'),
        progress: 0,
        expectedOutcomes: [],
        successIndicatorIds: [],
        milestones: null,
        planActions: [
          {
            id: ACT1,
            type: 'learning',
            title: 'Customer service course',
            description: '',
            resourceId: RES,
            scenarioId: null,
            successIndicatorIds: [],
            dueDate: new Date('2027-03-01T00:00:00Z'),
            status: 'not_started',
            trainingItemId: TRAIN,
            trainingItem: { status: 'completed' },
          },
          {
            id: ACT2,
            type: 'workplace_practice',
            title: 'Take the next escalation',
            description: '',
            resourceId: null,
            scenarioId: null,
            successIndicatorIds: [],
            dueDate: null,
            status: 'in_progress',
            trainingItemId: null,
            trainingItem: null,
          },
        ],
      },
    ],
    ...o,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  prisma.$transaction.mockImplementation(async (fn) => fn(prisma));
});

describe('POST /api/v1/development-plans (BE-052)', () => {
  function saving() {
    people();
    prisma.learningResource.findMany.mockResolvedValue([{ id: RES, title: 'Customer Service Essentials' }]);
    prisma.developmentPlan.create.mockResolvedValue({ id: PLAN });
    prisma.goal.create.mockImplementation(async ({ data }) => ({ id: GOAL, ...data }));
    prisma.trainingItem.create.mockResolvedValue({ id: TRAIN });
    prisma.developmentPlanAction.create.mockImplementation(async ({ data }) => ({ id: ACT1, ...data }));
    prisma.developmentPlan.findFirst.mockResolvedValue(storedPlan());
  }

  it("saves the line manager's accepted plan: goals, actions and training", async () => {
    saving();
    const res = await request(app).post('/api/v1/development-plans').set(as()).send(body());

    expect(res.status).toBe(201);
    expect(prisma.developmentPlan.updateMany).toHaveBeenCalledWith({
      where: { organisationId: ORG, employeeId: EMP, status: 'active' },
      data: { status: 'archived' },
    });
    expect(prisma.developmentPlan.create.mock.calls[0][0].data).toMatchObject({
      organisationId: ORG,
      employeeId: EMP,
      ownerEmployeeId: EMP,
      jobRoleId: ROLE,
      profileVersion: 'v3',
      objectives: ['Handle escalations alone'],
      source: { type: 'ai', draft_id: 'draft-1', model: 'claude', prompt_version: 'p1' },
      createdById: USER,
    });
    expect(prisma.goal.create.mock.calls[0][0].data).toMatchObject({
      planId: PLAN,
      employeeId: EMP,
      title: 'Reach level 4 in Customer focus',
      description: 'Resolve escalated complaints without help',
      skillKey: 'name:customer focus',
      skillName: 'Customer focus',
      targetLevel: 4,
      fromLevel: 2,
      priority: 'critical',
      milestones: [{ title: 'Shadow a senior', dueDate: '2027-02-01', measure: 'Two sessions' }],
    });
    // Only the action with a learning resource gets a training item.
    expect(prisma.trainingItem.create).toHaveBeenCalledTimes(1);
    expect(prisma.trainingItem.create.mock.calls[0][0].data).toMatchObject({
      employeeId: EMP,
      resourceId: RES,
      title: 'Customer Service Essentials',
      skillKey: 'name:customer focus',
      assignedById: USER,
    });
    const actions = prisma.developmentPlanAction.create.mock.calls.map((c) => c[0].data);
    expect(actions.map((a) => [a.title, a.trainingItemId])).toEqual([
      ['Customer service course', TRAIN],
      ['Take the next escalation', null],
    ]);
    expect(prisma.notification.createMany.mock.calls[0][0].data[0]).toMatchObject({
      userId: EMP_USER,
      kind: 'development_plan',
      link: `/growth/${EMP}`,
    });

    // The answer is the plan as the AI service reads it.
    const { plan } = res.body;
    expect(plan).toMatchObject({ id: PLAN, employee_id: EMP, status: 'active', owner_id: EMP });
    expect(plan.goals[0]).toMatchObject({
      id: GOAL,
      skill_id: 'name:customer focus',
      from_level: 2,
      to_level: 4,
      progress_pct: 50,
    });
    expect(plan.goals[0].actions.map((a) => [a.id, a.status, a.catalogue_item_id])).toEqual([
      [ACT1, 'done', RES],
      [ACT2, 'in_progress', null],
    ]);
  });

  it('lets someone with learning.manage save a plan for anyone', async () => {
    saving();
    people({ caller: null });
    const res = await request(app)
      .post('/api/v1/development-plans')
      .set(as({ permissions: ['learning.manage'] }))
      .send(body());
    expect(res.status).toBe(201);
  });

  it("refuses someone who is not the employee's manager", async () => {
    people({ caller: 'c0000000-0000-4000-8000-000000000777' });
    const res = await request(app).post('/api/v1/development-plans').set(as()).send(body());
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('NOT_THEIR_MANAGER');
    expect(prisma.developmentPlan.create).not.toHaveBeenCalled();
  });

  it('refuses a learning resource that is not in the library', async () => {
    people();
    prisma.learningResource.findMany.mockResolvedValue([]);
    const res = await request(app).post('/api/v1/development-plans').set(as()).send(body());
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('CATALOGUE_ITEM_NOT_FOUND');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("refuses a skill outside the employee's profile and the library", async () => {
    people();
    prisma.learningResource.findMany.mockResolvedValue([{ id: RES, title: 'Course' }]);
    const plan = body();
    plan.goals[0].skill_id = 'name:juggling';
    const res = await request(app).post('/api/v1/development-plans').set(as()).send(plan);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('UNKNOWN_SKILL');
  });

  it('checks the body', async () => {
    const res = await request(app)
      .post('/api/v1/development-plans')
      .set(as())
      .send(body({ goals: [], end_date: '2026-01-01' }));
    expect(res.status).toBe(400);
  });

  it('needs the L&D Library feature', async () => {
    const res = await request(app)
      .post('/api/v1/development-plans')
      .set(as({ features: [] }))
      .send(body());
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FEATURE_NOT_ENABLED');
  });
});

describe('PATCH /api/v1/development-plans/:id (BE-053)', () => {
  function adjusting(plan = storedPlan()) {
    people();
    prisma.developmentPlan.findFirst.mockResolvedValue(plan);
    prisma.learningResource.findMany.mockResolvedValue([{ id: RES, title: 'Customer Service Essentials' }]);
    prisma.trainingItem.create.mockResolvedValue({ id: 'a3000000-0000-4000-8000-000000000002' });
    prisma.developmentPlanAction.create.mockImplementation(async ({ data }) => ({ id: 'new', ...data }));
  }

  it('applies the accepted changes in order and records them', async () => {
    adjusting();
    const res = await request(app)
      .patch(`/api/v1/development-plans/${PLAN}`)
      .set(as())
      .send({
        changes: [
          { op: 'remove_action', goal_ref: GOAL, action_ref: ACT1, reason: 'Retired course' },
          {
            op: 'add_action',
            goal_ref: GOAL,
            action: {
              action_key: 'k',
              type: 'learning',
              title: 'New course',
              catalogue_item_id: RES,
              due_in_days: 30,
            },
            reason: 'Replacement',
          },
          { op: 'mark_goal_complete', goal_ref: GOAL, reason: 'Verified at level 4' },
        ],
        source: { type: 'ai', draft_id: 'draft-2' },
      });

    expect(res.status).toBe(200);
    expect(prisma.developmentPlanAction.update).toHaveBeenCalledWith({
      where: { id: ACT1 },
      data: { status: 'removed' },
    });
    // Training that has not started is cancelled with the action.
    expect(prisma.trainingItem.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [TRAIN] }, status: 'assigned' },
      data: { status: 'cancelled' },
    });
    const added = prisma.developmentPlanAction.create.mock.calls[0][0].data;
    expect(added).toMatchObject({
      planId: PLAN,
      goalId: GOAL,
      title: 'New course',
      resourceId: RES,
      sortOrder: 2,
    });
    expect(added.dueDate).toBeInstanceOf(Date);
    expect(prisma.goal.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: GOAL },
        data: expect.objectContaining({ status: 'completed', progress: 100 }),
      }),
    );
    const history = prisma.developmentPlan.update.mock.calls[0][0].data.history;
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ byUserId: USER, source: { type: 'ai', draft_id: 'draft-2' } });
    expect(history[0].changes.map((c) => c.op)).toEqual([
      'remove_action',
      'add_action',
      'mark_goal_complete',
    ]);
  });

  it('adds a goal with its actions', async () => {
    adjusting();
    prisma.goal.create.mockImplementation(async ({ data }) => ({ id: 'g2', ...data }));
    const res = await request(app)
      .patch(`/api/v1/development-plans/${PLAN}`)
      .set(as())
      .send({
        changes: [
          {
            op: 'add_goal',
            goal_ref: 'new-goal-key',
            goal: {
              goal_key: 'new-goal-key',
              skill_id: 'name:customer focus',
              skill_name: 'Customer focus',
              from_level: 3,
              to_level: 5,
              priority: 'moderate',
              objective: 'Coach others',
              evidence_expectations: ['Two coaching notes'],
              actions: [{ type: 'mentoring', title: 'Mentor a new starter', due_in_days: 60 }],
            },
            reason: 'New evidence',
          },
        ],
      });
    expect(res.status).toBe(200);
    expect(prisma.goal.create.mock.calls[0][0].data).toMatchObject({
      planId: PLAN,
      title: 'Reach level 5 in Customer focus',
      expectedOutcomes: ['Two coaching notes'],
      sortOrder: 1,
    });
    expect(prisma.developmentPlanAction.create.mock.calls[0][0].data).toMatchObject({
      goalId: 'g2',
      type: 'mentoring',
    });
  });

  it('changes nothing when a change names a goal outside the plan', async () => {
    adjusting();
    const res = await request(app)
      .patch(`/api/v1/development-plans/${PLAN}`)
      .set(as())
      .send({ changes: [{ op: 'mark_goal_complete', goal_ref: 'not-a-goal', reason: '' }] });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('UNKNOWN_GOAL');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses to change an archived plan', async () => {
    adjusting(storedPlan({ status: 'archived' }));
    const res = await request(app)
      .patch(`/api/v1/development-plans/${PLAN}`)
      .set(as())
      .send({ changes: [{ op: 'mark_goal_complete', goal_ref: GOAL, reason: '' }] });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('PLAN_CLOSED');
  });

  it('needs the action for add_action', async () => {
    const res = await request(app)
      .patch(`/api/v1/development-plans/${PLAN}`)
      .set(as())
      .send({ changes: [{ op: 'add_action', goal_ref: GOAL, reason: '' }] });
    expect(res.status).toBe(400);
  });
});

describe('GET /api/ai/v1/development-plans (BE-050, BE-051)', () => {
  it("lists an employee's plans for their manager", async () => {
    people();
    prisma.developmentPlan.findMany.mockResolvedValue([storedPlan()]);
    const res = await request(app)
      .get(`/api/ai/v1/development-plans?employee_id=${EMP}&status=active`)
      .set(as());
    expect(res.status).toBe(200);
    expect(res.body.next_cursor).toBeNull();
    expect(res.body.items[0]).toMatchObject({
      id: PLAN,
      employee_id: EMP,
      source: { type: 'ai', draft_id: 'draft-1' },
    });
    expect(prisma.developmentPlan.findMany.mock.calls[0][0].where).toEqual({
      organisationId: ORG,
      employeeId: EMP,
      status: 'active',
    });
  });

  it('answers 404 for an employee the caller may not see', async () => {
    people({ caller: 'c0000000-0000-4000-8000-000000000777' });
    const res = await request(app).get(`/api/ai/v1/development-plans?employee_id=${EMP}`).set(as());
    expect(res.status).toBe(404);
    expect(prisma.developmentPlan.findMany).not.toHaveBeenCalled();
  });

  it('reads one plan, and hides one the caller may not see', async () => {
    people();
    prisma.developmentPlan.findFirst.mockResolvedValue(storedPlan());
    const ok = await request(app).get(`/api/ai/v1/development-plans/${PLAN}`).set(as());
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ id: PLAN, start_date: '2027-01-04', end_date: '2027-06-30' });
    expect(ok.body.goals[0].due_date).toBe('2027-05-31');

    people({ caller: 'c0000000-0000-4000-8000-000000000777' });
    const hidden = await request(app).get(`/api/ai/v1/development-plans/${PLAN}`).set(as());
    expect(hidden.status).toBe(404);
  });
});
