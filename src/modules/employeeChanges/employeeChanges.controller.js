import * as service from './employeeChanges.service.js';

export async function getSettings(req, res) {
  res.json(await service.getSettings(req.auth.organisationId));
}

export async function setSettings(req, res) {
  const settings = await service.setSettings(req.auth.organisationId, req.body.enabled);
  req.log.info({ enabled: settings.enabled }, 'Employee approvals setting changed');
  res.json(settings);
}

export async function list(req, res) {
  res.json(await service.listChanges(req.auth, req.validated.query));
}

export async function get(req, res) {
  res.json({ change: await service.getChange(req.auth, req.validated.params.id) });
}

export async function submit(req, res) {
  const change = await service.submitChange(req.auth, req.body);
  req.log.info({ changeId: change.id, kind: change.kind }, 'Employee change submitted');
  res.status(201).json({ change });
}

export async function approve(req, res) {
  const change = await service.approveChange(req.auth, req.validated.params.id);
  req.log.info({ changeId: change.id }, 'Employee change approved');
  res.json({ change });
}

export async function reject(req, res) {
  res.json({ change: await service.rejectChange(req.auth, req.validated.params.id, req.body.note) });
}

export async function cancel(req, res) {
  res.json({ change: await service.cancelChange(req.auth, req.validated.params.id) });
}
