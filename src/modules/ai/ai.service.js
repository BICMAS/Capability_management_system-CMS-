import { frameworkOf } from '../../lib/levels.js';
import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../utils/AppError.js';
import {
  isAgreed,
  profileVersion,
  toDepartmentUnit,
  toCapability,
  toCatalogueItem,
  toDirectReport,
  toEmployee,
  toLearningRecord,
  toOrganisationUnit,
  toRole,
  toRoleProfile,
  toSkill,
} from './ai.mappers.js';
import { nameKeyOf } from '../settings/settings.service.js';
import { planById, plansOf } from '../developmentPlans/developmentPlans.service.js';

/**
 * Read-only data for the AI service. It calls with the signed-in user's own token, so every query
 * is limited to req.auth.organisationId and to what that person may see:
 *   - their own employee record, and their direct reports;
 *   - their own job role, and their direct reports' job roles;
 *   - anyone's record with users.view, and any job role with structure.view;
 *   - the organisation's learning library (everyone, as in the app).
 * Records they may not see answer 404, so ids cannot be probed.
 */

const can = (auth, permission) => auth.permissions.includes(permission);

/** The caller's own current employee record, or null when their account is not linked to one. */
async function callerEmployee(auth) {
  return prisma.employee.findFirst({
    where: { userId: auth.userId, organisationId: auth.organisationId, removedAt: null },
    select: { id: true, jobRoleId: true },
  });
}

export async function getMe(auth) {
  const [user, employee] = await Promise.all([
    prisma.user.findUnique({ where: { id: auth.userId }, select: { role: { select: { name: true } } } }),
    callerEmployee(auth),
  ]);
  return {
    user_id: auth.userId,
    employee_id: employee?.id ?? null,
    tenant_id: auth.organisationId,
    roles: user?.role ? [user.role.name] : [],
  };
}

/**
 * An employee the caller may see: themself, a direct report, or anyone with users.view.
 * Anyone else answers 404, so ids cannot be probed.
 */
async function visibleEmployee(auth, id, select) {
  const employee = await prisma.employee.findFirst({
    where: { id, organisationId: auth.organisationId, removedAt: null },
    select: { ...select, userId: true, managerId: true },
  });
  if (!employee) throw AppError.notFound('Employee not found');

  if (employee.userId !== auth.userId && !can(auth, 'users.view')) {
    const caller = await callerEmployee(auth);
    if (!caller || employee.managerId !== caller.id) throw AppError.notFound('Employee not found');
  }
  return employee;
}

export async function getEmployee(auth, id) {
  const employee = await visibleEmployee(auth, id, {
    id: true,
    organisationId: true,
    fullName: true,
    jobRoleId: true,
    startDate: true,
    department: { select: { id: true, name: true } },
    jobRole: { select: { title: true, status: true, profileGeneratedAt: true, updatedAt: true } },
  });
  return toEmployee(employee);
}

/** BE-030: the employee's self-assessed and verified level in each skill. */
export async function getEmployeeCapabilities(auth, id) {
  await visibleEmployee(auth, id, { id: true });
  const capabilities = await prisma.employeeCapability.findMany({
    where: { employeeId: id, organisationId: auth.organisationId },
    orderBy: { skillName: 'asc' },
  });
  return { items: capabilities.map(toCapability), next_cursor: null };
}

export async function getDirectReports(auth, managerId) {
  if (!can(auth, 'users.view')) {
    const caller = await callerEmployee(auth);
    if (caller?.id !== managerId) throw AppError.forbidden();
  }
  const reports = await prisma.employee.findMany({
    where: { managerId, organisationId: auth.organisationId, removedAt: null },
    select: { id: true, fullName: true, jobRoleId: true },
    orderBy: { fullName: 'asc' },
  });
  return { items: reports.map(toDirectReport), next_cursor: null };
}

