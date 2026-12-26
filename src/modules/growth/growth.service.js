import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../utils/AppError.js';
import { skillKeyOf } from '../../lib/skillKey.js';

/**
 * The signed-in employee's growth: goals, their own evidence, and a timeline of verified
 * skills and completed activity. Everything is scoped to the caller's employee record.
 */

const today = () => new Date().toISOString().slice(0, 10);
const day = (d) => (d ? d.toISOString().slice(0, 10) : null);
const toDate = (s) => (s ? new Date(`${s}T00:00:00Z`) : s);

async function me(auth) {
  const employee = await prisma.employee.findFirst({
    where: { userId: auth.userId, organisationId: auth.organisationId, removedAt: null },
    select: { id: true, organisationId: true, jobRoleId: true },
  });
  if (!employee) {
    throw new AppError(422, 'NO_EMPLOYEE_RECORD', 'Your account is not linked to an employee record');
  }
  return employee;
}

/** Finds a skill's name by its key: in the employee's job role profile, else the skills library. */
export async function skillNamed(employee, skillKey) {
  if (employee.jobRoleId) {
    const skills = await prisma.jobRoleSkill.findMany({
      where: { jobRoleId: employee.jobRoleId },
      select: { name: true, skillRef: true },
    });
    const hit = skills.find((s) => skillKeyOf(s) === skillKey || skillKeyOf({ name: s.name }) === skillKey);
    if (hit) return hit.name;
  }
  const library = await prisma.skill.findMany({
    where: { organisationId: employee.organisationId, isActive: true },
    select: { name: true, ref: true },
  });
  const hit = library.find((s) => skillKeyOf({ skillRef: s.ref, name: s.name }) === skillKey);
  if (hit) return hit.name;
  throw new AppError(422, 'UNKNOWN_SKILL', 'Choose a skill from your job role profile or the skills library');
}

// ---------------------------------------------------------------------------------------------
// Goals
// ---------------------------------------------------------------------------------------------

function presentGoal(g, capability) {
  return {
    id: g.id,
    title: g.title,
    description: g.description,
    skill: g.skillKey ? { skillKey: g.skillKey, name: g.skillName } : null,
    targetLevel: g.targetLevel,
    dueDate: day(g.dueDate),
    overdue: g.status === 'active' && Boolean(g.dueDate) && day(g.dueDate) < today(),
    status: g.status,
    progress: g.progress,
    progressNote: g.progressNote,
    completedAt: g.completedAt,
    createdAt: g.createdAt,
    updatedAt: g.updatedAt,
    evidenceCount: g._count?.evidence ?? 0,
    ...(capability !== undefined && {
      currentLevel: capability
        ? { selfAssessed: capability.selfAssessedLevel, verified: capability.verifiedLevel }
        : null,
    }),
  };
}

export async function listGoals(auth, { status }) {
  const employee = await me(auth);
  const goals = await prisma.goal.findMany({
    where: { employeeId: employee.id, ...(status && { status }) },
    include: { _count: { select: { evidence: true } } },
    orderBy: [{ status: 'asc' }, { dueDate: 'asc' }, { createdAt: 'desc' }],
  });
  const caps = await prisma.employeeCapability.findMany({
    where: { employeeId: employee.id, skillKey: { in: goals.map((g) => g.skillKey).filter(Boolean) } },
  });
  const bySkill = new Map(caps.map((c) => [c.skillKey, c]));
  return {
    goals: goals.map((g) => presentGoal(g, g.skillKey ? (bySkill.get(g.skillKey) ?? null) : null)),
    summary: {
      active: goals.filter((g) => g.status === 'active').length,
      completed: goals.filter((g) => g.status === 'completed').length,
      averageProgress: goals.filter((g) => g.status === 'active').length
        ? Math.round(
            goals.filter((g) => g.status === 'active').reduce((n, g) => n + g.progress, 0) /
              goals.filter((g) => g.status === 'active').length,
          )
        : null,
    },
  };
}

async function findGoal(employee, id) {
  const goal = await prisma.goal.findFirst({
    where: { id, employeeId: employee.id },
    include: { _count: { select: { evidence: true } } },
  });
  if (!goal) throw AppError.notFound('Goal not found');
  return goal;
}

