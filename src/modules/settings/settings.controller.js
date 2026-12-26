import * as service from './settings.service.js';

const p = (req) => req.validated?.params ?? req.params;
const org = (req) => req.auth.organisationId;

export async function listSkills(req, res) {
  res.json(await service.listSkills(org(req), req.validated.query));
}
export async function listDuplicates(req, res) {
  res.json(await service.listDuplicates(org(req)));
}
export async function getSkill(req, res) {
  res.json({ skill: await service.getSkill(org(req), p(req).id) });
}
export async function createSkill(req, res) {
  res.status(201).json({ skill: await service.createSkill(org(req), req.body) });
}
export async function updateSkill(req, res) {
  res.json({ skill: await service.updateSkill(org(req), p(req).id, req.body) });
}
export async function getFramework(req, res) {
  res.json(await service.getFramework(org(req)));
}
export async function updateFramework(req, res) {
  res.json(await service.updateFramework(org(req), req.body));
}
export async function getSettings(req, res) {
  res.json({ settings: await service.getSettings(org(req)) });
}
export async function updateSettings(req, res) {
  res.json({ settings: await service.updateSettings(org(req), req.body) });
}
export async function setLogo(req, res) {
  res.json({ settings: await service.setLogo(org(req), req.file) });
}
export async function removeLogo(req, res) {
  res.json({ settings: await service.removeLogo(org(req)) });
}
