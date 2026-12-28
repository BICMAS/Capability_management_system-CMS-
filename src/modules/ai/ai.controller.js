import * as aiService from './ai.service.js';

export async function library(req, res) {
  res.json(await aiService.getLibrary(req.auth, req.validated.query));
}

export async function entitlements(req, res) {
  res.json(await aiService.getEntitlements(req.auth, req.validated.params.id));
}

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

export async function frameworkLevels(req, res) {
  res.json(await aiService.getFrameworkLevels(req.auth));
}

export async function skills(req, res) {
  res.json(await aiService.getSkills(req.auth, req.validated.query));
}

export async function roles(req, res) {
  res.json(await aiService.getRoles(req.auth, req.validated.query));
}

export async function assessmentHistory(req, res) {
  res.json(await aiService.getAssessmentHistory(req.auth, req.validated.params.id));
}

export async function performanceSummary(req, res) {
  res.json(await aiService.getPerformanceSummary(req.auth, req.validated.params.id));
}

export async function evidence(req, res) {
  res.json(await aiService.getEvidence(req.auth, req.validated.params.id));
}

/** BE-071: the file itself, streamed (never stored by the AI service). */
export async function fileContent(req, res) {
  const file = await aiService.getEvidenceFile(req.auth, req.validated.params.id);
  res.type(file.mimeType).attachment(file.fileName).send(Buffer.from(file.data));
}
