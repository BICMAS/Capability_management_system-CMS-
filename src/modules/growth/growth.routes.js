import { Router } from 'express';

import { validate } from '../../middleware/validate.js';
import { authenticate } from '../../middleware/auth.js';
import { AppError } from '../../utils/AppError.js';
import { evidenceFiles } from '../assessments/assessments.routes.js';
import {
  idParams,
  fileParams,
  createGoalSchema,
  updateGoalSchema,
  listGoalsQuery,
  evidenceSchema,
  listEvidenceQuery,
  timelineQuery,
} from './growth.schemas.js';
import * as service from './growth.service.js';

/** The signed-in employee's goals, evidence and timeline. Mounted at /api/v1/me. */
export const growthRouter = Router();
growthRouter.use(
  // The Manager Hub /me router mounted before this one may have signed the request in already.
  (req, res, next) => (req.auth ? next() : authenticate(req, res, next)),
  (req, _res, next) => next(req.auth.organisationId ? undefined : AppError.forbidden()),
);
const p = (req) => req.validated.params;

// GET /me/goals?status= -> { goals, summary }
growthRouter.get('/goals', validate({ query: listGoalsQuery }), async (req, res) => {
  res.json(await service.listGoals(req.auth, req.validated.query));
});
// POST /me/goals  { title, description?, skillKey?, targetLevel?, dueDate? } -> 201 { goal }
growthRouter.post('/goals', validate({ body: createGoalSchema }), async (req, res) => {
  res.status(201).json({ goal: await service.createGoal(req.auth, req.body) });
});
// GET /me/goals/:id -> { goal }  (with its evidence and the current levels for its skill)
growthRouter.get('/goals/:id', validate({ params: idParams }), async (req, res) => {
  res.json({ goal: await service.getGoal(req.auth, p(req).id) });
});
// PATCH /me/goals/:id  { title?, description?, skillKey?, targetLevel?, dueDate?, progress?, progressNote?, status? }
growthRouter.patch('/goals/:id', validate({ params: idParams, body: updateGoalSchema }), async (req, res) => {
  res.json({ goal: await service.updateGoal(req.auth, p(req).id, req.body) });
});

// GET /me/evidence?goalId=&skillKey= -> { evidence }
growthRouter.get('/evidence', validate({ query: listEvidenceQuery }), async (req, res) => {
  res.json(await service.listEvidence(req.auth, req.validated.query));
});
// POST /me/evidence  multipart: title, kind, notes?, workDate?, goalId?, skillKey?, files[] -> 201 { evidence }
growthRouter.post('/evidence', evidenceFiles, validate({ body: evidenceSchema }), async (req, res) => {
  res.status(201).json({ evidence: await service.addEvidence(req.auth, req.body, req.files ?? []) });
});
// GET /me/evidence/:id/files/:fileId -> the file
growthRouter.get('/evidence/:id/files/:fileId', validate({ params: fileParams }), async (req, res) => {
  const file = await service.evidenceFile(req.auth, p(req).id, p(req).fileId);
  res.type(file.mimeType).attachment(file.fileName).send(Buffer.from(file.data));
});

// GET /me/timeline?limit= -> { events: [{ type, at, title, ... }] }
growthRouter.get('/timeline', validate({ query: timelineQuery }), async (req, res) => {
  res.json(await service.timeline(req.auth, req.validated.query));
});
