import * as aiService from './ai.service.js';

export async function me(req, res) {
  res.json(await aiService.getMe(req.auth));
}

export async function employee(req, res) {
  res.json(await aiService.getEmployee(req.auth, req.validated.params.id));
}

export async function employeeCapabilities(req, res) {
  res.json(await aiService.getEmployeeCapabilities(req.auth, req.validated.params.id));
}

export async function directReports(req, res) {
  res.json(await aiService.getDirectReports(req.auth, req.validated.params.id));
}

export async function orgUnits(req, res) {
  res.json(await aiService.getOrgUnits(req.auth, req.validated.query));
}

export async function role(req, res) {
  res.json(await aiService.getRole(req.auth, req.validated.params.id));
}

export async function roleProfile(req, res) {
  const { params, query } = req.validated;
  res.json(await aiService.getRoleProfile(req.auth, params.id, query.version));
}

export async function skill(req, res) {
  res.json(await aiService.getSkill(req.auth, req.validated.params.skillId));
}

export async function developmentPlans(req, res) {
  res.json(await aiService.getDevelopmentPlans(req.auth, req.validated.query));
}

export async function developmentPlan(req, res) {
  res.json(await aiService.getDevelopmentPlan(req.auth, req.validated.params.id));
}

export async function catalogue(req, res) {
  res.json(await aiService.getCatalogue(req.auth, req.validated.query));
}

export async function catalogueItem(req, res) {
  res.json(await aiService.getCatalogueItem(req.auth, req.validated.params.id));
}

export async function learningRecords(req, res) {
  res.json(await aiService.getLearningRecords(req.auth, req.validated.params.id));
}
