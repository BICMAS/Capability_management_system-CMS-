// The status shown for an organisation in the directory and on the dashboard.
//
//   draft        saved from the setup form, not provisioned yet
//   mfa_pending  provisioned, but no organisation admin has finished account setup yet
//                (set their password from the invite; MFA enrolment will join this check once MFA exists)
//   active       provisioned and an admin has finished setup
//   suspended    deactivated by a super admin; nobody in it can sign in

export const ORGANISATION_STATUSES = Object.freeze({
  draft: 'Draft',
  mfa_pending: 'MFA Pending',
  active: 'Active',
  suspended: 'Suspended',
});

export const ORGANISATION_STATUS_KEYS = Object.freeze(Object.keys(ORGANISATION_STATUSES));

const setUpAdmin = { role: { isSystem: true }, passwordHash: { not: null } };

/** Add to an organisation `select` so statusOf() can tell active from mfa_pending. */
export const adminSetupSelect = {
  users: { where: setUpAdmin, select: { id: true }, take: 1 },
};

/** Prisma `where` for one status key. */
export function statusWhere(status) {
  switch (status) {
    case 'draft':
      return { status: 'DRAFT' };
    case 'mfa_pending':
      return { status: 'ACTIVE', isActive: true, users: { none: setUpAdmin } };
    case 'active':
      return { status: 'ACTIVE', isActive: true, users: { some: setUpAdmin } };
    case 'suspended':
      return { status: 'ACTIVE', isActive: false };
    default:
      return undefined;
  }
}

/** Status key for an organisation selected with adminSetupSelect. */
export function statusOf({ status, isActive, users }) {
  if (status === 'DRAFT') return 'draft';
  if (!isActive) return 'suspended';
  return users?.length > 0 ? 'active' : 'mfa_pending';
}
