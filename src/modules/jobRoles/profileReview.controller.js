import { LEVELS, SKILL_CATEGORIES } from '../../lib/levels.js';
import * as service from './profileReview.service.js';

const org = (req) => req.auth.organisationId;
const ids = (req) => req.validated.params;

export async function addSkill(req, res) {
  res.status(201).json({ jobRole: await service.addSkill(org(req), ids(req).id, req.body) });
}

export async function updateSkill(req, res) {
  res.json({ jobRole: await service.updateSkill(org(req), ids(req).id, ids(req).skillId, req.body) });
}

export async function deleteSkill(req, res) {
  res.json({ jobRole: await service.deleteSkill(org(req), ids(req).id, ids(req).skillId) });
}

export async function approveSkills(req, res) {
  res.json({ jobRole: await service.approveSkills(org(req), ids(req).id, req.body) });
}

export async function submit(req, res) {
  const jobRole = await service.submitProfile(org(req), ids(req).id);
  req.log.info({ jobRoleId: jobRole.id }, 'Skills profile submitted for review');
  res.json({ jobRole });
}

export async function approve(req, res) {
  const jobRole = await service.approveProfile(org(req), ids(req).id, req.auth.userId);
  req.log.info({ jobRoleId: jobRole.id }, 'Skills profile approved and published');
  res.json({ jobRole });
}

export async function requestChanges(req, res) {
  res.json({ jobRole: await service.requestChanges(org(req), ids(req).id, req.auth.userId, req.body.note) });
}

export async function reopen(req, res) {
  res.json({ jobRole: await service.reopenProfile(org(req), ids(req).id) });
}

export function levels(_req, res) {
  res.json({ levels: LEVELS, categories: SKILL_CATEGORIES });
}