/** The organisation itself, then its departments (there are no divisions or teams yet). */
export async function getOrgUnits(auth, { parent_id: parentId, updated_since: updatedSince }) {
  const { organisationId } = auth;
  const [organisation, headcount, departments] = await Promise.all([
    prisma.organisation.findUnique({
      where: { id: organisationId },
      select: { id: true, name: true, updatedAt: true },
    }),
    prisma.employee.count({ where: { organisationId, removedAt: null } }),
    prisma.department.findMany({
      where: { organisationId },
      select: {
        id: true,
        name: true,
        updatedAt: true,
        _count: { select: { employees: { where: { removedAt: null } } } },
      },
      orderBy: { name: 'asc' },
    }),
  ]);
  const since = updatedSince ? new Date(updatedSince) : null;
  const items = [
    toOrganisationUnit(organisation, headcount),
    ...departments.map((d) => toDepartmentUnit(d, organisationId)),
  ].filter(
    (unit) => (!parentId || unit.parent_id === parentId) && (!since || new Date(unit.updated_at) >= since),
  );
  return { items, next_cursor: null };
}

async function assertMaySeeJobRole(auth, jobRoleId) {
  if (can(auth, 'structure.view')) return;
  const caller = await callerEmployee(auth);
  if (!caller) throw AppError.notFound('Job role not found');
  if (caller.jobRoleId === jobRoleId) return;
  const report = await prisma.employee.findFirst({
    where: { managerId: caller.id, jobRoleId, organisationId: auth.organisationId, removedAt: null },
    select: { id: true },
  });
  if (!report) throw AppError.notFound('Job role not found');
}

export async function getRole(auth, id) {
  await assertMaySeeJobRole(auth, id);
  const jobRole = await prisma.jobRole.findFirst({
    where: { id, organisationId: auth.organisationId },
    select: {
      id: true,
      title: true,
      overview: true,
      status: true,
      jobDescription: true,
      profileGeneratedAt: true,
      updatedAt: true,
      department: { select: { id: true, name: true } },
      _count: { select: { employees: { where: { removedAt: null } } } },
    },
  });
  if (!jobRole) throw AppError.notFound('Job role not found');
  return toRole(jobRole);
}

/**
 * The skills a job role requires: approved skills of an approved or published role. A draft answers
 * 404, so unreviewed AI suggestions are never used to judge anyone.
 */
