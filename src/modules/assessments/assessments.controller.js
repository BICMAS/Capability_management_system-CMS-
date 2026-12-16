import * as service from './assessments.service.js';
import * as cycles from './cycles.service.js';

const p = (req) => req.validated.params;

// Cycles
export async function listCycles(req, res) {
  res.json(await cycles.listCycles(req.auth.organisationId, req.validated.query));
}
export async function getCycle(req, res) {
  res.json({ cycle: await cycles.getCycle(req.auth.organisationId, p(req).id) });
}
export async function createCycle(req, res) {
  const cycle = await cycles.createCycle(req.auth, req.body);
  req.log.info({ cycleId: cycle.id }, 'Assessment cycle created');
  res.status(201).json({ cycle });
}
export async function scheduleYear(req, res) {
  res.status(201).json(await cycles.scheduleYear(req.auth, req.body));
}
export async function activateCycle(req, res) {
  const result = await cycles.activateCycle(req.auth, p(req).id, req.body);
  req.log.info({ cycleId: p(req).id, assessed: result.assessed }, 'Assessment cycle activated');
  res.json(result);
}
export async function closeCycle(req, res) {
  res.json({ cycle: await cycles.closeCycle(req.auth.organisationId, p(req).id) });
}
export async function cycleAssessments(req, res) {
  res.json(await cycles.cycleAssessments(req.auth, p(req).id));
}

// Assessments
export async function mine(req, res) {
  res.json({ assessment: await service.mine(req.auth) });
}
export async function mineResults(req, res) {
  res.json({ assessment: await service.mineResults(req.auth) });
}
export async function reviewQueue(req, res) {
  res.json(await service.reviewQueue(req.auth));
}
export async function results(req, res) {
  res.json(await service.results(req.auth));
}
export async function get(req, res) {
  res.json({ assessment: await service.getAssessment(req.auth, p(req).id) });
}
export async function selfRating(req, res) {
  res.json({ assessment: await service.setSelfRating(req.auth, p(req).id, p(req).skillId, req.body.level) });
}
export async function written(req, res) {
  res.json({ assessment: await service.setWritten(req.auth, p(req).id, p(req).skillId, req.body.text) });
}
export async function addEvidence(req, res) {
  res.status(201).json(await service.addEvidence(req.auth, p(req).id, req.validated.body, req.files ?? []));
}
export async function downloadFile(req, res) {
  const file = await service.evidenceFile(req.auth, p(req).id, p(req).evidenceId, p(req).fileId);
  res.type(file.mimeType).attachment(file.fileName).send(Buffer.from(file.data));
}
export async function submit(req, res) {
  const assessment = await service.submit(req.auth, p(req).id);
  req.log.info({ assessmentId: assessment.id }, 'Self-assessment submitted');
  res.json({ assessment });
}
export async function decide(req, res) {
  res.json({ assessment: await service.decide(req.auth, p(req).id, p(req).skillId, req.body) });
}

// Stage 2
export async function calibrate(req, res) {
  res.json({ cycle: await cycles.recordCalibration(req.auth, p(req).id, req.body.note) });
}
export async function release(req, res) {
  const result = await cycles.releaseResults(req.auth, p(req).id);
  req.log.info({ cycleId: p(req).id, released: result.released }, 'Assessment results released');
  res.json(result);
}
export async function extension(req, res) {
  res.json({ assessment: await service.grantExtension(req.auth, p(req).id, req.body) });
}
export async function reviewerOptions(req, res) {
  res.json(await service.reviewerOptions(req.auth, p(req).id));
}
export async function changeReviewer(req, res) {
  res.json({ assessment: await service.changeReviewer(req.auth, p(req).id, req.body) });
}
export async function requestAdjustment(req, res) {
  res
    .status(201)
    .json({ assessment: await service.requestAdjustment(req.auth, p(req).id, req.body.request) });
}
export async function respondAdjustment(req, res) {
  res.json({ assessment: await service.respondAdjustment(req.auth, p(req).id, p(req).index, req.body.text) });
}

// Stage 3
export async function disagree(req, res) {
  res
    .status(201)
    .json({ assessment: await service.disagree(req.auth, p(req).id, p(req).skillId, req.body.reason) });
}
export async function listDisagreements(req, res) {
  res.json(await service.listDisagreements(req.auth));
}
export async function assignSecondReviewer(req, res) {
  res.json({
    assessment: await service.assignSecondReviewer(
      req.auth,
      p(req).id,
      p(req).skillId,
      req.body.reviewerUserId,
    ),
  });
}
export async function secondReviewDecision(req, res) {
  res.json({ assessment: await service.secondReviewDecision(req.auth, p(req).id, p(req).skillId, req.body) });
}
