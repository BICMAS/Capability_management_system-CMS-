import { prisma } from '../../lib/prisma.js';
import { notify } from '../../lib/notify.js';
import { AppError } from '../../utils/AppError.js';
import { isUniqueViolation } from '../../utils/prismaErrors.js';
import { AGREED_PROFILE_STATUSES } from '../../lib/profileStatus.js';
import { skillKeyOf } from '../../lib/skillKey.js';
import { listVisibleAssessments, syncCapabilities } from './assessments.service.js';
import { inDepartment } from '../../lib/departments.js';
import { aiEvent } from '../../lib/aiEvents.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (d) => (d ? d.toISOString().slice(0, 10) : null);
const toDate = (v) => new Date(`${v}T00:00:00Z`);

/** The year split into equal blocks of months: cycle 2 of 4 in 2027 is "Apr - Jun 2027", due 30 Jun. */
export function periodOf(year, cyclesPerYear, number) {
  const months = 12 / cyclesPerYear;
  const first = (number - 1) * months;
  const last = first + months - 1;
  return {
    period: `${MONTHS[first]} - ${MONTHS[last]} ${year}`,
    verificationDeadline: new Date(Date.UTC(year, last + 1, 0)),
  };
}

const cycleSelect = {
  id: true,
  name: true,
  departmentId: true,
  year: true,
  cyclesPerYear: true,
  number: true,
  period: true,
  verificationDeadline: true,
  status: true,
  startsOn: true,
  endsOn: true,
  verifyBy: true,
  interviewMinutes: true,
  evidenceRequiredFrom: true,
  excluded: true,
  activatedAt: true,
  closedAt: true,
  calibrationNote: true,
  calibratedById: true,
  calibratedAt: true,
  createdAt: true,
  _count: { select: { assessments: true } },
};

async function departmentNames(organisationId) {
  const departments = await prisma.department.findMany({
    where: { organisationId },
    select: { id: true, name: true },
  });
  return new Map(departments.map((d) => [d.id, d.name]));
}

function present(cycle, names) {
  const {
    _count,
    departmentId,
    status,
    verificationDeadline,
    startsOn,
    endsOn,
    verifyBy,
    calibrationNote,
    calibratedById,
    calibratedAt,
    ...rest
  } = cycle;
  return {
    ...rest,
    status: status.toLowerCase(),
    scope: departmentId
      ? { departmentId, name: names.get(departmentId) ?? 'Removed department' }
      : 'Entire organisation',
    verificationDeadline: day(verificationDeadline),
    startsOn: day(startsOn),
    endsOn: day(endsOn),
    verifyBy: day(verifyBy),
    assessmentCount: _count.assessments,
    calibration: calibratedAt ? { note: calibrationNote, byUserId: calibratedById, at: calibratedAt } : null,
  };
}

export async function listCycles(organisationId, { status, year }) {
  const [cycles, names] = await Promise.all([
    prisma.assessmentCycle.findMany({
      where: { organisationId, ...(status && { status: status.toUpperCase() }), ...(year && { year }) },
      select: cycleSelect,
      orderBy: [{ year: 'desc' }, { number: 'desc' }, { createdAt: 'desc' }],
    }),
    departmentNames(organisationId),
  ]);
  return { cycles: cycles.map((c) => present(c, names)) };
}

async function findCycle(organisationId, id) {
  const cycle = await prisma.assessmentCycle.findFirst({
    where: { id, organisationId },
    select: cycleSelect,
  });
  if (!cycle) throw AppError.notFound('Assessment cycle not found');
  return cycle;
}

export async function getCycle(organisationId, id) {
  return present(await findCycle(organisationId, id), await departmentNames(organisationId));
}

