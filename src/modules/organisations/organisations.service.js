import { prisma } from '../../lib/prisma.js';
import { ORG_ADMIN_ROLE_NAME } from '../../lib/permissions.js';
import {
  FEATURES,
  FEATURE_KEYS,
  SUBSCRIPTION_TIERS,
  defaultFeaturesFor,
  normaliseFeatures,
} from '../../lib/subscriptionTiers.js';
import { generateReference, initials } from '../../lib/tenantReference.js';
import {
  ORGANISATION_STATUSES,
  adminSetupSelect,
  statusOf,
  statusWhere,
} from '../../lib/organisationStatus.js';
import { inviteLink, issuePasswordSetupToken, sendOrganisationProvisionedEmail } from '../../lib/invites.js';
import { AppError } from '../../utils/AppError.js';
import { isUniqueViolation } from '../../utils/prismaErrors.js';
import { RESERVED_SLUGS, slugField } from './organisations.schemas.js';
import { aiEvent } from '../../lib/aiEvents.js';

const organisationSelect = {
  id: true,
  reference: true,
  name: true,
  slug: true,
  subscriptionTier: true,
  features: true,
  billingCycle: true,
  renewalDate: true,
  shardCount: true,
  status: true,
  isActive: true,
  draftAdminName: true,
  draftAdminEmail: true,
  provisionedAt: true,
  createdAt: true,
  updatedAt: true,
  _count: { select: { users: true } },
  ...adminSetupSelect,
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

const toDateString = (date) => (date ? date.toISOString().slice(0, 10) : null); // "2027-01-12"

/** "Monthly", "12 Jan 2027", or "Annual" for an annual draft with no date yet. */
function renewalLabel(billingCycle, renewalDate) {
  if (billingCycle === 'MONTHLY') return 'Monthly';
  if (!renewalDate) return 'Annual';
  return renewalDate.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** Feature keys -> [{ key, label }] in catalogue order (the "Entitlements" column). */
function entitlementsOf(features) {
  return FEATURE_KEYS.filter((key) => features.includes(key)).map((key) => ({
    key,
    label: FEATURES[key].label,
  }));
}

function toPublicOrganisation({
  _count,
  users,
  draftAdminName,
  draftAdminEmail,
  status,
  billingCycle,
  renewalDate,
  shardCount,
  ...organisation
}) {
  const displayStatus = statusOf({ status, isActive: organisation.isActive, users });
  const tierLabel = organisation.subscriptionTier
    ? SUBSCRIPTION_TIERS[organisation.subscriptionTier].label
    : null;
  return {
    ...organisation,
    initials: initials(organisation.name),
    status: displayStatus,
    statusLabel: ORGANISATION_STATUSES[displayStatus],
    subscriptionTierLabel: tierLabel,
    entitlements: entitlementsOf(organisation.features),
    subscription: {
      tier: organisation.subscriptionTier,
      tierLabel,
      billingCycle,
      renewalDate: toDateString(renewalDate),
      renewalLabel: renewalLabel(billingCycle, renewalDate),
    },
    infrastructure: {
      shardCount,
      // Shards only run once the tenant is provisioned and not suspended.
      activeShards: displayStatus === 'draft' || displayStatus === 'suspended' ? 0 : shardCount,
    },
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

function oneYearFromNow() {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear() + 1, now.getUTCMonth(), now.getUTCDate()));
}

/**
 * Billing fields to store. MONTHLY never has a renewal date. ANNUAL keeps the date given (or the
 * current one); a live organisation without one renews a year from now. Returns {} when unchanged.
 */
function resolveBilling({ billingCycle, renewalDate }, current, { live }) {
  if (billingCycle === undefined && renewalDate === undefined) {
    if (live && current.billingCycle === 'ANNUAL' && !current.renewalDate) {
      return { renewalDate: oneYearFromNow() };
    }
    return {};
  }
  const cycle = billingCycle ?? current.billingCycle ?? 'MONTHLY';
  if (cycle === 'MONTHLY') {
    if (renewalDate) {
      throw AppError.badRequest('renewalDate only applies to ANNUAL billing', [
        {
          location: 'body',
          path: 'renewalDate',
          message: 'Set billingCycle to ANNUAL to use a renewal date',
        },
      ]);
    }
    return { billingCycle: cycle, renewalDate: null };
  }
  const date = renewalDate !== undefined ? renewalDate : current.renewalDate;
  return { billingCycle: cycle, renewalDate: date ?? (live ? oneYearFromNow() : null) };
}

/** A reference ID ("FEE-8831-N31") no other organisation uses. */
async function uniqueReference(name) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const reference = generateReference(name);
    const taken = await prisma.organisation.findUnique({ where: { reference }, select: { id: true } });
    if (!taken) return reference;
  }
  throw new AppError(503, 'REFERENCE_UNAVAILABLE', 'Could not allocate a tenant ID; please try again');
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

/** Emails the admin that their organisation is ready, with its details and their set-password link. */
function inviteAdmin(user, publicOrganisation, token) {
  return sendOrganisationProvisionedEmail(user, publicOrganisation, token);
}

/** "Provision Resources" on a new form: creates an active organisation and invites its admin. */
export async function createOrganisation({
  name,
  slug,
  subscriptionTier,
  features,
  billingCycle,
  renewalDate,
  shardCount,
  admin,
}) {
  const finalSlug = slug ?? slugify(name);
  const slugCheck = slugField.safeParse(finalSlug);
  if (!slugCheck.success) {
    throw AppError.badRequest('Provide a tenant URL slug for this organisation name', [
      { location: 'body', path: 'slug', message: slugCheck.error.issues[0].message },
    ]);
  }

  await Promise.all([assertSlugAvailable(finalSlug), assertEmailAvailable(admin.email)]);
  const billing = resolveBilling({ billingCycle, renewalDate }, {}, { live: true });
  const reference = await uniqueReference(name);

  let created;
  try {
    created = await prisma.$transaction(async (tx) => {
      const organisation = await tx.organisation.create({
        data: {
          name,
          reference,
          slug: finalSlug,
          subscriptionTier,
          features: resolveFeatures({ features, subscriptionTier }),
          ...billing,
          shardCount,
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

  const organisation = toPublicOrganisation(
    await prisma.organisation.findUnique({
      where: { id: created.organisationId },
      select: organisationSelect,
    }),
  );
  const inviteSent = await inviteAdmin(created.user, organisation, created.token);

  return { organisation, admin: toPublicAdmin(created.user), inviteSent };
}

/** "Save Draft" on a new form: stores whatever has been filled in. No users are created. */
export async function createDraft({
  name,
  slug,
  subscriptionTier,
  features,
  billingCycle,
  renewalDate,
  shardCount,
  admin,
}) {
  await Promise.all([
    slug ? assertSlugAvailable(slug) : null,
    admin?.email ? assertEmailAvailable(admin.email) : null,
  ]);
  const billing = resolveBilling({ billingCycle, renewalDate }, {}, { live: false });
  const reference = await uniqueReference(name);

  try {
    const organisation = await prisma.organisation.create({
      data: {
        name,
        reference,
        slug,
        subscriptionTier,
        features: resolveFeatures({ features, subscriptionTier }) ?? [],
        ...billing,
        shardCount,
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
        data: {
          status: 'ACTIVE',
          provisionedAt: new Date(),
          draftAdminName: null,
          draftAdminEmail: null,
          // An annual draft saved without a renewal date renews a year from provisioning.
          ...resolveBilling({}, draft, { live: true }),
        },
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

  const organisation = toPublicOrganisation(
    await prisma.organisation.findUnique({ where: { id }, select: organisationSelect }),
  );
  const inviteSent = await inviteAdmin(created.user, organisation, created.token);

  return { organisation, admin: toPublicAdmin(created.user), inviteSent };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Matches the name, tenant ID (reference), slug, or the exact UUID. "ID: FEE-8831-N31" works too. */
function searchWhere(search) {
  const term = search?.replace(/^id:\s*/i, '').trim();
  if (!term) return undefined;
  const or = [
    { name: { contains: term, mode: 'insensitive' } },
    { reference: { contains: term, mode: 'insensitive' } },
    { slug: { contains: term, mode: 'insensitive' } },
  ];
  if (UUID.test(term)) or.push({ id: term.toLowerCase() });
  return { OR: or };
}

function orderByFor(sort, order) {
  const dir = order ?? (sort === 'createdAt' ? 'desc' : 'asc');
  switch (sort) {
    case 'name':
      return [{ name: dir }, { id: 'asc' }];
    case 'subscription':
      // Ascending: Enterprise Plus, Standard, Pilot / Trial, then drafts with no tier.
      return [{ subscriptionTier: { sort: dir, nulls: 'last' } }, { name: 'asc' }, { id: 'asc' }];
    case 'status':
      // Ascending: drafts, then provisioned (active / MFA pending), then suspended.
      return [{ status: dir }, { isActive: dir === 'asc' ? 'desc' : 'asc' }, { name: 'asc' }, { id: 'asc' }];
    default:
      return [{ createdAt: dir }, { id: 'asc' }];
  }
}

/**
 * The tenant directory: filter by status, search by name or ID, sort by a column, one page at a time.
 * Returns { organisations, pagination: { page, pageSize, total, totalPages } }.
 */
export async function listOrganisations({
  status,
  search,
  sort = 'createdAt',
  order,
  page = 1,
  pageSize = 25,
} = {}) {
  const filters = [statusWhere(status), searchWhere(search)].filter(Boolean);
  const where = filters.length > 0 ? { AND: filters } : {};

  const [total, organisations] = await Promise.all([
    prisma.organisation.count({ where }),
    prisma.organisation.findMany({
      where,
      select: organisationSelect,
      orderBy: orderByFor(sort, order),
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);
  return {
    organisations: organisations.map(toPublicOrganisation),
    pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) },
  };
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
 * Active organisations: name, subscription tier, features, billing, shards and isActive (deactivating blocks
 * every user in it from signing in). The tenant URL and admin are fixed once provisioned.
 * Changing the tier without sending features resets features to the new tier's defaults.
 */
export async function updateOrganisation(
  id,
  { name, slug, subscriptionTier, features, billingCycle, renewalDate, shardCount, isActive, admin },
) {
  const existing = await prisma.organisation.findUnique({
    where: { id },
    select: {
      id: true,
      status: true,
      subscriptionTier: true,
      billingCycle: true,
      renewalDate: true,
      features: true,
      isActive: true,
    },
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
      ...resolveBilling({ billingCycle, renewalDate }, existing, { live: false }),
      shardCount,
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
      ...resolveBilling({ billingCycle, renewalDate }, existing, { live: true }),
      shardCount,
      isActive,
    };
  }

  try {
    const organisation = await prisma.organisation.update({
      where: { id },
      data,
      select: organisationSelect,
    });
    const same = (x, y) => [...(x ?? [])].sort().join() === [...(y ?? [])].sort().join();
    if (
      existing.status !== 'DRAFT' &&
      (!same(existing.features, organisation.features) || existing.isActive !== organisation.isActive)
    ) {
      // The AI service re-reads which AI features the plan includes (BE-005).
      await aiEvent(
        id,
        'tenant.entitlements.changed',
        { type: 'tenant', id },
        { is_active: organisation.isActive },
      );
    }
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
    select: { ...adminSelect, organisation: { select: organisationSelect } },
  });
  if (!user) throw AppError.notFound('Organisation admin not found');
  if (user.passwordHash) {
    throw new AppError(409, 'ALREADY_ACTIVATED', 'This admin has already set their password');
  }

  const token = await prisma.$transaction((tx) => issuePasswordSetupToken(user.id, tx));
  const inviteSent = await inviteAdmin(user, toPublicOrganisation(user.organisation), token);
  // Super admins only: the link lets them hand the invite over themselves when email is not arriving.
  return { inviteSent, inviteUrl: inviteLink(token) };
}