export async function getRoleProfile(auth, id, version) {
  await assertMaySeeJobRole(auth, id);
  const jobRole = await prisma.jobRole.findFirst({
    where: { id, organisationId: auth.organisationId },
    select: {
      id: true,
      title: true,
      status: true,
      profileGeneratedAt: true,
      updatedAt: true,
      skills: {
        where: { isApproved: true },
        select: { id: true, skillRef: true, name: true, category: true, requiredLevel: true, weight: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      },
    },
  });
  if (!jobRole || !isAgreed(jobRole)) throw AppError.notFound('This role has no approved skills profile');
  if (version && version !== profileVersion(jobRole)) {
    throw AppError.notFound('This version of the skills profile is not available');
  }
  return toRoleProfile(jobRole);
}

/**
 * BE-022: a skill by its skillKey ("ref:<code>" or "name:<name>"), from the skills library, or
 * else from a job role profile in the organisation (approved skills first). Anyone in the
 * organisation may read skills, as with /api/v1/skills.
 */
export async function getSkill(auth, skillKey) {
  const organisationId = auth.organisationId;
  const at = skillKey.indexOf(':');
  const byRef = skillKey.slice(0, at).toLowerCase() === 'ref';
  const value = skillKey.slice(at + 1).trim();

  const library = await prisma.skill.findFirst({
    where: byRef
      ? { organisationId, ref: { equals: value, mode: 'insensitive' } }
      : { organisationId, nameKey: nameKeyOf(value) },
    select: { name: true, category: true, description: true, isActive: true, updatedAt: true },
    orderBy: { updatedAt: 'desc' },
  });
  const skill =
    library ??
    (await prisma.jobRoleSkill.findFirst({
      where: {
        jobRole: { organisationId },
        ...(byRef
          ? { skillRef: { equals: value, mode: 'insensitive' } }
          : { name: { equals: value, mode: 'insensitive' } }),
      },
      select: { name: true, category: true, description: true, updatedAt: true },
      orderBy: [{ isApproved: 'desc' }, { updatedAt: 'desc' }],
    }));
  if (!skill) throw AppError.notFound('Skill not found');

  const organisation = await prisma.organisation.findUnique({
    where: { id: organisationId },
    select: { levelFramework: true, updatedAt: true },
  });
  const key = byRef ? `ref:${value.toLowerCase()}` : `name:${nameKeyOf(value)}`;
  return toSkill(
    key,
    skill,
    frameworkOf(organisation?.levelFramework),
    organisation?.updatedAt ?? skill.updatedAt,
  );
}

// BE-050  GET /api/ai/v1/development-plans?employee_id=&status=
export async function getDevelopmentPlans(auth, { employee_id: employeeId, status }) {
  await visibleEmployee(auth, employeeId, { id: true });
  return { items: await plansOf(auth.organisationId, employeeId, status), next_cursor: null };
}

// BE-051  GET /api/ai/v1/development-plans/:id  (a plan whose employee the caller may not see is not found)
export async function getDevelopmentPlan(auth, id) {
  const plan = await planById(auth.organisationId, id);
  if (!plan) throw AppError.notFound('Development plan not found');
  try {
    await visibleEmployee(auth, plan.employee_id, { id: true });
  } catch {
    throw AppError.notFound('Development plan not found');
  }
  return plan;
}

/**
 * Skill ids from ?skill_id=, joined with commas by the AI service. A skill name may hold a comma
 * itself, so only a comma before the next "ref:" or "name:" separates two ids.
 */
function skillIdsOf(text) {
  return text
    .split(/,(?=\s*(?:ref|name):)/i)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * BE-040: the organisation's learning library, everyone in it may read it (as at
 * GET /learning/resources). Optional filters: skill (any of), active or retired, changed since.
 * Pages are ordered by id; next_cursor is the last id when there is more.
 */
export async function getCatalogue(auth, query) {
  const skillIds = query.skill_id ? skillIdsOf(query.skill_id) : [];
  const rows = await prisma.learningResource.findMany({
    where: {
      organisationId: auth.organisationId,
      ...(query.status && { isActive: query.status === 'active' }),
      ...(skillIds.length && { skillKeys: { hasSome: skillIds } }),
      ...(query.updated_since && { updatedAt: { gte: new Date(query.updated_since) } }),
      ...(query.cursor && { id: { gt: query.cursor } }),
    },
    orderBy: { id: 'asc' },
    take: query.limit + 1,
  });
  const page = rows.slice(0, query.limit);
  return {
    items: page.map(toCatalogueItem),
    next_cursor: rows.length > query.limit ? page.at(-1).id : null,
  };
}

/** BE-041: one library resource, retired ones included, so the AI can tell a draft it is retired. */
export async function getCatalogueItem(auth, id) {
  const resource = await prisma.learningResource.findFirst({
    where: { id, organisationId: auth.organisationId },
  });
  if (!resource) throw AppError.notFound('Learning resource not found');
  return toCatalogueItem(resource);
}

/** BE-042: an employee's training, newest first, for someone who may see the employee. */
export async function getLearningRecords(auth, employeeId) {
  await visibleEmployee(auth, employeeId, { id: true });
  const training = await prisma.trainingItem.findMany({
    where: { employeeId, organisationId: auth.organisationId },
    include: { resource: { select: { type: true, provider: true, skillKeys: true } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
  });
  return { items: training.map(toLearningRecord), next_cursor: null };
}
