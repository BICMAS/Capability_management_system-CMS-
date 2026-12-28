import { prisma } from '../../lib/prisma.js';
import { notify } from '../../lib/notify.js';
import { AppError } from '../../utils/AppError.js';
import { skillNamed } from '../growth/growth.service.js';
import { aiEvent } from '../../lib/aiEvents.js';

/**
 * Development plans accepted from AI drafts (the AI service's BE-050 … BE-053).
 *
 * A plan belongs to one employee and holds goals (Goal rows with planId, so they also show on the
 * employee's growth page) and actions. An action that uses a learning resource also gets a
 * TrainingItem, so it shows on the Training Plan and carries its own progress.
 *
 * The app saves a plan once the employee's line manager or HR (learning.manage) accepts the AI's
 * draft (POST), and
 * an accepted adjustment (PATCH). The AI service reads plans back through /api/ai/v1 (GET).
 */

const day = (d) => (d ? d.toISOString().slice(0, 10) : null);
const toDate = (s) => (s ? new Date(`${s}T00:00:00Z`) : null);
const can = (auth, permission) => auth.permissions.includes(permission);

/** Today plus n days, for actions the AI dates relative to when they are accepted. */
function inDays(n) {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + n);
  return d;
}

async function callerEmployee(auth) {
  return prisma.employee.findFirst({
    where: { userId: auth.userId, organisationId: auth.organisationId, removedAt: null },
    select: { id: true },
  });
}

/** Who may accept or change an employee's plan: learning.manage, or the employee's line manager. */
async function plannableEmployee(auth, employeeId) {
  const [employee, caller] = await Promise.all([
    prisma.employee.findFirst({
      where: { id: employeeId, organisationId: auth.organisationId, removedAt: null },
      select: {
        id: true,
        organisationId: true,
        jobRoleId: true,
        managerId: true,
        userId: true,
        fullName: true,
      },
    }),
    callerEmployee(auth),
  ]);
  if (!employee) throw AppError.notFound('Employee not found');
  if (!can(auth, 'learning.manage') && (!caller || employee.managerId !== caller.id)) {
    throw new AppError(
      403,
      'NOT_THEIR_MANAGER',
      "Only HR or the employee's line manager can save this development plan",
    );
  }
  return employee;
}

/** The learning resources the actions use, by id; an unknown or retired one is refused. */
async function resourcesFor(organisationId, actions) {
  const ids = [...new Set(actions.map((a) => a.catalogue_item_id).filter(Boolean))];
  if (!ids.length) return new Map();
  const found = await prisma.learningResource.findMany({
    where: { id: { in: ids }, organisationId, isActive: true },
    select: { id: true, title: true },
  });
  const missing = ids.filter((id) => !found.some((r) => r.id === id));
  if (missing.length) {
    throw new AppError(
      422,
      'CATALOGUE_ITEM_NOT_FOUND',
      'An action uses a learning resource that is not in the library, or has been retired',
      { catalogue_item_ids: missing },
    );
  }
  return new Map(found.map((r) => [r.id, r]));
}

/** Skill names by skill key, from the employee's role profile or the skills library. */
async function skillNames(employee, keys) {
  const names = new Map();
  for (const key of new Set(keys)) names.set(key, await skillNamed(employee, key));
  return names;
}

const goalTitle = (name, level) => `Reach level ${level} in ${name}`;

function goalData(employee, planId, goal, name, sortOrder) {
  return {
    organisationId: employee.organisationId,
    employeeId: employee.id,
    planId,
    title: goalTitle(name, goal.to_level),
    description: goal.objective,
    skillKey: goal.skill_id,
    skillName: name,
    targetLevel: goal.to_level,
    fromLevel: goal.from_level,
    priority: goal.priority ?? null,
    dueDate: toDate(goal.due_date),
    expectedOutcomes: goal.expected_outcomes ?? goal.evidence_expectations ?? [],
    successIndicatorIds: goal.success_indicator_ids ?? [],
    milestones: goal.milestones?.map((m) => ({
      title: m.title,
      dueDate: m.due_date,
      measure: m.measure ?? null,
    })),
    sortOrder,
  };
}