export async function getGoal(auth, id) {
  const employee = await me(auth);
  const goal = await findGoal(employee, id);
  const [capability, evidence] = await Promise.all([
    goal.skillKey
      ? prisma.employeeCapability.findUnique({
          where: { employeeId_skillKey: { employeeId: employee.id, skillKey: goal.skillKey } },
        })
      : null,
    prisma.personalEvidence.findMany({
      where: { goalId: id },
      include: evidenceInclude,
      orderBy: { createdAt: 'desc' },
    }),
  ]);
  return { ...presentGoal(goal, capability), evidence: evidence.map(presentEvidence) };
}

export async function createGoal(auth, data) {
  const employee = await me(auth);
  if (data.dueDate && data.dueDate < today()) {
    throw new AppError(422, 'PAST_DUE_DATE', 'The due date cannot be in the past');
  }
  const skillName = data.skillKey ? await skillNamed(employee, data.skillKey) : null;
  const goal = await prisma.goal.create({
    data: {
      organisationId: employee.organisationId,
      employeeId: employee.id,
      title: data.title,
      description: data.description,
      skillKey: data.skillKey ?? null,
      skillName,
      targetLevel: data.targetLevel ?? null,
      dueDate: toDate(data.dueDate) ?? null,
    },
    select: { id: true },
  });
  return getGoal(auth, goal.id);
}

/** Progress, details and status. Completing sets progress to 100; reopening keeps the progress. */
export async function updateGoal(auth, id, data) {
  const employee = await me(auth);
  const goal = await findGoal(employee, id);
  const next = { ...data };
  if (data.skillKey !== undefined) {
    next.skillName = data.skillKey ? await skillNamed(employee, data.skillKey) : null;
  }
  if (data.dueDate !== undefined) next.dueDate = toDate(data.dueDate);
  if (data.status === 'completed' && goal.status !== 'completed') {
    Object.assign(next, { progress: 100, completedAt: new Date() });
  } else if (data.status && data.status !== 'completed') {
    next.completedAt = null;
  } else if (data.progress !== undefined && goal.status !== 'active') {
    throw new AppError(409, 'GOAL_CLOSED', 'Reopen the goal (status "active") to update its progress');
  }
  await prisma.goal.update({ where: { id }, data: next, select: { id: true } });
  return getGoal(auth, id);
}

// ---------------------------------------------------------------------------------------------
// Evidence
// ---------------------------------------------------------------------------------------------

export const evidenceInclude = {
  files: { select: { id: true, fileName: true, mimeType: true, size: true } },
  goal: { select: { id: true, title: true } },
};

/** Evidence as shown; `filesAt` is where its files open (the employee's own, or the manager's). */
export function presentEvidence(e, filesAt = '/api/v1/me/evidence') {
  return {
    id: e.id,
    title: e.title,
    kind: e.kind.toLowerCase(),
    notes: e.notes,
    workDate: day(e.workDate),
    goal: e.goal ?? null,
    skill: e.skillKey ? { skillKey: e.skillKey, name: e.skillName } : null,
    files: e.files.map((f) => ({ ...f, url: `${filesAt}/${e.id}/files/${f.id}` })),
    // The line manager's review (null: not reviewed yet).
    review: e.reviewStatus
      ? {
          status: e.reviewStatus,
          note: e.reviewNote,
          reviewer: e.reviewedById ? { id: e.reviewedById, name: e.reviewedByName } : null,
          at: e.reviewedAt,
        }
      : null,
    createdAt: e.createdAt,
  };
}

export async function listEvidence(auth, { goalId, skillKey }) {
  const employee = await me(auth);
  const evidence = await prisma.personalEvidence.findMany({
    where: { employeeId: employee.id, ...(goalId && { goalId }), ...(skillKey && { skillKey }) },
    include: evidenceInclude,
    orderBy: { createdAt: 'desc' },
  });
  return { evidence: evidence.map(presentEvidence) };
}

