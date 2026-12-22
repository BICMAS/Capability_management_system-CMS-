import { Router } from 'express';
import { z } from 'zod';

import { authenticate, requireFeature } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { AppError } from '../../utils/AppError.js';
import { FEATURE } from '../recruitment/common.js';
import * as service from './talentAssessments.service.js';

/**
 * AI Talent Assessment (Talent Assessment feature). See talentAssessments.service.js for who may
 * do what. The AI service's reads (BE-060, BE-061, BE-068) are in modules/ai/ai.routes.js.
 */

const inOrganisation = (req, _res, next) => next(req.auth.organisationId ? undefined : AppError.forbidden());

const STATUSES = ['assigned', 'in_progress', 'submitted', 'reviewed'];
const idParams = z.object({ id: z.uuid({ error: 'Invalid id' }) });
const rowParams = idParams.extend({ rowId: z.uuid({ error: 'Invalid rubric row id' }) });
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

const listQuery = z.object({
  status: z.enum(STATUSES).optional(),
  employeeId: z.uuid().optional(),
});
const assignSchema = z.object({
  orgAssessmentId: z.uuid({ error: 'Choose an assessment' }),
  employeeIds: z.array(z.uuid()).min(1, 'Choose at least one employee').max(200),
  type: z.enum(['development', 'promotion']).default('development'),
  dueAt: day.nullish(),
  title: z.string().trim().max(200).nullish(),
});
const responsesSchema = z.object({
  responses: z
    .array(
      z.object({
        item_id: z.uuid(),
        response_text: z.string().max(20000).nullish(),
        selected_option_key: z.uuid().nullish(),
        rating: z.number().int().min(1).max(10).nullish(),
      }),
    )
    .max(500),
});
const scoreSchema = z.object({
  score: z.number().int().min(0).max(10),
  score_source: z.enum(['human', 'ai_accepted', 'ai_overridden']).default('human'),
  comment: z.string().max(4000).nullish(),
  // Also sent by the AI service's commit plan; kept with the score only as far as needed.
  ai_scoring_set_id: z.string().max(200).nullish(),
  scoring_rule: z.string().max(200).nullish(),
  criteria_met: z.array(z.string().max(200)).max(200).nullish(),
  reviewer_id: z.string().max(200).nullish(),
});
const reportSchema = z.object({
  report: z.record(z.string(), z.unknown()),
  source: z
    .object({
      type: z.enum(['ai', 'ai_edited']).optional(),
      draft_id: z.string().max(200).nullish(),
      model: z.string().max(200).nullish(),
      prompt_version: z.string().max(200).nullish(),
    })
    .optional(),
});

// /api/v1/talent/assessments
export const talentAssessmentRouter = Router();
const r = talentAssessmentRouter;
r.use(authenticate, inOrganisation, requireFeature(FEATURE));

// GET /talent/assessments?status=&employeeId= -> { assessments }  (assessments.view or .manage)
r.get('/', validate({ query: listQuery }), async (req, res) =>
  res.json(await service.list(req.auth, req.validated.query)),
);
// POST /talent/assessments { orgAssessmentId, employeeIds, type, dueAt?, title? } -> 201 { assessments, skipped }
r.post('/', validate({ body: assignSchema }), async (req, res) =>
  res.status(201).json(await service.assign(req.auth, req.body)),
);
// DELETE /talent/assessments/:id -> 204  (only before it is submitted)
r.delete('/:id', validate({ params: idParams }), async (req, res) => {
  await service.cancel(req.auth, req.validated.params.id);
  res.status(204).end();
});
// BE-069  GET /talent/assessments/:id/delivery -> { assessment }  (the employee; no answer key)
r.get('/:id/delivery', validate({ params: idParams }), async (req, res) =>
  res.json(await service.delivery(req.auth, req.validated.params.id)),
);
// BE-073  POST /talent/assessments/:id/responses { responses } -> { status, submitted_at }  (the employee)
r.post('/:id/responses', validate({ params: idParams, body: responsesSchema }), async (req, res) =>
  res.json(await service.submit(req.auth, req.validated.params.id, req.body)),
);
// BE-063  PATCH /talent/assessments/:id/rubric/:rowId { score, score_source, comment? } -> { assessment }
r.patch('/:id/rubric/:rowId', validate({ params: rowParams, body: scoreSchema }), async (req, res) => {
  const { id, rowId } = req.validated.params;
  res.json(await service.scoreRow(req.auth, id, rowId, req.body));
});
// BE-067  POST /talent/assessments/:id/reports { report, source } -> 201 { report: { id, created_at } }
r.post('/:id/reports', validate({ params: idParams, body: reportSchema }), async (req, res) =>
  res.status(201).json(await service.addReport(req.auth, req.validated.params.id, req.body)),
);

// BE-072  GET /me/assessments -> { assessments }  (the signed-in employee's). Only this path, so the
// feature check does not reach the other /me routes.
export const myTalentAssessmentRouter = Router();
myTalentAssessmentRouter.get(
  '/assessments',
  authenticate,
  inOrganisation,
  requireFeature(FEATURE),
  async (req, res) => res.json(await service.mine(req.auth)),
);