async function scopeOf(organisationId, scope) {
  if (scope === 'all') return { departmentId: null, scopeKey: 'all' };
  const dept = await prisma.department.findFirst({
    where: { id: scope, organisationId },
    select: { id: true },
  });
  if (!dept) throw new AppError(422, 'UNKNOWN_DEPARTMENT', 'That department does not exist');
  return { departmentId: dept.id, scopeKey: dept.id };
}

const slotTaken = () =>
  new AppError(409, 'CYCLE_EXISTS', 'This scope already has a cycle for that year and number');

export async function createCycle(auth, { name, scope, year, cyclesPerYear, number }) {
  const where = await scopeOf(auth.organisationId, scope);
  try {
    const cycle = await prisma.assessmentCycle.create({
      data: {
        organisationId: auth.organisationId,
        name,
        ...where,
        year,
        cyclesPerYear,
        number,
        ...periodOf(year, cyclesPerYear, number),
        createdById: auth.userId,
      },
      select: cycleSelect,
    });
    return present(cycle, await departmentNames(auth.organisationId));
  } catch (err) {
    if (isUniqueViolation(err)) throw slotTaken();
    throw err;
  }
}

/** Creates every cycle of the year that doesn't exist yet. */
export async function scheduleYear(auth, { scope, year, cyclesPerYear }) {
  const where = await scopeOf(auth.organisationId, scope);
  const existing = await prisma.assessmentCycle.findMany({
    where: { organisationId: auth.organisationId, scopeKey: where.scopeKey, year, cyclesPerYear },
    select: { number: true },
  });
  const have = new Set(existing.map((c) => c.number));
  const data = [];
  for (let number = 1; number <= cyclesPerYear; number += 1) {
    if (have.has(number)) continue;
    const { period, verificationDeadline } = periodOf(year, cyclesPerYear, number);
    data.push({
      organisationId: auth.organisationId,
      name: `${period} capability review`,
      ...where,
      year,
      cyclesPerYear,
      number,
      period,
      verificationDeadline,
      createdById: auth.userId,
    });
  }
  if (data.length) await prisma.assessmentCycle.createMany({ data, skipDuplicates: true });
  return { created: data.length };
}

/**
 * Who can be assessed: current employees in scope whose job role mapping is confirmed, whose role's
 * profile is approved or published with approved skills, who aren't in another active cycle, and
 * whose line manager has a sign-in account (the reviewer). Everyone else is excluded with a reason.
 */
async function eligibility(organisationId, departmentId, cycleId) {
  const employees = await prisma.employee.findMany({
    where: {
      organisationId,
      removedAt: null,
      ...(departmentId && { departmentId: await inDepartment(organisationId, departmentId) }),
    },
    select: {
      id: true,
      fullName: true,
      mappingStatus: true,
      userId: true,
      department: { select: { name: true } },
      jobRole: {
        select: {
          id: true,
          title: true,
          status: true,
          isActive: true,
          reviewedAt: true,
          skills: {
            where: { isApproved: true },
            select: { name: true, skillRef: true, category: true, requiredLevel: true, weight: true },
            orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
          },
        },
      },
      manager: { select: { user: { select: { id: true, isActive: true } } } },
    },
    orderBy: { fullName: 'asc' },
  });
  const busy = new Set(
    (
      await prisma.assessment.findMany({
        where: {
          organisationId,
          employeeId: { in: employees.map((e) => e.id) },
          cycle: { status: 'ACTIVE', id: { not: cycleId } },
        },
        select: { employeeId: true },
      })
    ).map((a) => a.employeeId),
  );

  const assessed = [];
  const excluded = [];
  for (const e of employees) {
    const skills = (e.jobRole?.skills ?? []).filter((s) => typeof s.requiredLevel === 'number');
    let reason = null;
    if (!e.jobRole) reason = 'Not mapped to a job role';
    else if (e.mappingStatus !== 'ALIGNED') reason = 'Job role mapping not confirmed';
    else if (!e.jobRole.isActive) reason = 'Job role is deactivated';
    else if (!AGREED_PROFILE_STATUSES.includes(e.jobRole.status)) reason = 'Job role profile not approved';
    else if (skills.length === 0) reason = 'Job role profile has no approved skills';
    else if (busy.has(e.id)) reason = 'Already in another active cycle';
    else if (!e.manager?.user?.isActive) reason = 'No line manager with an active sign-in account';
    else if (e.manager.user.id === e.userId) reason = 'Would review their own assessment';
    if (reason) excluded.push({ employeeId: e.id, name: e.fullName, reason });
    else assessed.push({ ...e, skills });
  }
  return { assessed, excluded };
}

