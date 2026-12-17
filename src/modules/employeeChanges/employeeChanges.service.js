import { prisma } from '../../lib/prisma.js';
import { notify } from '../../lib/notify.js';
import { AppError } from '../../utils/AppError.js';
import * as employees from '../employees/employees.service.js';

const changeSelect = {
  id: true,
  kind: true,
  status: true,
  payload: true,
  summary: true,
  result: true,
  createdAt: true,
  decidedAt: true,
  decisionNote: true,
  submittedById: true,
  employee: { select: { id: true, fullName: true, employeeCode: true } },
  submittedBy: { select: { id: true, firstName: true, lastName: true } },
  decidedBy: { select: { id: true, firstName: true, lastName: true } },
};

const person = (u) => u && { id: u.id, name: `${u.firstName} ${u.lastName}` };

/** What the signed-in user may do with this change, with the reason when they can't decide. */
function present(change, auth) {
  const pending = change.status === 'PENDING';
  const mine = change.submittedById === auth.userId;
  let blocker = null;
  if (!pending) blocker = 'This change has already been decided';
  else if (mine) blocker = 'You submitted this change; someone else must approve it';
  else if (!auth.permissions.includes('employees.approve'))
    blocker = 'You need permission to approve employee changes';
  const { submittedById: _s, submittedBy, decidedBy, createdAt, kind, status, ...rest } = change;
  return {
    ...rest,
    kind: kind.toLowerCase(),
    status: status.toLowerCase(),
    submittedBy: person(submittedBy),
    submittedAt: createdAt,
    decidedBy: person(decidedBy),
    canDecide: blocker === null,
    blocker,
    canCancel: pending && mine,
  };
}

const KIND = { new_employee: 'NEW_EMPLOYEE', import: 'IMPORT', mapping: 'MAPPING', removal: 'REMOVAL' };

export async function getSettings(organisationId) {
  return { enabled: await employees.approvalsOn(organisationId) };
}

export async function setSettings(organisationId, enabled) {
  await prisma.organisation.update({ where: { id: organisationId }, data: { employeeApprovals: enabled } });
  return { enabled };
}

export async function listChanges(auth, { status, kind, mine, employeeId }) {
  const organisationId = auth.organisationId;
  const where = {
    organisationId,
    ...(status !== 'all' && { status: status.toUpperCase() }),
    ...(kind && { kind: KIND[kind] }),
    ...(mine && { submittedById: auth.userId }),
    ...(employeeId && { employeeId }),
  };
  const [changes, pendingCount] = await Promise.all([
    prisma.workforceChange.findMany({
      where,
      select: changeSelect,
      orderBy: { createdAt: 'desc' },
      take: 500,
    }),
    prisma.workforceChange.count({ where: { organisationId, status: 'PENDING' } }),
  ]);
  return { changes: changes.map((c) => present(c, auth)), pendingCount };
}

async function findChange(organisationId, id) {
  const change = await prisma.workforceChange.findFirst({
    where: { id, organisationId },
    select: changeSelect,
  });
  if (!change) throw AppError.notFound('Change not found');
  return change;
}

export async function getChange(auth, id) {
  return present(await findChange(auth.organisationId, id), auth);
}

/** Employee IDs and emails already waiting in another pending new employee or import. */
async function pendingIdentities(organisationId) {
  const pending = await prisma.workforceChange.findMany({
    where: { organisationId, status: 'PENDING', kind: { in: ['NEW_EMPLOYEE', 'IMPORT'] } },
    select: { kind: true, payload: true },
  });
  const codes = new Set();
  const emails = new Set();
  for (const c of pending) {
    const rows = c.kind === 'IMPORT' ? c.payload.rows : [c.payload];
    for (const r of rows) {
      if (r.employeeCode) codes.add(String(r.employeeCode).trim().toLowerCase());
      if (r.email) emails.add(String(r.email).trim().toLowerCase());
    }
  }
  return { codes, emails };
}

async function assertNotPending(organisationId, rows) {
  const { codes, emails } = await pendingIdentities(organisationId);
  for (const r of rows) {
    const code = String(r.employeeCode ?? '')
      .trim()
      .toLowerCase();
    const email = String(r.email ?? '')
      .trim()
      .toLowerCase();
    if ((code && codes.has(code)) || (email && emails.has(email))) {
      throw new AppError(
        409,
        'CHANGE_PENDING',
        `${r.fullName || r.email} is already waiting for approval in another change`,
      );
    }
  }
}

/** Runs the employee rules without writing, and works out the one-line summary. */
async function check(organisationId, { kind, employeeId, data }) {
  switch (kind) {
    case 'new_employee':
      await assertNotPending(organisationId, [data]);
      await employees.createEmployee(organisationId, data, { checkOnly: true });
      return `New employee: ${data.fullName} (${data.employeeCode})`;
    case 'import':
      await assertNotPending(organisationId, data.rows);
      await employees.importEmployees(organisationId, { ...data, dryRun: false }, { checkOnly: true });
      return `Import of ${data.rows.length} employee${data.rows.length === 1 ? '' : 's'}`;
    case 'mapping': {
      await employees.updateEmployee(organisationId, employeeId, data, { checkOnly: true });
      const e = await employees.getEmployee(organisationId, employeeId);
      return `Mapping change for ${e.fullName} (${e.employeeCode})`;
    }
    case 'removal': {
      await employees.removeEmployee(organisationId, employeeId, data, { checkOnly: true });
      const e = await employees.getEmployee(organisationId, employeeId);
      return `Removal of ${e.fullName} (${e.employeeCode})`;
    }
    default:
      throw AppError.badRequest('Unknown change');
  }
}

