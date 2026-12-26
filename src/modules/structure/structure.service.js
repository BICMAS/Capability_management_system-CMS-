import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../utils/AppError.js';
import { isUniqueViolation } from '../../utils/prismaErrors.js';
import { departmentTree, MAX_DEPARTMENT_DEPTH } from '../../lib/departments.js';
import { countryName } from '../../lib/countries.js';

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
  parentId: true,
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

/** Adds where the department sits: parent, level, path, sub-departments, and totals including them. */
function treeInfo(department, tree, stats) {
  if (!tree) return { parent: null, level: 1, path: [department.name], childCount: 0 };
  const node = tree.nodes.get(department.id);
  const parent = node?.parentId ? tree.nodes.get(node.parentId) : null;
  const subtree = tree.subtreeIds(department.id);
  const sum = (key) => subtree.reduce((n, id) => n + (stats?.get(id)?.[key] ?? 0), 0);
  return {
    parent: parent ? { id: parent.id, name: parent.name } : null,
    level: node?.level ?? 1,
    path: node?.path ?? [department.name],
    childCount: node?.childIds.length ?? 0,
    // Counts for the department and everything under it.
    withSubDepartments: {
      departments: subtree.length,
      roleCount: sum('roleCount'),
      teamSize: sum('teamSize'),
    },
  };
}

function toPublicDepartment(department, stats, tree, allStats) {
  const { profiles, roleCount, teamSize } = stats ?? {
    profiles: emptyProfiles(),
    roleCount: 0,
    teamSize: 0,
  };
  return {
    ...department,
    ...treeInfo(department, tree, allStats),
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
  const [organisation, departments, stats, workforce, alignedEmployees] = await Promise.all([
    prisma.organisation.findUnique({
      where: { id: organisationId },
      select: { name: true, industry: true, country: true },
    }),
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
    organisation: {
      name: organisation?.name ?? null,
      industry: organisation?.industry ?? null,
      country: organisation?.country ?? null,
      countryName: countryName(organisation?.country),
    },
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

export async function listDepartments(organisationId, { search, parentId, view } = {}) {
  const departments = await prisma.department.findMany({
    where: {
      organisationId,
      ...(parentId && { parentId: parentId === 'root' ? null : parentId }),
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
  const [stats, tree] = await Promise.all([departmentStats(organisationId), departmentTree(organisationId)]);
  const list = departments
    .map((d) => toPublicDepartment(d, stats.get(d.id), tree, stats))
    // Parents before their sub-departments: sorted by path.
    .sort((a, b) => a.path.join('\u0000').localeCompare(b.path.join('\u0000')));
  if (view !== 'tree' || search || parentId) return list;
  const byId = new Map(list.map((d) => [d.id, { ...d, children: [] }]));
  const roots = [];
  for (const d of byId.values()) {
    if (d.parentId && byId.has(d.parentId)) byId.get(d.parentId).children.push(d);
    else roots.push(d);
  }
  return roots;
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
  const [stats, tree, roles] = await Promise.all([
    departmentStats(organisationId),
    departmentTree(organisationId),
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
    ...toPublicDepartment(department, stats.get(id), tree, stats),
    // Breadcrumb from the top level down to the parent.
    ancestors: ancestorsOf(tree, id),
    children: (tree.nodes.get(id)?.childIds ?? [])
      .map((c) => tree.nodes.get(c))
      .map((c) => ({
        id: c.id,
        name: c.name,
        label: c.shortName ?? c.name,
        childCount: c.childIds.length,
        teamSize: stats.get(c.id)?.teamSize ?? 0,
        roleCount: stats.get(c.id)?.roleCount ?? 0,
      })),
    roles: roles.map(({ _count, status, ...role }) => ({
      ...role,
      status: status.toLowerCase(),
      profile: PROFILE_BUCKET[status],
      employeeCount: _count.employees,
    })),
  };
}

function ancestorsOf(tree, id) {
  const out = [];
  let node = tree.nodes.get(tree.nodes.get(id)?.parentId);
  while (node && out.length < MAX_DEPARTMENT_DEPTH) {
    out.unshift({ id: node.id, name: node.name });
    node = tree.nodes.get(node.parentId);
  }
  return out;
}

/**
 * Checks a new parent: in the organisation, not the department itself or one of its
 * sub-departments, and the result no deeper than MAX_DEPARTMENT_DEPTH levels.
 */
async function assertParent(organisationId, parentId, id) {
  if (!parentId) return;
  const tree = await departmentTree(organisationId);
  const parent = tree.nodes.get(parentId);
  if (!parent) throw new AppError(422, 'UNKNOWN_PARENT', 'Choose a parent department in your organisation');
  if (id && tree.subtreeIds(id).includes(parentId)) {
    throw new AppError(
      422,
      'DEPARTMENT_LOOP',
      'A department cannot sit under itself or one of its sub-departments',
    );
  }
  const height = id ? tree.height(id) : 1;
  if (parent.level + height > MAX_DEPARTMENT_DEPTH) {
    throw new AppError(422, 'TOO_DEEP', `Departments can be at most ${MAX_DEPARTMENT_DEPTH} levels deep`, {
      parentLevel: parent.level,
      levelsBeingMoved: height,
    });
  }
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
  await assertParent(organisationId, data.parentId);
  try {
    const department = await prisma.department.create({
      data: { ...data, organisationId },
      select: departmentSelect,
    });
    return toPublicDepartment(department, undefined, await departmentTree(organisationId));
  } catch (err) {
    if (isUniqueViolation(err)) throw nameTaken(data.name);
    throw err;
  }
}

export async function updateDepartment(organisationId, id, data) {
  await findDepartment(organisationId, id);
  if (data.name) await assertNameFree(organisationId, data.name, id);
  if (data.parentId) await assertParent(organisationId, data.parentId, id);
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
  const children = await prisma.department.count({ where: { parentId: id } });
  if (children > 0) {
    throw new AppError(409, 'HAS_SUB_DEPARTMENTS', 'Move or delete its sub-departments first', {
      subDepartments: children,
    });
  }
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
    'parent',
    'path',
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
    d.parent?.name ?? '',
    d.path.join(' / '),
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
