import { prisma } from '../../lib/prisma.js';
import { generateRoleProfile } from '../../lib/aiService.js';
import { skillKeyOf } from '../../lib/skillKey.js';
import { AppError } from '../../utils/AppError.js';
import { isUniqueViolation } from '../../utils/prismaErrors.js';
import { PROFILE_BUCKET } from '../structure/structure.service.js';
import { STATUS_VALUES } from './jobRoles.schemas.js';
import { inDepartment } from '../../lib/departments.js';

export const listSelect = {
  id: true,
  title: true,
  overview: true,
  status: true,
  isActive: true,
  profileGeneratedAt: true,
  createdAt: true,
  updatedAt: true,
  department: { select: { id: true, name: true, shortName: true } },
  _count: { select: { employees: { where: { removedAt: null } } } },
};

// The edit screen also needs the generation inputs and the skills themselves.
const detailSelect = {
  ...listSelect,
  jobDescription: true,
  useInternalFramework: true,
  useIndustryStandards: true,
  submittedAt: true,
  reviewedAt: true,
  reviewedById: true,
  reviewNote: true,
  skills: {
    select: {
      id: true,
      skillRef: true,
      name: true,
      category: true,
      description: true,
      requiredLevel: true,
      weight: true,
      source: true,
      isApproved: true,
    },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
  },
};

export function toPublicJobRole(
  { _count, status, department, ...role },
  coverage = { approved: 0, total: 0 },
) {
  return {
    ...role,
    status: status.toLowerCase(),
    // Which bar of the overview chart this role counts in: approved, pending or draft.
    profile: PROFILE_BUCKET[status],
    department: { ...department, label: department.shortName ?? department.name },
    employeeCount: _count.employees,
    // "Skill profile coverage": approved skills out of all skills in the profile.
    coverage,
  };
}

/** Map<jobRoleId, { approved, total }> of skills in each role's profile. */
async function coverageFor(jobRoleIds) {
  const coverage = new Map();
  if (jobRoleIds.length === 0) return coverage;
  const groups = await prisma.jobRoleSkill.groupBy({
    by: ['jobRoleId', 'isApproved'],
    where: { jobRoleId: { in: jobRoleIds } },
    _count: { _all: true },
  });
  for (const { jobRoleId, isApproved, _count } of groups) {
    const entry = coverage.get(jobRoleId) ?? { approved: 0, total: 0 };
    entry.total += _count._all;
    if (isApproved) entry.approved += _count._all;
    coverage.set(jobRoleId, entry);
  }
  return coverage;
}

/** The Roles Directory cards, for all active roles in the organisation (filters do not apply). */
async function directorySummary(organisationId) {
  const groups = await prisma.jobRole.groupBy({
    by: ['status'],
    where: { organisationId, isActive: true },
    _count: { _all: true },
  });
  const count = (...statuses) =>
    groups.filter((g) => statuses.includes(g.status)).reduce((sum, g) => sum + g._count._all, 0);
  return {
    totalRoles: count(...Object.values(STATUS_VALUES)),
    approvedProfiles: count('APPROVED', 'PUBLISHED'),
    awaitingReview: count('AWAITING_REVIEW'),
    notProfiled: count('NOT_PROFILED'),
    draft: count('DRAFT'),
    changesRequested: count('CHANGES_REQUESTED'),
  };
}

function orderByFor(sort, order) {
  switch (sort) {
    case 'department':
      return [{ department: { name: order } }, { title: 'asc' }];
    case 'employeeCount':
      return [{ employees: { _count: order } }, { title: 'asc' }];
    case 'updatedAt':
      return [{ updatedAt: order }];
    default:
      return [{ title: order }];
  }
}

export async function listJobRoles(
  organisationId,
  { search, departmentId, status, includeInactive, sort = 'title', order = 'asc' } = {},
) {
  const [roles, summary] = await Promise.all([
    prisma.jobRole.findMany({
      where: {
        organisationId,
        ...(!includeInactive && { isActive: true }),
        ...(departmentId && { departmentId: await inDepartment(organisationId, departmentId) }),
        ...(status && { status: STATUS_VALUES[status] }),
        ...(search && { title: { contains: search, mode: 'insensitive' } }),
      },
      select: listSelect,
      orderBy: orderByFor(sort, order),
    }),
    directorySummary(organisationId),
  ]);
  const coverage = await coverageFor(roles.map((r) => r.id));
  return { jobRoles: roles.map((r) => toPublicJobRole(r, coverage.get(r.id))), summary };
}

async function findJobRole(organisationId, id, select = listSelect) {
  const role = await prisma.jobRole.findFirst({ where: { id, organisationId }, select });
  if (!role) throw AppError.notFound('Job role not found');
  return role;
}

/** One role with everything the Build Role Skills Profile screen shows. */
export async function getJobRole(organisationId, id) {
  const role = await findJobRole(organisationId, id, detailSelect);
  const total = role.skills.length;
  const approved = role.skills.filter((s) => s.isApproved).length;
  // skillKey is what self-assessment and verification refer to (stable across regeneration).
  const skills = role.skills.map((s) => ({ ...s, skillKey: skillKeyOf(s) }));
  return toPublicJobRole({ ...role, skills }, { approved, total });
}