export async function submitChange(auth, body) {
  const organisationId = auth.organisationId;
  if (body.employeeId) {
    const open = await prisma.workforceChange.findFirst({
      where: { organisationId, employeeId: body.employeeId, status: 'PENDING' },
      select: { id: true },
    });
    if (open) {
      throw new AppError(409, 'CHANGE_PENDING', 'This employee already has a change waiting for approval', {
        changeId: open.id,
      });
    }
  }
  const summary = await check(organisationId, body);
  const change = await prisma.workforceChange.create({
    data: {
      organisationId,
      kind: KIND[body.kind],
      employeeId: body.employeeId ?? null,
      payload: body.data,
      summary,
      submittedById: auth.userId,
    },
    select: changeSelect,
  });
  return present(change, auth);
}

async function apply(organisationId, change) {
  const data = change.payload;
  switch (change.kind) {
    case 'NEW_EMPLOYEE': {
      const e = await employees.createEmployee(organisationId, data);
      return { employeeIds: [e.id] };
    }
    case 'IMPORT': {
      const r = await employees.importEmployees(organisationId, { rows: data.rows, dryRun: false });
      return { employeeIds: r.employeeIds };
    }
    case 'MAPPING':
      await employees.updateEmployee(organisationId, change.employee.id, data);
      return { employeeIds: [change.employee.id] };
    case 'REMOVAL':
      await employees.removeEmployee(organisationId, change.employee.id, data);
      return { employeeIds: [change.employee.id] };
    default:
      throw AppError.badRequest('Unknown change');
  }
}

function assertCanDecide(change, auth) {
  if (change.status !== 'PENDING')
    throw new AppError(409, 'CHANGE_DECIDED', 'This change has already been decided');
  if (change.submittedById === auth.userId) {
    throw new AppError(403, 'OWN_CHANGE', 'You submitted this change; someone else must approve it');
  }
}

/**
 * Claims the change with one conditional update so two approvers can't both apply it, then
 * applies it. If it can no longer be applied, it goes back to pending and the error is returned.
 */
export async function approveChange(auth, id) {
  const organisationId = auth.organisationId;
  const change = await findChange(organisationId, id);
  assertCanDecide(change, auth);
  if ((change.kind === 'MAPPING' || change.kind === 'REMOVAL') && !change.employee) {
    throw new AppError(409, 'EMPLOYEE_GONE', 'The employee in this change no longer exists; reject it');
  }
  const claimed = await prisma.workforceChange.updateMany({
    where: { id, organisationId, status: 'PENDING' },
    data: { status: 'APPROVED', decidedById: auth.userId, decidedAt: new Date() },
  });
  if (claimed.count === 0) throw new AppError(409, 'CHANGE_DECIDED', 'This change has already been decided');
  let result;
  try {
    result = await apply(organisationId, change);
  } catch (err) {
    await prisma.workforceChange.updateMany({
      where: { id, status: 'APPROVED' },
      data: { status: 'PENDING', decidedById: null, decidedAt: null },
    });
    throw err;
  }
  const updated = await prisma.workforceChange.update({
    where: { id },
    data: { result },
    select: changeSelect,
  });
  await notify(organisationId, [change.submittedById], {
    kind: 'change_approved',
    title: 'Your employee change was approved',
    link: `/employee-changes/${id}`,
  });
  return present(updated, auth);
}

export async function rejectChange(auth, id, note) {
  const change = await findChange(auth.organisationId, id);
  assertCanDecide(change, auth);
  const done = await prisma.workforceChange.updateMany({
    where: { id, status: 'PENDING' },
    data: { status: 'REJECTED', decidedById: auth.userId, decidedAt: new Date(), decisionNote: note },
  });
  if (done.count === 0) throw new AppError(409, 'CHANGE_DECIDED', 'This change has already been decided');
  await notify(auth.organisationId, [change.submittedById], {
    kind: 'change_rejected',
    title: 'Your employee change was rejected',
    body: note ?? null,
    link: `/employee-changes/${id}`,
  });
  return present(await findChange(auth.organisationId, id), auth);
}

export async function cancelChange(auth, id) {
  const change = await findChange(auth.organisationId, id);
  if (change.status !== 'PENDING')
    throw new AppError(409, 'CHANGE_DECIDED', 'This change has already been decided');
  if (change.submittedById !== auth.userId) {
    throw new AppError(403, 'NOT_SUBMITTER', 'Only the person who submitted a change can cancel it');
  }
  const done = await prisma.workforceChange.updateMany({
    where: { id, status: 'PENDING' },
    data: { status: 'CANCELLED', decidedAt: new Date() },
  });
  if (done.count === 0) throw new AppError(409, 'CHANGE_DECIDED', 'This change has already been decided');
  return present(await findChange(auth.organisationId, id), auth);
}