export async function activateCycle(auth, id, input) {
  const organisationId = auth.organisationId;
  const cycle = await findCycle(organisationId, id);
  if (cycle.status !== 'SCHEDULED') {
    throw new AppError(409, 'CYCLE_NOT_SCHEDULED', 'Only a scheduled cycle can be activated');
  }
  const { assessed, excluded } = await eligibility(organisationId, cycle.departmentId, id);
  if (assessed.length === 0) {
    throw new AppError(422, 'NOBODY_TO_ASSESS', 'Nobody in scope can be assessed yet', { excluded });
  }
  const actor = await actorName(auth.userId);

  await prisma.$transaction(
    async (tx) => {
      const claimed = await tx.assessmentCycle.updateMany({
        where: { id, status: 'SCHEDULED' },
        data: {
          status: 'ACTIVE',
          startsOn: toDate(input.startsOn),
          endsOn: toDate(input.endsOn),
          verifyBy: toDate(input.verifyBy),
          interviewMinutes: input.interviewMinutes,
          evidenceRequiredFrom: input.evidenceRequiredFrom,
          excluded,
          activatedAt: new Date(),
        },
      });
      if (claimed.count === 0)
        throw new AppError(409, 'CYCLE_NOT_SCHEDULED', 'The cycle was activated by someone else');
      for (const e of assessed) {
        await tx.assessment.create({
          data: {
            organisationId,
            cycleId: id,
            employeeId: e.id,
            jobRoleId: e.jobRole.id,
            employeeName: e.fullName,
            departmentName: e.department?.name ?? null,
            jobRoleTitle: e.jobRole.title,
            profileVersion: e.jobRole.reviewedAt,
            reviewerUserId: e.manager.user.id,
            items: {
              create: e.skills.map((s, index) => ({
                skillKey: skillKeyOf(s),
                name: s.name,
                category: s.category,
                requiredLevel: s.requiredLevel,
                essential: (s.weight ?? 0) >= 0.7,
                sortOrder: index,
              })),
            },
            events: { create: { actorUserId: auth.userId, actorName: actor, action: 'Assessment opened' } },
          },
          select: { id: true },
        });
      }
    },
    { timeout: 120000 },
  );
  const opened = await prisma.assessment.findMany({
    where: { cycleId: id },
    select: { id: true, employee: { select: { userId: true } } },
  });
  for (const a of opened) {
    await notify(organisationId, [a.employee.userId], {
      kind: 'assessment_opened',
      title: `Your capability assessment is open: ${cycle.name}`,
      body: `Complete your self-assessment by ${input.endsOn}.`,
      link: `/assessments/${a.id}`,
    });
  }
  return { assessed: assessed.length, excluded };
}

/** Only an active cycle, and not while a submitted assessment is waiting for release. */
export async function closeCycle(organisationId, id) {
  const cycle = await findCycle(organisationId, id);
  if (cycle.status !== 'ACTIVE')
    throw new AppError(409, 'CYCLE_NOT_ACTIVE', 'Only an active cycle can be closed');
  const waiting = await prisma.assessment.count({
    where: { cycleId: id, submittedAt: { not: null }, releasedAt: null },
  });
  if (waiting > 0) {
    throw new AppError(
      422,
      'RESULTS_NOT_RELEASED',
      `${waiting} submitted assessment${waiting === 1 ? ' has' : 's have'} not been released yet`,
    );
  }
  await prisma.assessmentCycle.update({
    where: { id },
    data: { status: 'COMPLETED', closedAt: new Date() },
    select: { id: true },
  });
  return getCycle(organisationId, id);
}