/** Creates an action, and its training item when it uses a learning resource. */
async function createAction(tx, auth, employee, { planId, goal, action, resources, sortOrder }) {
  const resource = action.catalogue_item_id ? resources.get(action.catalogue_item_id) : null;
  const dueDate = action.due_date
    ? toDate(action.due_date)
    : action.due_in_days
      ? inDays(action.due_in_days)
      : null;
  const training = resource
    ? await tx.trainingItem.create({
        data: {
          organisationId: employee.organisationId,
          employeeId: employee.id,
          resourceId: resource.id,
          title: resource.title,
          skillKey: goal.skillKey,
          skillName: goal.skillName,
          dueDate,
          notes: 'Part of a development plan',
          assignedById: auth.userId,
        },
      })
    : null;
  return tx.developmentPlanAction.create({
    data: {
      planId,
      goalId: goal.id,
      type: action.type,
      title: action.title,
      description: action.description ?? '',
      resourceId: resource?.id ?? null,
      scenarioId: action.scenario_id ?? null,
      successIndicatorIds: action.success_indicator_ids ?? [],
      dueDate,
      trainingItemId: training?.id ?? null,
      sortOrder,
    },
  });
}

const planInclude = {
  goals: {
    where: { status: { not: 'cancelled' } },
    orderBy: { sortOrder: 'asc' },
    include: {
      planActions: {
        where: { status: { not: 'removed' } },
        orderBy: { sortOrder: 'asc' },
        include: { trainingItem: { select: { status: true } } },
      },
    },
  },
};

const TRAINING_TO_ACTION = {
  assigned: 'not_started',
  in_progress: 'in_progress',
  completed: 'done',
  cancelled: 'removed',
};

/** The plan as the AI service reads it (its DevelopmentPlanDTO), snake_case. */
export function toPlan(plan) {
  return {
    id: plan.id,
    employee_id: plan.employeeId,
    status: plan.status,
    owner_id: plan.ownerEmployeeId,
    role_id: plan.jobRoleId,
    role_profile_version: plan.profileVersion,
    start_date: day(plan.startDate),
    end_date: day(plan.endDate),
    objectives: plan.objectives,
    goals: plan.goals.map((g) => {
      const actions = g.planActions
        .map((a) => ({
          id: a.id,
          type: a.type,
          title: a.title,
          description: a.description,
          catalogue_item_id: a.resourceId,
          scenario_id: a.scenarioId,
          status: a.trainingItem ? TRAINING_TO_ACTION[a.trainingItem.status] : a.status,
          due_date: day(a.dueDate),
        }))
        .filter((a) => a.status !== 'removed');
      const done = actions.filter((a) => a.status === 'done').length;
      const fromActions = actions.length ? Math.round((done / actions.length) * 100) : 0;
      return {
        id: g.id,
        skill_id: g.skillKey,
        skill_name: g.skillName,
        status: g.status,
        from_level: g.fromLevel ?? 0,
        to_level: g.targetLevel,
        priority: g.priority,
        objective: g.description,
        due_date: day(g.dueDate),
        progress_pct: g.status === 'completed' ? 100 : Math.max(g.progress, fromActions),
        expected_outcomes: g.expectedOutcomes,
        success_indicator_ids: g.successIndicatorIds,
        milestones: (g.milestones ?? []).map((m) => ({
          title: m.title,
          due_date: m.dueDate,
          measure: m.measure,
        })),
        actions,
      };
    }),
    source: plan.source,
    created_at: plan.createdAt,
    updated_at: plan.updatedAt,
  };
}

async function loadPlan(organisationId, id) {
  return prisma.developmentPlan.findFirst({ where: { id, organisationId }, include: planInclude });
}

// ---------------------------------------------------------------------------------------------
// BE-052  POST /api/v1/development-plans
// ---------------------------------------------------------------------------------------------

/**
 * Saves an accepted plan. The employee's previous active plan is archived; its goals and training
 * stay as they are.
 */
