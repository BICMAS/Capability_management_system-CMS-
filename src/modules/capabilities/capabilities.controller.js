import * as managerService from './manager.service.js';
import * as meService from './me.service.js';

export async function teamOverview(req, res) {
  res.json(await managerService.getTeamOverview(req.auth, req.validated.query));
}

export async function listTeam(req, res) {
  res.json(await managerService.listTeam(req.auth));
}

export async function skillGaps(req, res) {
  res.json(await managerService.getSkillGaps(req.auth));
}

export async function exportTeam(req, res) {
  const csv = await managerService.exportTeamCsv(req.auth);
  const date = new Date().toISOString().slice(0, 10);
  res.type('text/csv; charset=utf-8').attachment(`team-report-${date}.csv`).send(`\uFEFF${csv}`);
}

export async function memberCapabilities(req, res) {
  const member = await managerService.getMemberCapabilities(req.auth, req.validated.params.employeeId);
  res.json({ member });
}

export async function verifyMember(req, res) {
  const member = await managerService.verifyMemberCapabilities(
    req.auth,
    req.validated.params.employeeId,
    req.body.decisions,
  );
  req.log.info({ employeeId: member.id, decisions: req.body.decisions.length }, 'Capabilities verified');
  res.json({ member });
}

export async function myCapabilities(req, res) {
  res.json({ employee: await meService.getMyCapabilities(req.auth) });
}

export async function selfAssess(req, res) {
  res.json({ employee: await meService.submitSelfAssessment(req.auth, req.body.skills) });
}
