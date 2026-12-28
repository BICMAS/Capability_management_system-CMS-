import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../utils/AppError.js';
import { isUniqueViolation } from '../../utils/prismaErrors.js';
import { MAPPING_VALUES } from './employees.schemas.js';
import { inDepartment } from '../../lib/departments.js';
import { aiEvent } from '../../lib/aiEvents.js';

const MAPPING_KEYS = Object.fromEntries(Object.entries(MAPPING_VALUES).map(([k, v]) => [v, k]));

export const employeeSelect = {
  id: true,
  employeeCode: true,
  fullName: true,
  email: true,
  mappingStatus: true,
  location: true,
  startDate: true,
  removedAt: true,
  removalReason: true,
  lastWorkingDay: true,
  createdAt: true,
  updatedAt: true,
  department: { select: { id: true, name: true } },
  jobRole: { select: { id: true, title: true, status: true, isActive: true } },
  manager: { select: { id: true, fullName: true, employeeCode: true } },
  user: { select: { id: true, email: true, isActive: true } },
  _count: { select: { directReports: { where: { removedAt: null } } } },
};

const day = (date) => (date ? date.toISOString().slice(0, 10) : null);
const toDate = (value) => (value ? new Date(`${value}T00:00:00Z`) : null);

export function toPublicEmployee({ _count, mappingStatus, jobRole, startDate, lastWorkingDay, ...e }) {
  return {
    ...e,
    mappingStatus: MAPPING_KEYS[mappingStatus],
    jobRole: jobRole && { ...jobRole, status: jobRole.status.toLowerCase() },
    startDate: day(startDate),
    lastWorkingDay: day(lastWorkingDay),
    status: e.removedAt ? 'removed' : 'current',
    directReportCount: _count?.directReports ?? 0,
  };
}

const unprocessable = (code, message, details) => new AppError(422, code, message, details);

/** Whether this organisation needs a second person to approve employee changes. */
export async function approvalsOn(organisationId) {
  const org = await prisma.organisation.findUnique({
    where: { id: organisationId },
    select: { employeeApprovals: true },
  });
  return Boolean(org?.employeeApprovals);
}

/** A PATCH that moves the employee: job role, department or mapping status. Needs approval when on. */
export function isMappingChange(data) {
  return ['jobRoleId', 'departmentId', 'mappingStatus'].some((k) => data[k] !== undefined);
}

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------

