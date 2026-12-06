import { prisma } from '../../lib/prisma.js';
import { canGrant } from '../../lib/permissions.js';
import { issuePasswordSetupToken, sendInviteEmail } from '../../lib/invites.js';
import { AppError } from '../../utils/AppError.js';
import { isUniqueViolation } from '../../utils/prismaErrors.js';

const userSelect = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
  isActive: true,
  passwordHash: true,
  lastLoginAt: true,
  createdAt: true,
  role: { select: { id: true, name: true, isSystem: true, permissions: true } },
  organisation: { select: { name: true } },
};

function toPublicUser({ passwordHash, organisation: _organisation, role, ...user }) {
  return {
    ...user,
    // "invited" until they set a password from the email link.
    status: passwordHash ? 'active' : 'invited',
    role: role ? { id: role.id, name: role.name, isSystem: role.isSystem } : null,
  };
}

/** Loads a user in the caller's organisation, or 404s (users elsewhere look missing). */
async function findOrgUser(organisationId, id) {
  const user = await prisma.user.findFirst({ where: { id, organisationId }, select: userSelect });
  if (!user) throw AppError.notFound('User not found');
  return user;
}

async function findAssignableRole(auth, roleId) {
  const role = await prisma.role.findFirst({
    where: { id: roleId, organisationId: auth.organisationId },
    select: { id: true, isSystem: true, permissions: true },
  });
  if (!role) throw AppError.badRequest('Role not found in this organisation');
  if (!canGrant(auth, role)) {
    throw AppError.forbidden('You cannot assign a role with more access than your own');
  }
  return role;
}

/** Stops an organisation from losing its last active admin. */
async function assertAnotherActiveAdmin(organisationId, excludingUserId) {
  const others = await prisma.user.count({
    where: { organisationId, isActive: true, id: { not: excludingUserId }, role: { isSystem: true } },
  });
  if (others === 0) {
    throw new AppError(409, 'LAST_ADMIN', 'An organisation must keep at least one active Organisation Admin');
  }
}

export async function listUsers(organisationId) {
  const users = await prisma.user.findMany({
    where: { organisationId },
    select: userSelect,
    orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
  });
  return users.map(toPublicUser);
}

export async function getUser(organisationId, id) {
  return toPublicUser(await findOrgUser(organisationId, id));
}

/** Creates a user with no password and emails them a link to set one. */
export async function inviteUser(auth, { roleId, ...data }) {
  await findAssignableRole(auth, roleId);

  const existing = await prisma.user.findUnique({ where: { email: data.email }, select: { id: true } });
  if (existing) throw AppError.conflict(`A user with email ${data.email} already exists`);

  let created;
  try {
    created = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: { ...data, roleId, organisationId: auth.organisationId },
        select: userSelect,
      });
      const token = await issuePasswordSetupToken(user.id, tx);
      return { user, token };
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw AppError.conflict(`A user with email ${data.email} already exists`);
    throw err;
  }

  const inviteSent = await sendInviteEmail(
    {
      email: created.user.email,
      firstName: created.user.firstName,
      organisationName: created.user.organisation.name,
      roleName: created.user.role?.name,
    },
    created.token,
  );
  return { user: toPublicUser(created.user), inviteSent };
}

export async function updateUser(auth, id, data) {
  const target = await findOrgUser(auth.organisationId, id);
  const isSelf = target.id === auth.userId;

  if (isSelf && (data.roleId !== undefined || data.isActive === false)) {
    throw AppError.forbidden('You cannot change your own role or deactivate yourself');
  }
  // Editing someone means you could also lock them out, so their current role must be within your reach.
  if (!isSelf && target.role && !canGrant(auth, target.role)) {
    throw AppError.forbidden('You cannot change a user who has more access than you');
  }

  let newRole = target.role;
  if (data.roleId && data.roleId !== target.role?.id) {
    newRole = await findAssignableRole(auth, data.roleId);
  }

  const losesAdmin =
    target.role?.isSystem && target.isActive && (!newRole?.isSystem || data.isActive === false);
  if (losesAdmin) await assertAnotherActiveAdmin(auth.organisationId, target.id);

  const updated = await prisma.user.update({ where: { id }, data, select: userSelect });
  return toPublicUser(updated);
}

/** Emails a fresh set-password link to a user who has not activated their account yet. */
export async function resendInvite(auth, id) {
  const user = await findOrgUser(auth.organisationId, id);
  if (user.passwordHash) {
    throw new AppError(409, 'ALREADY_ACTIVATED', 'This user has already set their password');
  }
  if (!user.isActive) throw AppError.badRequest('Reactivate this user before resending their invite');

  const token = await prisma.$transaction((tx) => issuePasswordSetupToken(user.id, tx));
  const inviteSent = await sendInviteEmail(
    {
      email: user.email,
      firstName: user.firstName,
      organisationName: user.organisation.name,
      roleName: user.role?.name,
    },
    token,
  );
  return { inviteSent };
}