export async function createPlan(auth, body) {
  const employee = await plannableEmployee(auth, body.employee_id);
  if (body.owner_id && body.owner_id !== employee.id) {
    const owner = await prisma.employee.findFirst({
      where: { id: body.owner_id, organisationId: auth.organisationId, removedAt: null },
      select: { id: true },
    });
    if (!owner) throw new AppError(422, 'UNKNOWN_OWNER', 'The plan owner is not an employee here');
  }
  const actions = body.goals.flatMap((g) => g.actions);
  const [resources, names] = await Promise.all([
    resourcesFor(auth.organisationId, actions),
    skillNames(
      employee,
      body.goals.map((g) => g.skill_id),
    ),
  ]);

  const planId = await prisma.$transaction(async (tx) => {
    await tx.developmentPlan.updateMany({
      where: { organisationId: auth.organisationId, employeeId: employee.id, status: 'active' },
      data: { status: 'archived' },
    });
    const plan = await tx.developmentPlan.create({
      data: {
        organisationId: auth.organisationId,
        employeeId: employee.id,
        ownerEmployeeId: body.owner_id ?? employee.id,
        jobRoleId: body.role_id ?? null,
        profileVersion: body.role_profile_version ?? null,
        startDate: toDate(body.start_date),
        endDate: toDate(body.end_date),
        objectives: body.objectives ?? [],
        source: body.source ?? { type: 'manual' },
        createdById: auth.userId,
      },
    });
    for (const [i, g] of body.goals.entries()) {
      const goal = await tx.goal.create({ data: goalData(employee, plan.id, g, names.get(g.skill_id), i) });
      for (const [j, action] of g.actions.entries()) {
        await createAction(tx, auth, employee, { planId: plan.id, goal, action, resources, sortOrder: j });
      }
    }
    return plan.id;
  });

  if (employee.userId !== auth.userId) {
    await notify(auth.organisationId, [employee.userId], {
      kind: 'development_plan',
      title: 'You have a new development plan',
      body: `${body.goals.length} goal${body.goals.length === 1 ? '' : 's'}`,
      link: `/growth/${employee.id}`,
    });
  }
  // The AI service confirms the draft it proposed (source.draft_id) was committed as this plan.
  await aiEvent(
    auth.organisationId,
    'development_plan.created',
    { type: 'development_plan', id: planId },
    {
      plan_id: planId,
      employee_id: employee.id,
      source: body.source ?? { type: 'manual' },
    },
  );
  return toPlan(await loadPlan(auth.organisationId, planId));
}

// ---------------------------------------------------------------------------------------------
// BE-053  PATCH /api/v1/development-plans/:id
// ---------------------------------------------------------------------------------------------

/** Cancels training that has not started, for an action or goal taken out of the plan. */
async function cancelUnstarted(tx, actions) {
  const ids = actions.map((a) => a.trainingItemId).filter(Boolean);
  if (ids.length) {
    await tx.trainingItem.updateMany({
      where: { id: { in: ids }, status: 'assigned' },
      data: { status: 'cancelled' },
    });
  }
}

