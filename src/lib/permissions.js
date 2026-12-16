/**
 * Everything an organisation role can be allowed to do. Org admins build custom roles by
 * picking from this list. Add an entry here when a new module needs its own permission,
 * then guard its routes with requirePermission('<key>').
 *
 * The built-in "Organisation Admin" role always has every permission, including ones added later.
 */
export const PERMISSIONS = Object.freeze({
  'users.view': 'See the people in the organisation and their roles',
  'users.manage': 'Invite people, change their roles and deactivate them',
  'roles.view': 'See the organisation roles and their permissions',
  'roles.manage': 'Create, edit and delete organisation roles',
  'structure.view': 'See the organisation structure: overview, departments and their health',
  'structure.manage': 'Create, rename and delete departments',
  'profiles.approve': 'Approve job role skills profiles, or send them back for changes',
  'employees.view': 'See employees, their job roles, managers and pending changes',
  'employees.manage': 'Add, import, edit and remove employees (or submit these changes for approval)',
  'employees.approve': 'Approve or reject employee changes submitted by someone else',
  'assessments.view': 'See every capability assessment in the organisation',
  'assessments.manage': 'Run assessment cycles: schedule, activate and close them',
});

export const PERMISSION_KEYS = Object.freeze(Object.keys(PERMISSIONS));

export const ORG_ADMIN_ROLE_NAME = 'Organisation Admin';

/** The permissions a role actually grants (system roles get all of them). */
export function effectivePermissions(role) {
  if (!role) return [];
  if (role.isSystem) return [...PERMISSION_KEYS];
  return role.permissions.filter((p) => PERMISSION_KEYS.includes(p));
}

/**
 * Whether the signed-in user (req.auth) may hand out a role: only org admins can give out the
 * admin role, and nobody can create, edit or assign a role that grants more than they hold.
 * This stops, say, a "users.manage" holder from promoting someone above themselves.
 */
export function canGrant(auth, role) {
  if (role.isSystem) return auth.isOrgAdmin;
  return effectivePermissions(role).every((p) => auth.permissions.includes(p));
}
