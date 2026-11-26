import * as authService from './auth.service.js';

export async function login(req, res) {
  const result = await authService.login(req.body);
  req.log.info({ userId: result.user.id }, 'User logged in');
  res.json(result);
}

export async function me(req, res) {
  const user = await authService.getCurrentUser(req.auth.userId);
  res.json({ user });
}

export async function setPassword(req, res) {
  const { email } = await authService.setPassword(req.body);
  res.json({ message: 'Password set. You can now sign in.', email });
}

export async function resetPassword(req, res) {
  const { email } = await authService.resetPassword(req.body);
  res.json({ message: 'Password reset. Check your email for instructions.', email });
}