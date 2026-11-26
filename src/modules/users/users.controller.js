import * as usersService from './users.service.js';

export async function list(req, res) {
  const users = await usersService.listUsers(req.auth.organisationId);
  res.json({ users });
}

export async function get(req, res) {
  const user = await usersService.getUser(req.auth.organisationId, req.validated.params.id);
  res.json({ user });
}

export async function invite(req, res) {
  const result = await usersService.inviteUser(req.auth, req.body);
  req.log.info({ userId: result.user.id, inviteSent: result.inviteSent }, 'User invited');
  res.status(201).json(result);
}

export async function update(req, res) {
  const user = await usersService.updateUser(req.auth, req.validated.params.id, req.body);
  res.json({ user });
}

export async function resendInvite(req, res) {
  const result = await usersService.resendInvite(req.auth, req.validated.params.id);
  res.json(result);
}
