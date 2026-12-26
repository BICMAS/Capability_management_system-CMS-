import * as authService from './auth.service.js';
import * as microsoft from './microsoft.service.js';

export async function login(req, res) {
  const result = await authService.login(req.body);
  // With an emailed code required, the user is only signed in at /auth/mfa/verify.
  if (result.user) req.log.info({ userId: result.user.id }, 'User logged in');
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

export async function forgotPassword(req, res) {
  await authService.forgotPassword(req.body);
  res.json({ message: 'If that email has an account, we have sent a link to reset the password.' });
}

export async function resetPassword(req, res) {
  const { email } = await authService.setPassword(req.body);
  res.json({ message: 'Password changed. Sign in with your new password.', email });
}

export async function logout(req, res) {
  await authService.logout(req.auth, req.body ?? {});
  res.status(204).end();
}

export async function verifyMfa(req, res) {
  const result = await authService.verifyMfa(req.body);
  req.log.info({ userId: result.user.id }, 'User logged in with a code');
  res.json(result);
}

export async function backupCodeStatus(req, res) {
  res.json(await authService.backupCodeStatus(req.auth.userId));
}

export async function createBackupCodes(req, res) {
  res.status(201).json(await authService.createBackupCodes(req.auth.userId, req.body));
}

export async function resendMfa(req, res) {
  res.json(await authService.resendMfa(req.body));
}

export async function microsoftStart(req, res) {
  const { redirect, ...query } = req.validated.query;
  const { url } = await microsoft.start(query);
  if (redirect === 'true') return res.redirect(302, url);
  return res.json({ url });
}

export async function microsoftCallback(req, res) {
  const result = await microsoft.callback(req.body);
  req.log.info({ userId: result.user.id }, 'User logged in with Microsoft');
  res.json(result);
}

export async function getSso(req, res) {
  res.json({ settings: await microsoft.getSettings(req.auth.organisationId) });
}

export async function updateSso(req, res) {
  res.json({ settings: await microsoft.updateSettings(req.auth.organisationId, req.body) });
}
