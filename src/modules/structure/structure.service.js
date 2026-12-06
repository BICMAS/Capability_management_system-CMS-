import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../utils/AppError.js';
import { isUniqueViolation } from '../../utils/prismaErrors.js';

/**
 * How each job role status counts on the structure screens: the chart's three bars and the
 * "approved" / "awaiting approval" cards. Changes requested goes back to its author, and a role
 * with no profile yet has nothing approved or pending, so both
 * count as drafts.
 */
export const PROFILE_BUCKET = Object.freeze({
  NOT_PROFILED: 'draft',
  PUBLISHED: 'approved',
  APPROVED: 'approved',
  AWAITING_REVIEW: 'pending',
  CHANGES_REQUESTED: 'draft',
  DRAFT: 'draft',
});

/** A whole-number percentage, rounded down so 100% only ever means "all". 0 when there is nothing to count. */
export function percent(part, whole) {
  return whole > 0 ? Math.floor((part / whole) * 100) : 0;
}

const departmentSelect = {
  id: true,
  name: true,
  shortName: true,
  isCore: true,
  createdAt: true,
  updatedAt: true,
};

function emptyProfiles() {
  return { approved: 0, pending: 0, draft: 0 };
}

/**
 * Per-department counts: active job roles by profile bucket, and current employees.
 * Returns Map<departmentId, { profiles, roleCount, teamSize }>.
 */
async function departmentStats(organisationId, departmentIds) {
  const where = departmentIds ? { in: departmentIds } : undefined;
  const [roleGroups, teamGroups] = await Promise.all([
    prisma.jobRole.groupBy({
      by: ['departmentId', 'status'],
      where: { organisationId, isActive: true, ...(where && { departmentId: where }) },
      _count: { _all: true },
    }),
    prisma.employee.groupBy({
      by: ['departmentId'],
      where: { organisationId, removedAt: null, departmentId: where ?? { not: null } },
      _count: { _all: true },
    }),
  ]);

  const stats = new Map();
  const statsFor = (id) => {
    if (!stats.has(id)) stats.set(id, { profiles: emptyProfiles(), roleCount: 0, teamSize: 0 });
    return stats.get(id);
  };
  for (const group of roleGroups) {
    const entry = statsFor(group.departmentId);
    entry.profiles[PROFILE_BUCKET[group.status]] += group._count._all;
    entry.roleCount += group._count._all;
  }
  for (const group of teamGroups) statsFor(group.departmentId).teamSize = group._count._all;
  return stats;
}

function toPublicDepartment(department, stats) {
  const { profiles, roleCount, teamSize } = stats ?? {
    profiles: emptyProfiles(),
    roleCount: 0,
    teamSize: 0,
  };
  return {
    ...department,
    label: department.shortName ?? department.name,
    roleCount,
    teamSize,
    profiles,
    // Share of the department's roles with an approved skills profile.
    healthPercent: percent(profiles.approved, roleCount),
  };
}

/** The organisation structure overview (HR Admin dashboard). */
export async function getOverview(organisationId) {
  const [departments, stats, workforce, alignedEmployees] = await Promise.all([
    prisma.department.findMany({
      where: { organisationId },
      select: { id: true, name: true, shortName: true },
      orderBy: { name: 'asc' },
    }),
    departmentStats(organisationId),
    prisma.employee.count({ where: { organisationId, removedAt: null } }),
    prisma.employee.count({ where: { organisationId, removedAt: null, mappingStatus: 'ALIGNED' } }),
  ]);

  const totals = emptyProfiles();
  for (const { profiles } of stats.values()) {
    for (const bucket of Object.keys(totals)) totals[bucket] += profiles[bucket];
  }
  const roles = totals.approved + totals.pending + totals.draft;

  return {
    generatedAt: new Date().toISOString(),
    totals: {
      departments: departments.length,
      roles,
      approvedProfiles: totals.approved,
      awaitingApproval: totals.pending,
      draftProfiles: totals.draft,
      workforce,
    },
    profileDistribution: departments.map((d) => {
      const profiles = stats.get(d.id)?.profiles ?? emptyProfiles();
      return {
        departmentId: d.id,
        name: d.name,
        label: d.shortName ?? d.name,
        ...profiles,
        total: profiles.approved + profiles.pending + profiles.draft,
      };
    }),
    structureHealth: {
      approvedProfilesPercent: percent(totals.approved, roles),
      employeeRoleMappingPercent: percent(alignedEmployees, workforce),
      mappedEmployees: alignedEmployees,
    },
  };
}