export async function cycleAssessments(auth, id) {
  await findCycle(auth.organisationId, id);
  return listVisibleAssessments(auth, { cycleId: id });
}

export async function actorName(userId) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { firstName: true, lastName: true },
  });
  return user ? `${user.firstName} ${user.lastName}` : 'Unknown';
}

/** The calibration note (at least 15 characters). Must be recorded before results are released. */
export async function recordCalibration(auth, id, note) {
  const cycle = await findCycle(auth.organisationId, id);
  if (cycle.status !== 'ACTIVE')
    throw new AppError(409, 'CYCLE_NOT_ACTIVE', 'Only an active cycle can be calibrated');
  await prisma.assessmentCycle.update({
    where: { id },
    data: { calibrationNote: note, calibratedById: auth.userId, calibratedAt: new Date() },
    select: { id: true },
  });
  return getCycle(auth.organisationId, id);
}

/**
 * Releases each submitted assessment that has a decision for every skill and at least one level.
 * A skill still waiting for evidence doesn't hold the rest back; it's reported as not verified.
 * Released levels are copied into the employees' capability records.
 */
export async function releaseResults(auth, id) {
  const cycle = await findCycle(auth.organisationId, id);
  if (cycle.status !== 'ACTIVE')
    throw new AppError(409, 'CYCLE_NOT_ACTIVE', 'Only an active cycle can be released');
  if (!cycle.calibratedAt)
    throw new AppError(422, 'CALIBRATION_REQUIRED', 'Record the calibration note first');

  const assessments = await prisma.assessment.findMany({
    where: { cycleId: id, releasedAt: null },
    include: {
      items: { include: { current: { select: { decision: true, level: true, createdAt: true } } } },
    },
    orderBy: { employeeName: 'asc' },
  });
  const skipped = [];
  const ready = [];
  for (const a of assessments) {
    let reason = null;
    if (!a.submittedAt) reason = 'Self-assessment not submitted';
    else if (a.items.some((i) => !i.current)) reason = 'Some skills have no decision yet';
    else if (!a.items.some((i) => typeof i.current.level === 'number')) reason = 'No skill has a level yet';
    if (reason) skipped.push({ assessmentId: a.id, name: a.employeeName, reason });
    else ready.push(a);
  }

  const actor = await actorName(auth.userId);
  const now = new Date();
  for (const a of ready) {
    const released = await prisma.$transaction(async (tx) => {
      const done = await tx.assessment.updateMany({
        where: { id: a.id, releasedAt: null },
        data: { releasedAt: now },
      });
      if (done.count === 0) return false;
      await syncCapabilities(tx, a, a.items, a.reviewerUserId, { announce: false });
      await tx.assessmentEvent.create({
        data: { assessmentId: a.id, actorUserId: auth.userId, actorName: actor, action: 'Results released' },
      });
      return true;
    });
    if (released) {
      await aiEvent(
        auth.organisationId,
        'assessment.cycle.completed',
        { type: 'employee', id: a.employeeId },
        {
          employee_id: a.employeeId,
          assessment_id: a.id,
          cycle_id: id,
        },
      );
    }
  }
  const people = await prisma.employee.findMany({
    where: { id: { in: ready.map((a) => a.employeeId) } },
    select: { id: true, userId: true },
  });
  const userOf = new Map(people.map((e) => [e.id, e.userId]));
  for (const a of ready) {
    await notify(auth.organisationId, [userOf.get(a.employeeId)], {
      kind: 'results_released',
      title: `Your assessment results are ready: ${cycle.name}`,
      link: `/assessments/${a.id}`,
    });
  }
  return { released: ready.length, skipped };
}
