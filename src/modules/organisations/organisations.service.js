import { prisma } from '../../lib/prisma.js';
import { ORG_ADMIN_ROLE_NAME } from '../../lib/permissions.js';
import { SUBSCRIPTION_TIERS, defaultFeaturesFor, normaliseFeatures } from '../../lib/subscriptionTiers.js';
import { issuePasswordSetupToken, sendInviteEmail } from '../../lib/invites.js';
import { AppError } from '../../utils/AppError.js';
import { isUniqueViolation } from '../../utils/prismaErrors.js';
import { RESERVED_SLUGS, slugField } from './organisations.schemas.js';

const organisationSelect = {
  id: true,
  name: true,
  slug: true,
  subscriptionTier: true,
  features: true,
  status: true,
  isActive: true,
  draftAdminName: true,
  draftAdminEmail: true,
  provisionedAt: true,
  createdAt: true,
  updatedAt: true,
  _count: { select: { users: true } },
};

const adminSelect = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
  isActive: true,
  passwordHash: true,
  lastLoginAt: true,
};

/** draft | active | suspended, for display. */
function displayStatus(organisation) {
  if (organisation.status === 'DRAFT') return 'draft';
  return organisation.isActive ? 'active' : 'suspended';
}

function toPublicOrganisation({ _count, draftAdminName, draftAdminEmail, status, ...organisation }) {
  return {
    ...organisation,
    status: displayStatus({ status, isActive: organisation.isActive }),
    subscriptionTierLabel: organisation.subscriptionTier
      ? SUBSCRIPTION_TIERS[organisation.subscriptionTier].label
      : null,
    userCount: _count.users,
    // Only drafts carry the admin details typed into the form; active ones have real admins.
    ...(status === 'DRAFT' ? { draftAdmin: { name: draftAdminName, email: draftAdminEmail } } : {}),
  };
}

function toPublicAdmin({ passwordHash, ...admin }) {
  // "invited" until they set a password from the email link.
  return { ...admin, status: passwordHash ? 'active' : 'invited' };
}

function slugify(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60)
    .replace(/-$/, '');
}

/** "Ada Lovelace King" -> { firstName: "Ada", lastName: "Lovelace King" }. Single names get an empty last name. */
export function splitFullName(fullName) {
  const [firstName, ...rest] = fullName.trim().split(/\s+/);
  return { firstName, lastName: rest.join(' ') };
}

/**
 * The feature list to store. An explicit list (the ticked boxes) always wins. Without one,
 * choosing a different tier resets the features to that tier's defaults, as the form does.
 * Returns undefined when nothing should change.
 */
function resolveFeatures({ features, subscriptionTier }, current = {}) {
  if (features !== undefined) return normaliseFeatures(features);
  if (subscriptionTier !== undefined && subscriptionTier !== current.subscriptionTier) {
    return defaultFeaturesFor(subscriptionTier);
  }
  return undefined;
}

async function assertSlugAvailable(slug, excludingId) {
  const taken = await prisma.organisation.findUnique({ where: { slug }, select: { id: true } });
  if (taken && taken.id !== excludingId) {
    throw new AppError(409, 'SLUG_TAKEN', `The tenant URL "${slug}" is already in use`);
  }
}

async function assertEmailAvailable(email) {
  const taken = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (taken) throw new AppError(409, 'EMAIL_TAKEN', `A user with email ${email} already exists`);
}

/**
 * Inside a transaction: creates the organisation's built-in admin role, its first admin
 * (no password yet) and a set-password token. Returns the admin user and the raw token.
 */
async function createAdminAccount(tx, organisationId, admin) {
  const role = await tx.role.create({
    data: {
      organisationId,
      name: ORG_ADMIN_ROLE_NAME,
      description: 'Full access to this organisation.',
      isSystem: true,
    },
  });
  const user = await tx.user.create({
    data: { ...splitFullName(admin.name), email: admin.email, organisationId, roleId: role.id },
    select: adminSelect,
  });
  const token = await issuePasswordSetupToken(user.id, tx);
  return { user, token };
}

async function inviteAdmin(user, organisationName, token) {
  return sendInviteEmail({ email: user.email, firstName: user.firstName, organisationName }, token);
}