/** Applies an accepted adjustment: its changes in order, all or none. */
export async function adjustPlan(auth, id, body) {
  const plan = await prisma.developmentPlan.findFirst({
    where: { id, organisationId: auth.organisationId },
    include: { goals: { include: { planActions: true } } },
  });
  if (!plan) throw AppError.notFound('Development plan not found');
  const employee = await plannableEmployee(auth, plan.employeeId);
  if (!['active', 'draft'].includes(plan.status)) {
    throw new AppError(409, 'PLAN_CLOSED', `This plan is ${plan.status} and can no longer change`);
  }

  const goalOf = (ref) => {
    const goal = plan.goals.find((g) => g.id === ref && g.status !== 'cancelled');
    if (!goal) throw new AppError(422, 'UNKNOWN_GOAL', `Goal ${ref} is not in this plan`);
    return goal;
  };
  const actionOf = (goal, ref) => {
    const action = goal.planActions.find((a) => a.id === ref && a.status !== 'removed');
    if (!action) throw new AppError(422, 'UNKNOWN_ACTION', `Action ${ref} is not in goal ${goal.id}`);
    return action;
  };
  // Check every reference before changing anything.
  for (const c of body.changes) {
    if (c.op === 'add_goal') continue;
    const goal = goalOf(c.goal_ref);
    if (['remove_action', 'update_action'].includes(c.op)) actionOf(goal, c.action_ref);
  }
  const newActions = body.changes.flatMap((c) =>
    c.op === 'add_goal' ? c.goal.actions : c.op === 'add_action' ? [c.action] : [],
  );
  const [resources, names] = await Promise.all([
    resourcesFor(auth.organisationId, newActions),
    skillNames(
      employee,
      body.changes.filter((c) => c.goal).map((c) => c.goal.skill_id),
    ),
  ]);

  await prisma.$transaction(async (tx) => {
    let nextGoal = plan.goals.length;
    for (const c of body.changes) {
      if (c.op === 'add_goal') {
        const goal = await tx.goal.create({
          data: goalData(employee, plan.id, c.goal, names.get(c.goal.skill_id), nextGoal++),
        });
        for (const [j, action] of c.goal.actions.entries()) {
          await createAction(tx, auth, employee, { planId: plan.id, goal, action, resources, sortOrder: j });
        }
        continue;
      }
      const goal = goalOf(c.goal_ref);
      if (c.op === 'mark_goal_complete') {
        await tx.goal.update({
          where: { id: goal.id },
          data: { status: 'completed', progress: 100, completedAt: new Date() },
        });
      } else if (c.op === 'remove_goal') {
        await tx.goal.update({ where: { id: goal.id }, data: { status: 'cancelled' } });
        await tx.developmentPlanAction.updateMany({
          where: { goalId: goal.id },
          data: { status: 'removed' },
        });
        await cancelUnstarted(tx, goal.planActions);
      } else if (c.op === 'update_goal') {
        const name = names.get(c.goal.skill_id);
        await tx.goal.update({
          where: { id: goal.id },
          data: {
            title: goalTitle(name, c.goal.to_level),
            description: c.goal.objective,
            skillKey: c.goal.skill_id,
            skillName: name,
            targetLevel: c.goal.to_level,
            fromLevel: c.goal.from_level,
            priority: c.goal.priority ?? goal.priority,
          },
        });
      } else if (c.op === 'add_action') {
        const sortOrder = goal.planActions.length;
        goal.planActions.push(
          await createAction(tx, auth, employee, {
            planId: plan.id,
            goal,
            action: c.action,
            resources,
            sortOrder,
          }),
        );
      } else if (c.op === 'remove_action') {
        const action = actionOf(goal, c.action_ref);
        await tx.developmentPlanAction.update({ where: { id: action.id }, data: { status: 'removed' } });
        await cancelUnstarted(tx, [action]);
      } else if (c.op === 'update_action') {
        const action = actionOf(goal, c.action_ref);
        await tx.developmentPlanAction.update({
          where: { id: action.id },
          data: {
            type: c.action.type,
            title: c.action.title,
            description: c.action.description ?? action.description,
            scenarioId: c.action.scenario_id ?? null,
            successIndicatorIds: c.action.success_indicator_ids ?? action.successIndicatorIds,
            ...(c.action.due_in_days && { dueDate: inDays(c.action.due_in_days) }),
          },
        });
      }
    }
    await tx.developmentPlan.update({
      where: { id: plan.id },
      data: {
        history: [
          ...(Array.isArray(plan.history) ? plan.history : []),
          {
            at: new Date().toISOString(),
            byUserId: auth.userId,
            source: body.source ?? { type: 'manual' },
            changes: body.changes.map((c) => ({
              op: c.op,
              goalRef: c.goal_ref,
              actionRef: c.action_ref ?? null,
              reason: c.reason,
            })),
          },
        ],
      },
    });
  });
  await aiEvent(
    auth.organisationId,
    'development_plan.updated',
    { type: 'development_plan', id: plan.id },
    {
      plan_id: plan.id,
      employee_id: plan.employeeId,
    },
  );
  return toPlan(await loadPlan(auth.organisationId, plan.id));
}

// ---------------------------------------------------------------------------------------------
// BE-050, BE-051  GET /api/ai/v1/development-plans  (who may see the employee is checked by the caller)
// ---------------------------------------------------------------------------------------------

/** An employee's plans, newest first. */
export async function plansOf(organisationId, employeeId, status) {
  const plans = await prisma.developmentPlan.findMany({
    where: { organisationId, employeeId, ...(status && { status }) },
    include: planInclude,
    orderBy: { createdAt: 'desc' },
  });
  return plans.map(toPlan);
}

/** One plan, with its employee's id so the caller can check who may see it; null when not found. */
export async function planById(organisationId, id) {
  const plan = await loadPlan(organisationId, id);
  return plan ? toPlan(plan) : null;
}
