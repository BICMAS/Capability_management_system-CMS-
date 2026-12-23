import { Router } from 'express';
import { z } from 'zod';

import { validate } from '../../middleware/validate.js';
import { authenticate, requirePermission, requireFeature } from '../../middleware/auth.js';
import * as service from './insights.service.js';

/** Organisation insights: /api/v1/insights (reports.view, Reports feature). */
export const insightsRouter = Router();
insightsRouter.use(authenticate, requirePermission('reports.view'), requireFeature('reports'));

const date = z.iso.date({ error: 'Use a date like 2026-01-31' });
const base = z.object({
  departmentId: z.uuid({ error: 'Invalid department id' }).optional(),
  from: date.optional(),
  to: date.optional(),
});
const inOrder = (q) => !q.from || !q.to || q.from <= q.to;
const query = base.refine(inOrder, 'from must be on or before to');
const gapsQuery = base
  .extend({ limit: z.coerce.number().int().min(1).max(50).default(10) })
  .refine(inOrder, 'from must be on or before to');

// GET /insights/overview?departmentId=&from=&to=
//   -> { period, capabilityScore, people, coverage, atOrAboveRequired, assessmentCompletion, trend, departments }
insightsRouter.get('/overview', validate({ query }), async (req, res) => {
  res.json(await service.overview(req.auth, req.validated.query));
});
// GET /insights/gaps?departmentId=&from=&to=&limit= -> { period, largestGaps, distribution, byCategory }
insightsRouter.get('/gaps', validate({ query: gapsQuery }), async (req, res) => {
  res.json(await service.gaps(req.auth, req.validated.query));
});
const cyclesQuery = z.object({
  departmentId: z.uuid({ error: 'Invalid department id' }).optional(),
  limit: z.coerce.number().int().min(1).max(12).default(3),
});

// GET /insights/cycles?departmentId=&limit=3
//   -> { cycles: [{ id, name, endsOn, people, capabilityScore, requirementsChanged, changedRequirements, departments }],
//        improvements: { compared, gapsClosed, list } }
insightsRouter.get('/cycles', validate({ query: cyclesQuery }), async (req, res) => {
  res.json(await service.cycles(req.auth, req.validated.query));
});
// GET /insights/learning?departmentId=&from=&to= -> { period, training, trainedVsUntrained, bySkill, topResources }
insightsRouter.get('/learning', validate({ query }), async (req, res) => {
  res.json(await service.learning(req.auth, req.validated.query));
});