/** "Provision Resources" on a new form: creates an active organisation and invites its admin. */
export async function createOrganisation({ name, slug, subscriptionTier, features, admin }) {
  const finalSlug = slug ?? slugify(name);
  const slugCheck = slugField.safeParse(finalSlug);
  if (!slugCheck.success) {
    throw AppError.badRequest('Provide a tenant URL slug for this organisation name', [
      { location: 'body', path: 'slug', message: slugCheck.error.issues[0].message },
    ]);
  }

  await Promise.all([assertSlugAvailable(finalSlug), assertEmailAvailable(admin.email)]);

  let created;
  try {
    created = await prisma.$transaction(async (tx) => {
      const organisation = await tx.organisation.create({
        data: {
          name,
          slug: finalSlug,
          subscriptionTier,
          features: resolveFeatures({ features, subscriptionTier }),
          status: 'ACTIVE',
          provisionedAt: new Date(),
        },
        select: { id: true },
      });
      const { user, token } = await createAdminAccount(tx, organisation.id, admin);
      return { organisationId: organisation.id, user, token };
    });
  } catch (err) {
    // Lost a race with another request using the same slug or email.
    if (isUniqueViolation(err)) throw AppError.conflict('That tenant URL or admin email is already in use');
    throw err;
  }

  const inviteSent = await inviteAdmin(created.user, name, created.token);
  const organisation = await prisma.organisation.findUnique({
    where: { id: created.organisationId },
    select: organisationSelect,
  });

  return { organisation: toPublicOrganisation(organisation), admin: toPublicAdmin(created.user), inviteSent };
}

/** "Save Draft" on a new form: stores whatever has been filled in. No users are created. */
export async function createDraft({ name, slug, subscriptionTier, features, admin }) {
  await Promise.all([
    slug ? assertSlugAvailable(slug) : null,
    admin?.email ? assertEmailAvailable(admin.email) : null,
  ]);

  try {
    const organisation = await prisma.organisation.create({
      data: {
        name,
        slug,
        subscriptionTier,
        features: resolveFeatures({ features, subscriptionTier }) ?? [],
        status: 'DRAFT',
        draftAdminName: admin?.name,
        draftAdminEmail: admin?.email,
      },
      select: organisationSelect,
    });
    return toPublicOrganisation(organisation);
  } catch (err) {
    if (isUniqueViolation(err)) throw new AppError(409, 'SLUG_TAKEN', 'That tenant URL is already in use');
    throw err;
  }
}

/**
 * "Provision Resources" on a saved draft: checks the draft is complete, then activates it,
 * creates its admin and emails them a set-password link.
 */
