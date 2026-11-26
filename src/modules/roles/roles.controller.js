import * as rolesService from './roles.service.js';

export function listPermissions(_req, res) {
  res.json({ permissions: rolesService.listPermissions() });
}

export async function list(req, res) {
  const roles = await rolesService.listRoles(req.auth.organisationId);
  res.json({ roles });
}

export async function get(req, res) {
  const role = await rolesService.getRole(req.auth.organisationId, req.validated.params.id);
  res.json({ role });
}

export async function create(req, res) {
  const role = await rolesService.createRole(req.auth, req.body);
  req.log.info({ roleId: role.id, organisationId: req.auth.organisationId }, 'Role created');
  res.status(201).json({ role });
}

export async function update(req, res) {
  const role = await rolesService.updateRole(req.auth, req.validated.params.id, req.body);
  res.json({ role });
}

export async function remove(req, res) {
  await rolesService.deleteRole(req.auth, req.validated.params.id);
  res.status(204).end();
}