export async function listEmployees(organisationId, query) {
  const { search, departmentId, jobRoleId, managerId, mappingStatus, status, page, pageSize } = query;
  const where = {
    organisationId,
    ...(status === 'current' && { removedAt: null }),
    ...(status === 'removed' && { removedAt: { not: null } }),
    ...(departmentId && { departmentId: await inDepartment(organisationId, departmentId) }),
    ...(jobRoleId && { jobRoleId }),
    ...(managerId && { managerId }),
    ...(mappingStatus && { mappingStatus: MAPPING_VALUES[mappingStatus] }),
    ...(search && {
      OR: ['fullName', 'email', 'employeeCode'].map((f) => ({
        [f]: { contains: search, mode: 'insensitive' },
      })),
    }),
  };
  const [employees, total, groups] = await Promise.all([
    prisma.employee.findMany({
      where,
      select: employeeSelect,
      orderBy: [{ fullName: 'asc' }, { employeeCode: 'asc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.employee.count({ where }),
    prisma.employee.groupBy({
      by: ['mappingStatus'],
      where: { organisationId, removedAt: null },
      _count: { _all: true },
    }),
  ]);
  const summary = { current: 0, aligned: 0, pending: 0, unmapped: 0, exception: 0 };
  for (const g of groups) {
    summary[MAPPING_KEYS[g.mappingStatus]] = g._count._all;
    summary.current += g._count._all;
  }
  return { employees: employees.map(toPublicEmployee), total, page, pageSize, summary };
}

async function findEmployee(organisationId, id) {
  const employee = await prisma.employee.findFirst({ where: { id, organisationId }, select: employeeSelect });
  if (!employee) throw AppError.notFound('Employee not found');
  return employee;
}

export async function getEmployee(organisationId, id) {
  return toPublicEmployee(await findEmployee(organisationId, id));
}

// ---------------------------------------------------------------------------------------------
// Rules shared by create, update, import and approvals. Employee IDs are unique ignoring case.
// ---------------------------------------------------------------------------------------------

/**
 * Works out department, job role and mapping status. A job role brings its department; one from
 * another department, or a deactivated one, is refused. Without a job role the employee is
 * unmapped; a new job role starts as pending until it is confirmed (aligned).
 */
async function placement(organisationId, input, current = null) {
  const jobRoleId = input.jobRoleId !== undefined ? input.jobRoleId : (current?.jobRole?.id ?? null);
  let departmentId =
    input.departmentId !== undefined ? input.departmentId : (current?.department?.id ?? null);
  const roleChanged = jobRoleId !== (current?.jobRole?.id ?? null);

  if (jobRoleId) {
    const role = await prisma.jobRole.findFirst({
      where: { id: jobRoleId, organisationId },
      select: { id: true, departmentId: true, isActive: true },
    });
    if (!role) throw unprocessable('UNKNOWN_JOB_ROLE', 'That job role does not exist in this organisation');
    if (!role.isActive && roleChanged) {
      throw unprocessable('JOB_ROLE_INACTIVE', 'That job role is deactivated');
    }
    if (input.departmentId && input.departmentId !== role.departmentId) {
      throw unprocessable('JOB_ROLE_DEPARTMENT_MISMATCH', 'That job role belongs to another department');
    }
    departmentId = role.departmentId;
  } else if (departmentId && input.departmentId !== undefined) {
    const department = await prisma.department.findFirst({
      where: { id: departmentId, organisationId },
      select: { id: true },
    });
    if (!department) throw unprocessable('UNKNOWN_DEPARTMENT', 'That department does not exist');
  }

  let mappingStatus;
  if (input.mappingStatus) {
    mappingStatus = MAPPING_VALUES[input.mappingStatus];
    if (!jobRoleId && mappingStatus !== 'UNMAPPED') {
      throw unprocessable(
        'NO_JOB_ROLE',
        'Choose a job role before setting the mapping to ' + input.mappingStatus,
      );
    }
    if (jobRoleId && mappingStatus === 'UNMAPPED') {
      throw unprocessable(
        'HAS_JOB_ROLE',
        'An employee with a job role cannot be unmapped; clear the job role',
      );
    }
  } else if (!jobRoleId) mappingStatus = 'UNMAPPED';
  else if (roleChanged) mappingStatus = 'PENDING';
  else mappingStatus = current?.mappingStatus ?? 'PENDING';

  return { departmentId, jobRoleId, mappingStatus };
}

/** The manager must be a current employee, and no one may end up managing their own manager. */
async function checkManager(organisationId, managerId, employeeId = null) {
  if (!managerId) return;
  if (managerId === employeeId) throw unprocessable('MANAGER_LOOP', 'An employee cannot manage themselves');
  const seen = new Set();
  let cursor = managerId;
  let first = true;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const row = await prisma.employee.findFirst({
      where: { id: cursor, organisationId },
      select: { id: true, managerId: true, removedAt: true },
    });
    if (!row) {
      if (first) throw unprocessable('UNKNOWN_MANAGER', 'That manager is not an employee here');
      return;
    }
    if (first && row.removedAt) throw unprocessable('MANAGER_REMOVED', 'That manager has been removed');
    if (employeeId && row.managerId === employeeId) {
      throw unprocessable('MANAGER_LOOP', 'That would make the employee manage their own manager');
    }
    first = false;
    cursor = row.managerId;
  }
}

async function checkUnique(organisationId, { employeeCode, email }, exceptId = null) {
  if (!employeeCode && !email) return;
  const clash = await prisma.employee.findFirst({
    where: {
      organisationId,
      ...(exceptId && { id: { not: exceptId } }),
      OR: [
        ...(employeeCode ? [{ employeeCode: { equals: employeeCode, mode: 'insensitive' } }] : []),
        ...(email ? [{ email }] : []),
      ],
    },
    select: { employeeCode: true, email: true },
  });
  if (!clash) return;
  if (employeeCode && clash.employeeCode.toLowerCase() === employeeCode.toLowerCase()) {
    throw new AppError(409, 'EMPLOYEE_CODE_TAKEN', `Employee ID ${employeeCode} is already in use`);
  }
  throw new AppError(409, 'EMPLOYEE_EMAIL_TAKEN', `${email} is already used by another employee`);
}

/** The organisation's sign-in account with this email, if it is not linked to someone else. */
async function accountFor(organisationId, email, employeeId = null) {
  const user = await prisma.user.findFirst({
    where: { organisationId, email },
    select: { id: true, employee: { select: { id: true } } },
  });
  if (!user || (user.employee && user.employee.id !== employeeId)) return null;
  return user.id;
}

function conflictFrom(err, data) {
  if (!isUniqueViolation(err)) return err;
  return new AppError(
    409,
    'EMPLOYEE_TAKEN',
    `Employee ID ${data.employeeCode} or ${data.email} is already in use`,
  );
}

// ---------------------------------------------------------------------------------------------
// Changes. { checkOnly: true } runs every rule and writes nothing (used when submitting for approval).
// ---------------------------------------------------------------------------------------------

export async function createEmployee(organisationId, data, { checkOnly = false } = {}) {
  await checkUnique(organisationId, data);
  const place = await placement(organisationId, data);
  await checkManager(organisationId, data.managerId ?? null);
  if (checkOnly) return null;
  try {
    const employee = await prisma.employee.create({
      data: {
        organisationId,
        employeeCode: data.employeeCode,
        fullName: data.fullName,
        email: data.email,
        ...place,
        managerId: data.managerId ?? null,
        userId: await accountFor(organisationId, data.email),
        location: data.location ?? null,
        startDate: toDate(data.startDate),
      },
      select: employeeSelect,
    });
    return toPublicEmployee(employee);
  } catch (err) {
    throw conflictFrom(err, data);
  }
}

export async function updateEmployee(organisationId, id, data, { checkOnly = false } = {}) {
  const current = await findEmployee(organisationId, id);
  if (current.removedAt) throw new AppError(409, 'EMPLOYEE_REMOVED', 'Removed employees cannot be changed');
  await checkUnique(organisationId, { employeeCode: data.employeeCode, email: data.email }, id);
  const place = isMappingChange(data) ? await placement(organisationId, data, current) : {};
  if (data.managerId !== undefined) await checkManager(organisationId, data.managerId, id);
  if (checkOnly) return null;

  const { startDate, departmentId: _d, jobRoleId: _j, mappingStatus: _m, ...rest } = data;
  const relink = data.email && data.email !== current.email && !current.user;
  try {
    const employee = await prisma.employee.update({
      where: { id },
      data: {
        ...rest,
        ...place,
        ...(startDate !== undefined && { startDate: toDate(startDate) }),
        ...(relink && { userId: await accountFor(organisationId, data.email, id) }),
      },
      select: employeeSelect,
    });
    if ('jobRoleId' in place && place.jobRoleId !== (current.jobRole?.id ?? null)) {
      await aiEvent(
        organisationId,
        'employee.role.changed',
        { type: 'employee', id },
        {
          employee_id: id,
          role_id: place.jobRoleId,
          previous_role_id: current.jobRole?.id ?? null,
        },
      );
    }
    return toPublicEmployee(employee);
  } catch (err) {
    throw conflictFrom(err, {
      employeeCode: data.employeeCode ?? current.employeeCode,
      email: data.email ?? current.email,
    });
  }
}

/** Keeps the record. Their direct reports need a new manager first. */
export async function removeEmployee(organisationId, id, data, { checkOnly = false } = {}) {
  const current = await findEmployee(organisationId, id);
  if (current.removedAt) throw new AppError(409, 'EMPLOYEE_REMOVED', 'This employee is already removed');
  if (current._count.directReports > 0) {
    throw unprocessable(
      'HAS_DIRECT_REPORTS',
      `${current.fullName} manages ${current._count.directReports} people; give them a new manager first`,
    );
  }
  if (checkOnly) return null;
  const employee = await prisma.employee.update({
    where: { id },
    data: { removedAt: new Date(), removalReason: data.reason, lastWorkingDay: toDate(data.lastWorkingDay) },
    select: employeeSelect,
  });
  // BCMS keeps the record; the AI service erases what it holds about them (coaching, drafts...).
  await aiEvent(organisationId, 'employee.deleted', { type: 'employee', id }, { employee_id: id });
  return toPublicEmployee(employee);
}

// ---------------------------------------------------------------------------------------------
// Import: every row or none. Problems come back by row number (1 = the first data row).
// ---------------------------------------------------------------------------------------------

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const lower = (v) => (v ?? '').trim().toLowerCase();

async function planImport(organisationId, rows) {
  const [departments, roles, existing] = await Promise.all([
    prisma.department.findMany({ where: { organisationId }, select: { id: true, name: true } }),
    prisma.jobRole.findMany({
      where: { organisationId },
      select: { id: true, title: true, departmentId: true, isActive: true },
    }),
    prisma.employee.findMany({
      where: { organisationId },
      select: { id: true, employeeCode: true, email: true, removedAt: true, managerId: true },
    }),
  ]);
  const errors = [];
  const fail = (row, field, message) => errors.push({ row, field, message });
  const deptByName = new Map(departments.map((d) => [lower(d.name), d]));
  const existingByKey = new Map();
  for (const e of existing) {
    existingByKey.set(lower(e.employeeCode), e);
    existingByKey.set(e.email, e);
  }
  const seenCodes = new Map();
  const seenEmails = new Map();
  const planned = [];

  rows.forEach((r, i) => {
    const row = i + 1;
    const email = lower(r.email);
    if (!r.employeeCode) fail(row, 'employeeCode', 'Employee ID is required');
    if (r.fullName.length < 2) fail(row, 'fullName', 'Full name is required');
    if (!EMAIL.test(email)) fail(row, 'email', 'Enter a valid email address');
    const code = lower(r.employeeCode);
    if (code && existingByKey.has(code))
      fail(row, 'employeeCode', `Employee ID ${r.employeeCode} is already in use`);
    if (email && existing.some((e) => e.email === email))
      fail(row, 'email', `${email} is already used by another employee`);
    if (code && seenCodes.has(code))
      fail(row, 'employeeCode', `Same employee ID as row ${seenCodes.get(code)}`);
    if (email && seenEmails.has(email)) fail(row, 'email', `Same email as row ${seenEmails.get(email)}`);
    if (code) seenCodes.set(code, row);
    if (email) seenEmails.set(email, row);

    let department = null;
    if (r.department) {
      department = deptByName.get(lower(r.department));
      if (!department) fail(row, 'department', `No department called "${r.department}"`);
    }
    let jobRole = null;
    if (r.jobRole) {
      const matches = roles.filter(
        (j) => lower(j.title) === lower(r.jobRole) && (!department || j.departmentId === department.id),
      );
      if (matches.length === 0)
        fail(
          row,
          'jobRole',
          `No job role called "${r.jobRole}"${department ? ` in ${department.name}` : ''}`,
        );
      else if (matches.length > 1)
        fail(row, 'jobRole', `"${r.jobRole}" exists in several departments; fill in the department`);
      else if (!matches[0].isActive) fail(row, 'jobRole', `"${r.jobRole}" is deactivated`);
      else jobRole = matches[0];
    }
    if (r.startDate && !DATE.test(r.startDate)) fail(row, 'startDate', 'Use a date like 2026-01-31');

    planned.push({
      row,
      code,
      data: {
        organisationId,
        employeeCode: r.employeeCode,
        fullName: r.fullName,
        email,
        departmentId: jobRole?.departmentId ?? department?.id ?? null,
        jobRoleId: jobRole?.id ?? null,
        mappingStatus: jobRole ? 'PENDING' : 'UNMAPPED',
        location: r.location || null,
        startDate: r.startDate && DATE.test(r.startDate) ? toDate(r.startDate) : null,
      },
      manager: lower(r.manager),
    });
  });

  // Managers: an existing current employee, or another row (by employee ID or email).
  const rowByKey = new Map();
  for (const p of planned) {
    if (p.code) rowByKey.set(p.code, p);
    if (p.data.email) rowByKey.set(p.data.email, p);
  }
  for (const p of planned) {
    if (!p.manager) continue;
    const other = rowByKey.get(p.manager);
    const known = existingByKey.get(p.manager);
    if (other === p) fail(p.row, 'manager', 'An employee cannot manage themselves');
    else if (other) p.managerRow = other;
    else if (known && !known.removedAt) p.managerId = known.id;
    else if (known) fail(p.row, 'manager', `${p.manager} has been removed`);
    else fail(p.row, 'manager', `No employee or row with ID or email "${p.manager}"`);
  }
  // Loops among the new rows (existing staff can't report to new rows, so loops stay inside the file).
  for (const p of planned) {
    const seen = new Set([p]);
    let next = p.managerRow;
    while (next) {
      if (next === p) {
        fail(p.row, 'manager', 'These rows manage each other in a loop');
        break;
      }
      if (seen.has(next)) break; // reports into a loop it is not part of
      seen.add(next);
      next = next.managerRow;
    }
  }
  errors.sort((a, b) => a.row - b.row);
  return { planned, errors };
}

export async function importEmployees(organisationId, { rows, dryRun }, { checkOnly = false } = {}) {
  const { planned, errors } = await planImport(organisationId, rows);
  if (errors.length) {
    if (dryRun) return { valid: false, rows: rows.length, errors };
    throw unprocessable('IMPORT_INVALID', `The file has ${errors.length} problem(s); nothing was imported`, {
      errors,
    });
  }
  if (dryRun || checkOnly) return { valid: true, rows: rows.length, errors: [] };

  const accounts = await prisma.user.findMany({
    where: { organisationId, email: { in: planned.map((p) => p.data.email) }, employee: null },
    select: { id: true, email: true },
  });
  const accountByEmail = new Map(accounts.map((a) => [a.email, a.id]));

  const created = await prisma.$transaction(
    async (tx) => {
      for (const p of planned) {
        const row = await tx.employee.create({
          data: {
            ...p.data,
            managerId: p.managerId ?? null,
            userId: accountByEmail.get(p.data.email) ?? null,
          },
          select: { id: true },
        });
        p.id = row.id;
      }
      for (const p of planned.filter((x) => x.managerRow)) {
        await tx.employee.update({ where: { id: p.id }, data: { managerId: p.managerRow.id } });
      }
      return planned.map((p) => p.id);
    },
    { timeout: 60000 },
  );
  return { valid: true, rows: rows.length, errors: [], created: created.length, employeeIds: created };
}