export async function provisionDraft(id) {
  const draft = await prisma.organisation.findUnique({ where: { id }, select: organisationSelect });
  if (!draft) throw AppError.notFound('Organisation not found');
  if (draft.status !== 'DRAFT') {
    throw new AppError(409, 'ALREADY_PROVISIONED', 'This organisation has already been provisioned');
  }

  const missing = [
    ['slug', draft.slug, 'Tenant URL slug is required'],
    ['subscriptionTier', draft.subscriptionTier, 'Subscription tier is required'],
    ['admin.name', draft.draftAdminName, 'Admin name is required'],
    ['admin.email', draft.draftAdminEmail, 'Admin email is required'],
  ]
    .filter(([, value]) => !value)
    .map(([path, , message]) => ({ location: 'draft', path, message }));
  if (missing.length > 0) {
    throw new AppError(400, 'DRAFT_INCOMPLETE', 'Complete the draft before provisioning', missing);
  }

  await Promise.all([assertSlugAvailable(draft.slug, id), assertEmailAvailable(draft.draftAdminEmail)]);

  let created;
  try {
    created = await prisma.$transaction(async (tx) => {
      // Only succeeds if it is still a draft, so two clicks cannot provision twice.
      const { count } = await tx.organisation.updateMany({
        where: { id, status: 'DRAFT' },
        data: { status: 'ACTIVE', provisionedAt: new Date(), draftAdminName: null, draftAdminEmail: null },
      });
      if (count === 0) {
        throw new AppError(409, 'ALREADY_PROVISIONED', 'This organisation has already been provisioned');
      }
      return createAdminAccount(tx, id, { name: draft.draftAdminName, email: draft.draftAdminEmail });
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new AppError(409, 'EMAIL_TAKEN', 'That admin email is already in use');
    throw err;
  }

  const inviteSent = await inviteAdmin(created.user, draft.name, created.token);
  const organisation = await prisma.organisation.findUnique({ where: { id }, select: organisationSelect });

  return { organisation: toPublicOrganisation(organisation), admin: toPublicAdmin(created.user), inviteSent };
}

export async function listOrganisations({ status } = {}) {
  const where = {
    draft: { status: 'DRAFT' },
    active: { status: 'ACTIVE', isActive: true },
    suspended: { status: 'ACTIVE', isActive: false },
  }[status];

  const organisations = await prisma.organisation.findMany({
    where,
    select: organisationSelect,
    orderBy: { createdAt: 'desc' },
  });
  return organisations.map(toPublicOrganisation);
}

export async function getOrganisation(id) {
  const organisation = await prisma.organisation.findUnique({ where: { id }, select: organisationSelect });
  if (!organisation) throw AppError.notFound('Organisation not found');

  const admins = await prisma.user.findMany({
    where: { organisationId: id, role: { isSystem: true } },
    select: adminSelect,
    orderBy: { createdAt: 'asc' },
  });
  return { ...toPublicOrganisation(organisation), admins: admins.map(toPublicAdmin) };
}

/**
 * Drafts: any form field can change (null clears it).
 * Active organisations: name, subscription tier, features and isActive (deactivating blocks
 * every user in it from signing in). The tenant URL and admin are fixed once provisioned.
 * Changing the tier without sending features resets features to the new tier's defaults.
 */
export async function updateOrganisation(id, { name, slug, subscriptionTier, features, isActive, admin }) {
  const existing = await prisma.organisation.findUnique({
    where: { id },
    select: { id: true, status: true, subscriptionTier: true },
  });
  if (!existing) throw AppError.notFound('Organisation not found');

  let data;
  if (existing.status === 'DRAFT') {
    if (isActive !== undefined) {
      throw AppError.badRequest('A draft cannot be activated or deactivated; provision it instead');
    }
    await Promise.all([
      slug ? assertSlugAvailable(slug, id) : null,
      admin?.email ? assertEmailAvailable(admin.email) : null,
    ]);
    data = {
      name,
      slug,
      subscriptionTier,
      features: resolveFeatures({ features, subscriptionTier }, existing),
      draftAdminName: admin?.name,
      draftAdminEmail: admin?.email,
    };
  } else {
    const fixed = [
      slug !== undefined && 'slug',
      admin !== undefined && 'admin',
      subscriptionTier === null && 'subscriptionTier',
    ].filter(Boolean);
    if (fixed.length > 0) {
      throw AppError.badRequest(`These cannot be changed after provisioning: ${fixed.join(', ')}`);
    }
    data = {
      name,
      subscriptionTier,
      features: resolveFeatures({ features, subscriptionTier }, existing),
      isActive,
    };
  }

  try {
    const organisation = await prisma.organisation.update({
      where: { id },
      data,
      select: organisationSelect,
    });
    return toPublicOrganisation(organisation);
  } catch (err) {
    if (isUniqueViolation(err)) throw new AppError(409, 'SLUG_TAKEN', 'That tenant URL is already in use');
    throw err;
  }
}

/** Deletes a draft. Provisioned organisations cannot be deleted (deactivate them instead). */
export async function deleteDraft(id) {
  const { count } = await prisma.organisation.deleteMany({ where: { id, status: 'DRAFT' } });
  if (count === 0) {
    const exists = await prisma.organisation.findUnique({ where: { id }, select: { id: true } });
    if (!exists) throw AppError.notFound('Organisation not found');
    throw new AppError(409, 'NOT_A_DRAFT', 'Only drafts can be deleted; deactivate the organisation instead');
  }
}

/** Whether a tenant URL slug can be used, for live feedback in the setup form. */
export async function checkSlugAvailability(rawSlug) {
  const parsed = slugField.safeParse(rawSlug);
  if (!parsed.success) {
    const reserved = RESERVED_SLUGS.includes(String(rawSlug).trim().toLowerCase());
    return {
      slug: rawSlug,
      available: false,
      reason: reserved ? 'reserved' : 'invalid',
      message: parsed.error.issues[0].message,
    };
  }
  const taken = await prisma.organisation.findUnique({ where: { slug: parsed.data }, select: { id: true } });
  return taken
    ? { slug: parsed.data, available: false, reason: 'taken', message: 'This tenant URL is already in use' }
    : { slug: parsed.data, available: true };
}

/** Sends a new set-password link to an organisation admin who has not activated their account. */
export async function resendAdminInvite(organisationId, userId) {
  const user = await prisma.user.findFirst({
    where: { id: userId, organisationId, role: { isSystem: true } },
    select: { ...adminSelect, organisation: { select: { name: true } } },
  });
  if (!user) throw AppError.notFound('Organisation admin not found');
  if (user.passwordHash) {
    throw new AppError(409, 'ALREADY_ACTIVATED', 'This admin has already set their password');
  }

  const token = await prisma.$transaction((tx) => issuePasswordSetupToken(user.id, tx));
  const inviteSent = await inviteAdmin(user, user.organisation.name, token);
  return { inviteSent };
}
