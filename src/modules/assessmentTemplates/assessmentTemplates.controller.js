import * as service from './assessmentTemplates.service.js';

export function options(_req, res) {
  res.json(service.getOptions());
}

export async function list(req, res) {
  res.json(await service.listTemplates(req.validated.query));
}

export async function get(req, res) {
  res.json({ template: await service.getTemplate(req.validated.params.id) });
}

export async function create(req, res) {
  const template = await service.createTemplate(req.auth.userId, req.body);
  req.log.info({ templateId: template.id }, 'Master template created');
  res.status(201).json({ template });
}

export async function update(req, res) {
  res.json({ template: await service.updateTemplate(req.validated.params.id, req.body) });
}

/** Returns a handler for publish / archive / restore. */
export const changeStatus = (action) => async (req, res) => {
  const template = await service.changeStatus(req.validated.params.id, action);
  req.log.info({ templateId: template.id, status: template.status }, `Master template ${action}`);
  res.json({ template });
};

export async function remove(req, res) {
  await service.deleteTemplate(req.validated.params.id);
  req.log.info({ templateId: req.validated.params.id }, 'Master template deleted');
  res.status(204).end();
}
