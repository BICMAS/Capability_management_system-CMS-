import { prisma } from '../../lib/prisma.js';
import { PERMISSIONS, canGrant, effectivePermissions } from '../../lib/permissions.js';
import { AppError } from '../../utils/AppError.js';
import { isUniqueViolation } from '../../utils/prismaErrors.js';

const roleSelect = {
  id: true,
  name: true,
  description: true,
  permissions: true,
  isSystem: true,
  createdAt: true,
  updatedAt: true,
  _count: { select: { users: true } },
};

function toPublicRole({ _count, ...role }) {
  return { ...role, permissions: effectivePermissions(role), userCount: _count.users };
}

function nameTaken(name) {
  return AppError.conflict(`A role named "${name}" already exists in this organisation`);
}

/** Loads a role in the caller's organisation, or 404s (roles in other organisations look missing). */
async function findOrgRole(organisationId, id) {
  const role = await prisma.role.findFirst({ where: { id, organisationId }, select: roleSelect });
  if (!role) throw AppError.notFound('Role not found');
  return role;
}

function assertEditable(role) {
  if (role.isSystem) {
    throw new AppError(403, 'SYSTEM_ROLE', 'The Organisation Admin role cannot be changed or deleted');
  }
}

function assertCanGrant(auth, permissions) {
  if (!canGrant(auth, { isSystem: false, permissions })) {
    throw AppError.forbidden('You cannot grant permissions that you do not have yourself');
  }
}

export function listPermissions() {
  return Object.entries(PERMISSIONS).map(([key, description]) => ({ key, description }));
}

export async function listRoles(organisationId) {
  const roles = await prisma.role.findMany({
    where: { organisationId },
    select: roleSelect,
    // The admin role first, then alphabetical.
    orderBy: [{ isSystem: 'desc' }, { name: 'asc' }],
  });
  return roles.map(toPublicRole);
}

export async function getRole(organisationId, id) {
  return toPublicRole(await findOrgRole(organisationId, id));
}

export async function createRole(auth, data) {
  assertCanGrant(auth, data.permissions);
  try {
    const role = await prisma.role.create({
      data: { ...data, organisationId: auth.organisationId },
      select: roleSelect,
    });
    return toPublicRole(role);
  } catch (err) {
    if (isUniqueViolation(err)) throw nameTaken(data.name);
    throw err;
  }
}

export async function updateRole(auth, id, data) {
  const role = await findOrgRole(auth.organisationId, id);
  assertEditable(role);
  // You may only edit roles that grant nothing beyond your own access, before and after the change.
  assertCanGrant(auth, role.permissions);
  if (data.permissions) assertCanGrant(auth, data.permissions);

  try {
    const updated = await prisma.role.update({ where: { id }, data, select: roleSelect });
    return toPublicRole(updated);
  } catch (err) {
    if (isUniqueViolation(err)) throw nameTaken(data.name);
    throw err;
  }
}

export async function deleteRole(auth, id) {
  const role = await findOrgRole(auth.organisationId, id);
  assertEditable(role);
  assertCanGrant(auth, role.permissions);
  if (role._count.users > 0) {
    throw new AppError(
      409,
      'ROLE_IN_USE',
      `This role is assigned to ${role._count.users} user(s). Move them to another role first.`,
    );
  }
  await prisma.role.delete({ where: { id } });
}
