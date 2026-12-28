import { Router } from 'express';

import { validate } from '../../middleware/validate.js';
import { authenticate, requirePermission, requireFeature } from '../../middleware/auth.js';
import { AppError } from '../../utils/AppError.js';
import {
  idParams,
  createResourceSchema,
  updateResourceSchema,
  listResourcesQuery,
  allocateSchema,
  updateTrainingSchema,
  listTrainingQuery,
  listPlansQuery,
} from './learning.schemas.js';
import * as service from './learning.service.js';
import { adjustPlanSchema, createPlanSchema } from '../developmentPlans/developmentPlans.schemas.js';
import * as plans from '../developmentPlans/developmentPlans.service.js';

/** Everything here needs the L&D Library feature. */
const base = () => {
  const r = Router();
  r.use(authenticate, (req, _res, next) => next(req.auth.organisationId ? undefined : AppError.forbidden()));
  r.use(requireFeature('ld_library'));
  return r;
};
const canManage = requirePermission('learning.manage');
const p = (req) => req.validated.params;

// /api/v1/learning
export const learningRouter = base();
// GET /learning/resources?search=&type=&skillKey=&includeInactive= -> { resources }
learningRouter.get('/resources', validate({ query: listResourcesQuery }), async (req, res) => {
  res.json(await service.listResources(req.auth, req.validated.query));
});
// POST /learning/resources  { title, type, provider?, url?, description?, durationMinutes?, skillKeys?, level?, scenarioId? } -> 201
learningRouter.post('/resources', canManage, validate({ body: createResourceSchema }), async (req, res) => {
  res.status(201).json({ resource: await service.createResource(req.auth, req.body) });
});
// GET /learning/resources/:id -> { resource }
learningRouter.get('/resources/:id', validate({ params: idParams }), async (req, res) => {
  res.json({ resource: await service.getResource(req.auth, p(req).id) });
});
// PATCH /learning/resources/:id -> { resource }
learningRouter.patch(
  '/resources/:id',
  canManage,
  validate({ params: idParams, body: updateResourceSchema }),
  async (req, res) => {
    res.json({ resource: await service.updateResource(req.auth, p(req).id, req.body) });
  },
);

// /api/v1/training-plan
export const trainingRouter = base();
// GET /training-plan?employeeId=&status=&mine= -> { training, summary }
trainingRouter.get('/', validate({ query: listTrainingQuery }), async (req, res) => {
  res.json(await service.listTraining(req.auth, req.validated.query));
});
// POST /training-plan  { employeeId, resourceId?, title?, skillKey?, dueDate?, notes? } -> 201 { training }
trainingRouter.post('/', validate({ body: allocateSchema }), async (req, res) => {
  res.status(201).json({ training: await service.allocate(req.auth, req.body) });
});
// PATCH /training-plan/:id  { status?, dueDate?, notes? } -> { training }
trainingRouter.patch('/:id', validate({ params: idParams, body: updateTrainingSchema }), async (req, res) => {
  res.json({ training: await service.updateTraining(req.auth, p(req).id, req.body) });
});

// /api/v1/development-plans
export const developmentPlanRouter = base();
// GET /development-plans?search=&departmentId= -> { plans }
developmentPlanRouter.get('/', validate({ query: listPlansQuery }), async (req, res) => {
  res.json(await service.listPlans(req.auth, req.validated.query));
});
// GET /development-plans/:id  (id = employee id) -> { plan }
developmentPlanRouter.get('/:id', validate({ params: idParams }), async (req, res) => {
  res.json({ plan: await service.getPlan(req.auth, p(req).id) });
});
// BE-052  POST /development-plans  (an accepted AI plan; snake_case, as the AI service drafts it)
//   -> 201 { plan }  (learning.manage or the employee's line manager)
developmentPlanRouter.post('/', validate({ body: createPlanSchema }), async (req, res) => {
  res.status(201).json({ plan: await plans.createPlan(req.auth, req.body) });
});
// BE-053  PATCH /development-plans/:id  (id = the saved plan's id)  { changes, source } -> { plan }
developmentPlanRouter.patch(
  '/:id',
  validate({ params: idParams, body: adjustPlanSchema }),
  async (req, res) => {
    res.json({ plan: await plans.adjustPlan(req.auth, p(req).id, req.body) });
  },
);