export async function addEvidence(auth, { title, kind, notes, workDate, goalId, skillKey }, files) {
  const employee = await me(auth);
  if (kind === 'explanation') {
    if ((notes ?? '').length < 20) {
      throw new AppError(422, 'EXPLANATION_TOO_SHORT', 'Write at least 20 characters of explanation');
    }
    if (files.length) throw new AppError(422, 'EXPLANATION_HAS_FILES', 'An explanation has no files');
  } else if (files.length === 0) {
    throw new AppError(422, 'FILE_REQUIRED', 'Attach at least one file');
  }
  if (workDate && workDate > today()) {
    throw new AppError(422, 'FUTURE_WORK_DATE', 'The work date cannot be in the future');
  }
  const goal = goalId ? await findGoal(employee, goalId) : null;
  // Evidence for a goal supports the goal's skill unless another is given.
  const key = skillKey ?? goal?.skillKey ?? null;
  const skillName = key ? (key === goal?.skillKey ? goal.skillName : await skillNamed(employee, key)) : null;
  const created = await prisma.personalEvidence.create({
    data: {
      organisationId: employee.organisationId,
      employeeId: employee.id,
      goalId: goal?.id ?? null,
      skillKey: key,
      skillName,
      title,
      kind: kind.toUpperCase(),
      notes: notes ?? '',
      workDate: toDate(workDate) ?? null,
      files: {
        create: files.map((f) => ({
          fileName: f.originalname,
          mimeType: f.mimetype,
          size: f.size,
          data: f.buffer,
        })),
      },
    },
    include: evidenceInclude,
  });
  return presentEvidence(created);
}

export async function evidenceFile(auth, id, fileId) {
  const employee = await me(auth);
  const file = await prisma.personalEvidenceFile.findFirst({
    where: { id: fileId, evidenceId: id, evidence: { employeeId: employee.id } },
    select: { fileName: true, mimeType: true, data: true },
  });
  if (!file) throw AppError.notFound('File not found');
  return file;
}

// ---------------------------------------------------------------------------------------------
// Timeline
// ---------------------------------------------------------------------------------------------

/** Verified skill levels and completed activity, newest first. */
export async function timeline(auth, { limit }) {
  const employee = await me(auth);
  const [caps, goals, evidence, assessments] = await Promise.all([
    prisma.employeeCapability.findMany({
      where: { employeeId: employee.id, verifiedAt: { not: null } },
      select: { skillKey: true, skillName: true, verifiedLevel: true, verifiedAt: true },
      orderBy: { verifiedAt: 'desc' },
      take: limit,
    }),
    prisma.goal.findMany({
      where: { employeeId: employee.id, status: 'completed' },
      select: { id: true, title: true, skillName: true, completedAt: true },
      orderBy: { completedAt: 'desc' },
      take: limit,
    }),
    prisma.personalEvidence.findMany({
      where: { employeeId: employee.id },
      select: { id: true, title: true, skillName: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
      take: limit,
    }),
    prisma.assessment.findMany({
      where: { employeeId: employee.id, OR: [{ submittedAt: { not: null } }, { releasedAt: { not: null } }] },
      select: { id: true, submittedAt: true, releasedAt: true, cycle: { select: { name: true } } },
    }),
  ]);
  const events = [
    ...caps.map((c) => ({
      type: 'skill_verified',
      at: c.verifiedAt,
      title: `${c.skillName} verified at level ${c.verifiedLevel}`,
      skill: { skillKey: c.skillKey, name: c.skillName },
      level: c.verifiedLevel,
    })),
    ...goals.map((g) => ({
      type: 'goal_completed',
      at: g.completedAt,
      title: `Goal completed: ${g.title}`,
      goalId: g.id,
    })),
    ...evidence.map((e) => ({
      type: 'evidence_added',
      at: e.createdAt,
      title: `Evidence added: ${e.title}`,
      evidenceId: e.id,
    })),
    ...assessments.flatMap((a) => [
      ...(a.submittedAt
        ? [
            {
              type: 'assessment_submitted',
              at: a.submittedAt,
              title: `Self-assessment submitted: ${a.cycle.name}`,
              assessmentId: a.id,
            },
          ]
        : []),
      ...(a.releasedAt
        ? [
            {
              type: 'results_released',
              at: a.releasedAt,
              title: `Results released: ${a.cycle.name}`,
              assessmentId: a.id,
            },
          ]
        : []),
    ]),
  ];
  events.sort((a, b) => b.at - a.at);
  return { events: events.slice(0, limit) };
}
