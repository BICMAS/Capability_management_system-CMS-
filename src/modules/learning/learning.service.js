import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../utils/AppError.js';
import { notify } from '../../lib/notify.js';
import { skillKeyOf } from '../../lib/skillKey.js';
import { withCapabilities } from '../capabilities/capabilities.service.js';
import { skillNamed } from '../growth/growth.service.js';
import { inDepartment } from '../../lib/departments.js';
import { aiEvent } from '../../lib/aiEvents.js';

const day = (d) => (d ? d.toISOString().slice(0, 10) : null);
const today = () => new Date().toISOString().slice(0, 10);
const toDate = (s) => (s ? new Date(`${s}T00:00:00Z`) : s);
const canManage = (auth) => auth.permissions.includes('learning.manage');
const canSeeEveryone = (auth) => canManage(auth) || auth.permissions.includes('employees.view');

/** The caller's employee record, or null (admins may have none). */
async function callerEmployee(auth) {
  return prisma.employee.findFirst({
    where: { userId: auth.userId, organisationId: auth.organisationId, removedAt: null },
    select: { id: true, organisationId: true, jobRoleId: true, fullName: true },
  });
}

// ---------------------------------------------------------------------------------------------
// Resources: /api/v1/learning/resources
// ---------------------------------------------------------------------------------------------

/** Library skills and the organisation's profile skills, by skillKey. */
async function knownSkills(organisationId) {
  const [library, profile] = await Promise.all([
    prisma.skill.findMany({ where: { organisationId }, select: { name: true, ref: true } }),
    prisma.jobRoleSkill.findMany({
      where: { jobRole: { organisationId } },
      select: { name: true, skillRef: true },
    }),
  ]);
  const map = new Map();
  for (const s of profile) map.set(skillKeyOf(s), s.name);
  for (const s of library) map.set(skillKeyOf({ skillRef: s.ref, name: s.name }), s.name);
  return map;
}

async function namesFor(organisationId, keys) {
  if (!keys.length) return [];
  const known = await knownSkills(organisationId);
  const unknown = keys.filter((k) => !known.has(k));
  if (unknown.length) {
    throw new AppError(422, 'UNKNOWN_SKILL', 'Choose skills from the skills library or a job role profile', {
      skillKeys: unknown,
    });
  }
  return keys.map((k) => known.get(k));
}