/** The department must belong to the same organisation; otherwise it is treated as not existing. */
async function assertDepartment(organisationId, departmentId) {
  const department = await prisma.department.findFirst({
    where: { id: departmentId, organisationId },
    select: { id: true },
  });
  if (!department) {
    throw new AppError(422, 'DEPARTMENT_NOT_FOUND', 'The selected department does not exist');
  }
}

function titleTaken(title) {
  return new AppError(409, 'JOB_ROLE_EXISTS', `This department already has a role named "${title}"`);
}

/** Titles are unique within a department, ignoring case. */
async function assertTitleFree(departmentId, title, exceptId) {
  const clash = await prisma.jobRole.findFirst({
    where: {
      departmentId,
      title: { equals: title, mode: 'insensitive' },
      ...(exceptId && { id: { not: exceptId } }),
    },
    select: { id: true },
  });
  if (clash) throw titleTaken(title);
}

/** New roles have no skills profile yet ("not profiled"). */
export async function createJobRole(organisationId, data) {
  await assertDepartment(organisationId, data.departmentId);
  await assertTitleFree(data.departmentId, data.title);
  try {
    const role = await prisma.jobRole.create({
      data: { ...data, organisationId, status: 'NOT_PROFILED' },
      select: listSelect,
    });
    return toPublicJobRole(role);
  } catch (err) {
    if (isUniqueViolation(err)) throw titleTaken(data.title);
    throw err;
  }
}

export async function updateJobRole(organisationId, id, data) {
  const current = await findJobRole(organisationId, id);
  const departmentId = data.departmentId ?? current.department.id;
  if (data.departmentId && data.departmentId !== current.department.id) {
    await assertDepartment(organisationId, data.departmentId);
  }
  // Moving a role or renaming it can clash with another role in the target department.
  if (data.title || data.departmentId) {
    await assertTitleFree(departmentId, data.title ?? current.title, id);
  }
  try {
    await prisma.jobRole.update({ where: { id }, data, select: { id: true } });
  } catch (err) {
    if (isUniqueViolation(err)) throw titleTaken(data.title ?? current.title);
    throw err;
  }
  return getJobRole(organisationId, id);
}

/**
 * "Generate & Review": saves the screen's inputs, asks the AI service for a skills profile and
 * replaces the role's skills with it. The role becomes a draft for review. If generation fails,
 * the inputs stay saved.
 *
 * The title and department are enough to generate from. When the role has no objective or job
 * description, the AI service's suggestion fills it; what someone wrote is never replaced.
 */
export async function generateProfile(organisationId, id, inputs, { requestId, accessToken } = {}) {
  if (Object.keys(inputs).length > 0) await updateJobRole(organisationId, id, inputs);

  const role = await findJobRole(organisationId, id, {
    id: true,
    title: true,
    overview: true,
    jobDescription: true,
    useInternalFramework: true,
    useIndustryStandards: true,
    department: { select: { name: true } },
  });
  if (!role.useInternalFramework && !role.useIndustryStandards) {
    throw new AppError(422, 'KNOWLEDGE_SOURCE_REQUIRED', 'Select at least one knowledge source');
  }

  const { skills, objective, jobDescription } = await generateRoleProfile({
    organisationId,
    role: { id: role.id, title: role.title, department: role.department.name, objective: role.overview },
    jobDescription: role.jobDescription,
    sources: { internalFramework: role.useInternalFramework, industryStandards: role.useIndustryStandards },
    requestId,
    accessToken,
  });
  if (skills.length === 0) {
    throw new AppError(502, 'AI_GENERATION_FAILED', 'The AI service did not suggest any skills');
  }

  await prisma.$transaction([
    prisma.jobRoleSkill.deleteMany({ where: { jobRoleId: id } }),
    prisma.jobRoleSkill.createMany({
      data: skills.map((skill, index) => ({ ...skill, jobRoleId: id, sortOrder: index })),
    }),
    prisma.jobRole.update({
      where: { id },
      data: {
        status: 'DRAFT',
        profileGeneratedAt: new Date(),
        ...(!role.overview?.trim() && objective && { overview: objective.slice(0, 4000) }),
        ...(!role.jobDescription?.trim() &&
          jobDescription && { jobDescription: jobDescription.slice(0, 50000) }),
      },
      select: { id: true },
    }),
  ]);
  return getJobRole(organisationId, id);
}

/**
 * Deletes a role nobody has ever been mapped to. A role with employees (even removed ones) keeps
 * their history, so it can only be deactivated (PATCH isActive: false).
 */
export async function deleteJobRole(organisationId, id) {
  await findJobRole(organisationId, id);
  const employees = await prisma.employee.count({ where: { jobRoleId: id } });
  if (employees > 0) {
    throw new AppError(
      409,
      'JOB_ROLE_IN_USE',
      'Employees are mapped to this role. Deactivate it instead, or move them first',
      { employees },
    );
  }
  await prisma.jobRole.delete({ where: { id } });
}