export async function listDepartments(organisationId, { search } = {}) {
  const departments = await prisma.department.findMany({
    where: {
      organisationId,
      ...(search && {
        OR: [
          { name: { contains: search, mode: 'insensitive' } },
          { shortName: { contains: search, mode: 'insensitive' } },
        ],
      }),
    },
    select: departmentSelect,
    orderBy: { name: 'asc' },
  });
  const stats = await departmentStats(
    organisationId,
    departments.map((d) => d.id),
  );
  return departments.map((d) => toPublicDepartment(d, stats.get(d.id)));
}

async function findDepartment(organisationId, id) {
  const department = await prisma.department.findFirst({
    where: { id, organisationId },
    select: departmentSelect,
  });
  if (!department) throw AppError.notFound('Department not found');
  return department;
}

export async function getDepartment(organisationId, id) {
  const department = await findDepartment(organisationId, id);
  const [stats, roles] = await Promise.all([
    departmentStats(organisationId, [id]),
    prisma.jobRole.findMany({
      where: { organisationId, departmentId: id, isActive: true },
      select: {
        id: true,
        title: true,
        status: true,
        _count: { select: { employees: { where: { removedAt: null } } } },
      },
      orderBy: { title: 'asc' },
    }),
  ]);
  return {
    ...toPublicDepartment(department, stats.get(id)),
    roles: roles.map(({ _count, status, ...role }) => ({
      ...role,
      status: status.toLowerCase(),
      profile: PROFILE_BUCKET[status],
      employeeCount: _count.employees,
    })),
  };
}

function nameTaken(name) {
  return new AppError(409, 'DEPARTMENT_EXISTS', `A department named "${name}" already exists`);
}

/** Department names are unique per organisation, ignoring case ("finance" clashes with "Finance"). */
async function assertNameFree(organisationId, name, exceptId) {
  const clash = await prisma.department.findFirst({
    where: {
      organisationId,
      name: { equals: name, mode: 'insensitive' },
      ...(exceptId && { id: { not: exceptId } }),
    },
    select: { id: true },
  });
  if (clash) throw nameTaken(name);
}

export async function createDepartment(organisationId, data) {
  await assertNameFree(organisationId, data.name);
  try {
    const department = await prisma.department.create({
      data: { ...data, organisationId },
      select: departmentSelect,
    });
    return toPublicDepartment(department);
  } catch (err) {
    if (isUniqueViolation(err)) throw nameTaken(data.name);
    throw err;
  }
}

export async function updateDepartment(organisationId, id, data) {
  await findDepartment(organisationId, id);
  if (data.name) await assertNameFree(organisationId, data.name, id);
  try {
    await prisma.department.update({ where: { id }, data, select: { id: true } });
  } catch (err) {
    if (isUniqueViolation(err)) throw nameTaken(data.name);
    throw err;
  }
  return getDepartment(organisationId, id);
}

/** Only an empty department can be deleted: no job roles (even deactivated) and no employees (even removed). */
export async function deleteDepartment(organisationId, id) {
  await findDepartment(organisationId, id);
  const [roles, employees] = await Promise.all([
    prisma.jobRole.count({ where: { departmentId: id } }),
    prisma.employee.count({ where: { departmentId: id } }),
  ]);
  if (roles > 0 || employees > 0) {
    throw new AppError(
      409,
      'DEPARTMENT_IN_USE',
      'Move or remove the job roles and employees in this department before deleting it',
      { jobRoles: roles, employees },
    );
  }
  await prisma.department.delete({ where: { id } });
}

function csvCell(value) {
  const text = String(value ?? '');
  // Quote anything with a delimiter, quote or newline; neutralise spreadsheet formulas.
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** All departments with their counts, as CSV (the "Export" button). */
export async function exportDepartmentsCsv(organisationId) {
  const departments = await listDepartments(organisationId);
  const header = [
    'name',
    'short_name',
    'core',
    'roles',
    'team_size',
    'approved_profiles',
    'pending_profiles',
    'draft_profiles',
    'health_percent',
  ];
  const rows = departments.map((d) => [
    d.name,
    d.shortName,
    d.isCore ? 'yes' : 'no',
    d.roleCount,
    d.teamSize,
    d.profiles.approved,
    d.profiles.pending,
    d.profiles.draft,
    d.healthPercent,
  ]);
  return [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