const presentResource = (r) => ({
  id: r.id,
  title: r.title,
  provider: r.provider,
  type: r.type,
  url: r.url,
  description: r.description,
  durationMinutes: r.durationMinutes,
  skills: r.skillKeys.map((skillKey, i) => ({ skillKey, name: r.skillNames[i] ?? null })),
  level: r.level,
  scenarioId: r.scenarioId ?? null,
  isActive: r.isActive,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

export async function listResources(auth, { search, type, skillKey, includeInactive }) {
  const resources = await prisma.learningResource.findMany({
    where: {
      organisationId: auth.organisationId,
      ...(!includeInactive && { isActive: true }),
      ...(type && { type }),
      ...(skillKey && { skillKeys: { has: skillKey } }),
      ...(search && {
        OR: [
          { title: { contains: search, mode: 'insensitive' } },
          { provider: { contains: search, mode: 'insensitive' } },
          { skillNames: { has: search } },
        ],
      }),
    },
    orderBy: { title: 'asc' },
  });
  return { resources: resources.map(presentResource) };
}

async function findResource(organisationId, id) {
  const r = await prisma.learningResource.findFirst({ where: { id, organisationId } });
  if (!r) throw AppError.notFound('Learning resource not found');
  return r;
}

export async function getResource(auth, id) {
  return presentResource(await findResource(auth.organisationId, id));
}

/** Tells the AI service its cached learning catalogue is out of date (BE-080). */
const catalogueChanged = (organisationId, id) =>
  aiEvent(organisationId, 'learning.catalogue.updated', { type: 'learning_resource', id });

export async function createResource(auth, data) {
  const keys = [...new Set(data.skillKeys)];
  const r = await prisma.learningResource.create({
    data: {
      ...data,
      skillKeys: keys,
      skillNames: await namesFor(auth.organisationId, keys),
      organisationId: auth.organisationId,
    },
  });
  await catalogueChanged(auth.organisationId, r.id);
  return presentResource(r);
}

export async function updateResource(auth, id, data) {
  await findResource(auth.organisationId, id);
  const next = { ...data };
  if (data.skillKeys) {
    next.skillKeys = [...new Set(data.skillKeys)];
    next.skillNames = await namesFor(auth.organisationId, next.skillKeys);
  }
  const r = await prisma.learningResource.update({ where: { id }, data: next });
  await catalogueChanged(auth.organisationId, id);
  return presentResource(r);
}

// ---------------------------------------------------------------------------------------------
// Training plan: /api/v1/training-plan
// ---------------------------------------------------------------------------------------------

const trainingInclude = {
  employee: { select: { id: true, fullName: true, managerId: true, userId: true } },
  resource: { select: { id: true, title: true, type: true, url: true, provider: true } },
};

function presentTraining(t, auth, caller) {
  const isOwn = caller?.id === t.employeeId;
  const isManager = Boolean(caller) && t.employee.managerId === caller.id;
  return {
    id: t.id,
    employee: { id: t.employee.id, name: t.employee.fullName },
    resource: t.resource,
    title: t.title,
    skill: t.skillKey ? { skillKey: t.skillKey, name: t.skillName } : null,
    dueDate: day(t.dueDate),
    overdue: ['assigned', 'in_progress'].includes(t.status) && Boolean(t.dueDate) && day(t.dueDate) < today(),
    status: t.status,
    notes: t.notes,
    startedAt: t.startedAt,
    completedAt: t.completedAt,
    createdAt: t.createdAt,
    canManage: canManage(auth) || isManager,
    canUpdateProgress: isOwn,
  };
}

/** Who may allocate to or manage an employee's training: learning.manage or their line manager. */
async function assertCanAllocate(auth, caller, employeeId) {
  const employee = await prisma.employee.findFirst({
    where: { id: employeeId, organisationId: auth.organisationId, removedAt: null },
    select: {
      id: true,
      organisationId: true,
      jobRoleId: true,
      managerId: true,
      userId: true,
      fullName: true,
    },
  });
  if (!employee) throw AppError.notFound('Employee not found');
  if (!canManage(auth) && employee.managerId !== caller?.id) {
    throw new AppError(
      403,
      'NOT_THEIR_MANAGER',
      "Only HR or the employee's line manager can allocate training to this employee",
    );
  }
  return employee;
}

export async function listTraining(auth, { employeeId, status, mine }) {
  const caller = await callerEmployee(auth);
  let scope;
  if (mine) scope = { employeeId: caller?.id ?? '00000000-0000-0000-0000-000000000000' };
  else if (canManage(auth) || canSeeEveryone(auth)) scope = {};
  // Otherwise: your own, and your direct reports'.
  else scope = { OR: [{ employeeId: caller?.id }, { employee: { managerId: caller?.id } }] };
  if (!mine && !canSeeEveryone(auth) && !caller) scope = { id: '00000000-0000-0000-0000-000000000000' };
  const items = await prisma.trainingItem.findMany({
    where: {
      organisationId: auth.organisationId,
      ...scope,
      ...(employeeId && { employeeId }),
      ...(status && { status }),
    },
    include: trainingInclude,
    orderBy: [{ dueDate: 'asc' }, { createdAt: 'desc' }],
  });
  const list = items.map((t) => presentTraining(t, auth, caller));
  return {
    training: list,
    summary: {
      assigned: list.filter((t) => t.status === 'assigned').length,
      inProgress: list.filter((t) => t.status === 'in_progress').length,
      completed: list.filter((t) => t.status === 'completed').length,
      overdue: list.filter((t) => t.overdue).length,
    },
  };
}

export async function allocate(auth, input) {
  const caller = await callerEmployee(auth);
  const selfEnrol = caller?.id === input.employeeId;
  if (selfEnrol && !input.resourceId && !canManage(auth)) {
    throw new AppError(422, 'RESOURCE_REQUIRED', 'Choose a resource from the library to enrol yourself');
  }
  const employee = selfEnrol
    ? { ...caller, userId: auth.userId }
    : await assertCanAllocate(auth, caller, input.employeeId);
  const resource = input.resourceId ? await findResource(auth.organisationId, input.resourceId) : null;
  if (resource && !resource.isActive)
    throw new AppError(409, 'RESOURCE_INACTIVE', 'This resource has been retired');
  if (input.dueDate && input.dueDate < today()) {
    throw new AppError(422, 'PAST_DUE_DATE', 'The due date cannot be in the past');
  }
  const skillKey = input.skillKey ?? resource?.skillKeys[0] ?? null;
  let skillName = null;
  if (skillKey) {
    const i = resource?.skillKeys.indexOf(skillKey) ?? -1;
    skillName = i >= 0 ? resource.skillNames[i] : await skillNamed(employee, skillKey);
  }
  const item = await prisma.trainingItem.create({
    data: {
      organisationId: auth.organisationId,
      employeeId: employee.id,
      resourceId: resource?.id ?? null,
      title: input.title ?? resource.title,
      skillKey,
      skillName,
      dueDate: toDate(input.dueDate) ?? null,
      notes: input.notes ?? null,
      assignedById: auth.userId,
    },
    include: trainingInclude,
  });
  if (!selfEnrol) {
    await notify(auth.organisationId, [item.employee.userId], {
      kind: 'training_assigned',
      title: `New training: ${item.title}`,
      body: input.dueDate ? `Due ${input.dueDate}` : null,
      link: `/training-plan/${item.id}`,
    });
  }
  return presentTraining(item, auth, caller);
}

/**
 * The employee moves their own training to in_progress or completed. The line manager or HR
 * (learning.manage) can also change the due date, add notes or cancel it.
 */
export async function updateTraining(auth, id, data) {
  const caller = await callerEmployee(auth);
  const item = await prisma.trainingItem.findFirst({
    where: { id, organisationId: auth.organisationId },
    include: trainingInclude,
  });
  if (!item) throw AppError.notFound('Training not found');
  const isOwn = caller?.id === item.employeeId;
  const manages = canManage(auth) || (caller && item.employee.managerId === caller.id);
  if (!isOwn && !manages) {
    if (canSeeEveryone(auth)) throw AppError.forbidden();
    throw AppError.notFound('Training not found');
  }
  if (!manages && (data.dueDate !== undefined || data.status === 'cancelled' || data.status === 'assigned')) {
    throw new AppError(403, 'NOT_THEIR_MANAGER', 'You can mark your training as started or completed');
  }
  if (item.status === 'cancelled' && data.status && data.status !== 'cancelled' && !manages) {
    throw new AppError(409, 'TRAINING_CANCELLED', 'This training was cancelled');
  }
  const next = { ...data, ...(data.dueDate !== undefined && { dueDate: toDate(data.dueDate) }) };
  if (data.status === 'in_progress' && !item.startedAt) next.startedAt = new Date();
  if (data.status === 'completed' && item.status !== 'completed') {
    next.completedAt = new Date();
    next.startedAt = item.startedAt ?? new Date();
  }
  if (data.status && data.status !== 'completed') next.completedAt = null;
  const updated = await prisma.trainingItem.update({ where: { id }, data: next, include: trainingInclude });
  if (data.status === 'completed' && item.status !== 'completed') {
    await aiEvent(
      auth.organisationId,
      'learning.record.completed',
      { type: 'employee', id: item.employee.id },
      {
        employee_id: item.employee.id,
        training_id: id,
        resource_id: item.resource?.id ?? null,
      },
    );
  }
  if (
    data.status === 'completed' &&
    item.status !== 'completed' &&
    isOwn &&
    item.assignedById !== auth.userId
  ) {
    await notify(auth.organisationId, [item.assignedById], {
      kind: 'training_completed',
      title: `${item.employee.fullName} completed ${item.title}`,
      link: `/training-plan/${id}`,
    });
  }
  return presentTraining(updated, auth, caller);
}

// ---------------------------------------------------------------------------------------------
// Development plans: /api/v1/development-plans (one per employee, put together on request)
// ---------------------------------------------------------------------------------------------

async function visibleEmployees(auth, where = {}) {
  const caller = await callerEmployee(auth);
  const scope = canSeeEveryone(auth)
    ? {}
    : {
        OR: [
          { id: caller?.id ?? '00000000-0000-0000-0000-000000000000' },
          { managerId: caller?.id ?? '00000000-0000-0000-0000-000000000000' },
        ],
      };
  return prisma.employee.findMany({
    where: { organisationId: auth.organisationId, removedAt: null, ...scope, ...where },
    select: {
      id: true,
      fullName: true,
      jobRoleId: true,
      managerId: true,
      jobRole: { select: { id: true, title: true } },
      department: { select: { id: true, name: true } },
    },
    orderBy: { fullName: 'asc' },
  });
}

async function plansFor(employees) {
  const ids = employees.map((e) => e.id);
  const [assessed, goals, training] = await Promise.all([
    withCapabilities(employees),
    prisma.goal.groupBy({ by: ['employeeId', 'status'], where: { employeeId: { in: ids } }, _count: true }),
    prisma.trainingItem.groupBy({
      by: ['employeeId', 'status'],
      where: { employeeId: { in: ids } },
      _count: true,
    }),
  ]);
  const count = (rows, id, status) =>
    rows.find((r) => r.employeeId === id && r.status === status)?._count ?? 0;
  return assessed.map((e) => ({
    employee: { id: e.id, name: e.fullName, jobRole: e.jobRole, department: e.department },
    score: e.summary.score,
    gaps: e.skills.filter((s) => s.gap > 0).length,
    notAssessed: e.summary.notAssessed,
    goals: { active: count(goals, e.id, 'active'), completed: count(goals, e.id, 'completed') },
    training: {
      open: count(training, e.id, 'assigned') + count(training, e.id, 'in_progress'),
      completed: count(training, e.id, 'completed'),
    },
    _skills: e.skills,
  }));
}

export async function listPlans(auth, { search, departmentId }) {
  const employees = await visibleEmployees(auth, {
    ...(departmentId && { departmentId: await inDepartment(auth.organisationId, departmentId) }),
    ...(search && { fullName: { contains: search, mode: 'insensitive' } }),
  });
  const plans = await plansFor(employees);
  return { plans: plans.map(({ _skills, ...p }) => p) };
}

/** One employee's plan: skill gaps (largest first), goals, training and suggested resources. */
export async function getPlan(auth, employeeId) {
  const [employee] = await visibleEmployees(auth, { id: employeeId });
  if (!employee) throw AppError.notFound('Employee not found');
  const [plan] = await plansFor([employee]);
  const gaps = plan._skills
    .filter((s) => s.gap === null || s.gap > 0)
    .sort((a, b) => (b.gap ?? -1) - (a.gap ?? -1) || (b.weight ?? 0) - (a.weight ?? 0));
  const [goals, training, resources] = await Promise.all([
    prisma.goal.findMany({ where: { employeeId }, orderBy: [{ status: 'asc' }, { dueDate: 'asc' }] }),
    prisma.trainingItem.findMany({
      where: { employeeId },
      include: trainingInclude,
      orderBy: { createdAt: 'desc' },
    }),
    prisma.learningResource.findMany({
      where: {
        organisationId: auth.organisationId,
        isActive: true,
        skillKeys: { hasSome: gaps.map((g) => g.skillKey) },
      },
    }),
  ]);
  const caller = await callerEmployee(auth);
  const taken = new Set(training.filter((t) => t.status !== 'cancelled').map((t) => t.resourceId));
  const { _skills, ...summary } = plan;
  return {
    ...summary,
    skills: _skills.map((s) => ({
      skillKey: s.skillKey,
      name: s.name,
      category: s.category,
      requiredLevel: s.requiredLevel,
      selfAssessedLevel: s.selfAssessedLevel,
      verifiedLevel: s.verifiedLevel,
      gap: s.gap,
      status: s.status,
    })),
    priorities: gaps.slice(0, 5).map((s) => ({
      skillKey: s.skillKey,
      name: s.name,
      requiredLevel: s.requiredLevel,
      verifiedLevel: s.verifiedLevel,
      gap: s.gap,
      reason: s.gap === null ? 'Not assessed yet' : `${s.gap} level(s) below required`,
    })),
    goals: goals.map((g) => ({
      id: g.id,
      title: g.title,
      skill: g.skillKey ? { skillKey: g.skillKey, name: g.skillName } : null,
      status: g.status,
      progress: g.progress,
      dueDate: day(g.dueDate),
    })),
    training: training.map((t) => presentTraining(t, auth, caller)),
    suggestedResources: resources.filter((r) => !taken.has(r.id)).map(presentResource),
  };
}
