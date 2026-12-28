import * as jobRoleService from './jobRoles.service.js';
import { bulkCreateJobRoles } from './bulkUpload.service.js';
import { documentToText } from '../../lib/documentText.js';
import { AppError } from '../../utils/AppError.js';

export async function listJobRoles(req, res) {
  res.json(await jobRoleService.listJobRoles(req.auth.organisationId, req.validated.query));
}

export async function getJobRole(req, res) {
  const jobRole = await jobRoleService.getJobRole(req.auth.organisationId, req.validated.params.id);
  res.json({ jobRole });
}

export async function createJobRole(req, res) {
  const jobRole = await jobRoleService.createJobRole(req.auth.organisationId, req.body);
  req.log.info({ jobRoleId: jobRole.id, organisationId: req.auth.organisationId }, 'Job role created');
  res.status(201).json({ jobRole });
}

export async function bulkCreate(req, res) {
  const jobRoles = await bulkCreateJobRoles(req.auth.organisationId, req.body.roles);
  req.log.info({ organisationId: req.auth.organisationId, created: jobRoles.length }, 'Job roles uploaded');
  res.status(201).json({ jobRoles, created: jobRoles.length });
}

export async function updateJobRole(req, res) {
  const jobRole = await jobRoleService.updateJobRole(
    req.auth.organisationId,
    req.validated.params.id,
    req.body,
  );
  res.json({ jobRole });
}

export async function generateProfile(req, res) {
  const jobRole = await jobRoleService.generateProfile(
    req.auth.organisationId,
    req.validated.params.id,
    req.body,
    { requestId: req.id, accessToken: req.headers.authorization.split(' ')[1] },
  );
  req.log.info(
    { jobRoleId: jobRole.id, skills: jobRole.coverage.total },
    'Job role skills profile generated',
  );
  res.json({ jobRole });
}

/** "Upload JD": returns the file's text for the "Or paste JD text" box. The file is not kept. */
export async function extractText(req, res) {
  if (!req.file) throw AppError.badRequest('Attach the job description as a "file" field');
  const text = await documentToText(req.file);
  res.json({ fileName: req.file.originalname, characters: text.length, text });
}

export async function deleteJobRole(req, res) {
  await jobRoleService.deleteJobRole(req.auth.organisationId, req.validated.params.id);
  req.log.info({ jobRoleId: req.validated.params.id }, 'Job role deleted');
  res.status(204).end();
}
