import { Router } from 'express';

import { validate } from '../../middleware/validate.js';
import { FEATURE as TALENT_ASSESSMENT } from '../recruitment/common.js';
import * as talent from '../talentAssessments/talentAssessments.service.js';
import { authenticate, requireFeature, requirePermission } from '../../middleware/auth.js';
import { AppError } from '../../utils/AppError.js';
import { catalogueQuery, idParams, orgUnitsQuery, profileQuery, skillParams } from './ai.schemas.js';
import { plansQuery } from '../developmentPlans/developmentPlans.schemas.js';
import * as controller from './ai.controller.js';

/**
 * Read-only data for the AI service, mounted at /api/ai/v1 (not under /api/v1, where /roles already
 * means access roles). The BE-xxx numbers are the AI service's names for these endpoints.
 */
export const aiRouter = Router();

aiRouter.use(authenticate);
aiRouter.use((req, res, next) => {
  // Answers depend on who is asking: the AI service must not cache them across a tenant.
  res.set('Cache-Control', 'private, no-store');
  res.set('X-API-Version', '1');
  // Super admins sit above all organisations, so there is no tenant to read.
  return next(req.auth.organisationId ? undefined : AppError.forbidden());
});

// BE-004  GET /api/ai/v1/me
aiRouter.get('/me', controller.me);

// BE-010  GET /api/ai/v1/employees/:id
aiRouter.get('/employees/:id', validate({ params: idParams }), controller.employee);

// BE-030  GET /api/ai/v1/employees/:id/capabilities  (capability levels are part of the assessments feature)
aiRouter.get(
  '/employees/:id/capabilities',
  requireFeature('assessments'),
  validate({ params: idParams }),
  controller.employeeCapabilities,
);

// BE-011  GET /api/ai/v1/managers/:id/direct-reports  (:id is the manager's employee id)
aiRouter.get('/managers/:id/direct-reports', validate({ params: idParams }), controller.directReports);

// BE-012  GET /api/ai/v1/org/units?parent_id=&updated_since=
aiRouter.get(
  '/org/units',
  requirePermission('structure.view'),
  validate({ query: orgUnitsQuery }),
  controller.orgUnits,
);

// BE-022  GET /api/ai/v1/skills/:skillId  (a skillKey, URL-encoded: ref%3Ascty, name%3Acustomer%20focus)
aiRouter.get('/skills/:skillId', validate({ params: skillParams }), controller.skill);

// BE-050  GET /api/ai/v1/development-plans?employee_id=&status=  -> { items, next_cursor }
// BE-051  GET /api/ai/v1/development-plans/:id  (development plans are part of the L&D Library feature)
aiRouter.get(
  '/development-plans',
  requireFeature('ld_library'),
  validate({ query: plansQuery }),
  controller.developmentPlans,
);
aiRouter.get(
  '/development-plans/:id',
  requireFeature('ld_library'),
  validate({ params: idParams }),
  controller.developmentPlan,
);

// The learning library and employees' training (the L&D Library feature).
// BE-040  GET /api/ai/v1/learning/catalogue?skill_id=&status=&updated_since=&limit=&cursor=
aiRouter.get(
  '/learning/catalogue',
  requireFeature('ld_library'),
  validate({ query: catalogueQuery }),
  controller.catalogue,
);
// BE-041  GET /api/ai/v1/learning/catalogue/:id
aiRouter.get(
  '/learning/catalogue/:id',
  requireFeature('ld_library'),
  validate({ params: idParams }),
  controller.catalogueItem,
);
// BE-042  GET /api/ai/v1/employees/:id/learning-records  -> { items, next_cursor }
aiRouter.get(
  '/employees/:id/learning-records',
  requireFeature('ld_library'),
  validate({ params: idParams }),
  controller.learningRecords,
);

// BE-024  GET /api/ai/v1/roles/:id  (a job role)
aiRouter.get('/roles/:id', validate({ params: idParams }), controller.role);

// BE-023  GET /api/ai/v1/roles/:id/profile?version=
aiRouter.get(
  '/roles/:id/profile',
  validate({ params: idParams, query: profileQuery }),
  controller.roleProfile,
);

// Talent assessments, read with an assessor's token (assessments.view or .manage). Others get 404.
// BE-060  GET /api/ai/v1/talent/assessments/:id  -> the record and its rubric
aiRouter.get(
  '/talent/assessments/:id',
  requireFeature(TALENT_ASSESSMENT),
  validate({ params: idParams }),
  async (req, res) => res.json(await talent.forAi(req.auth, req.validated.params.id)),
);
// BE-061  GET /api/ai/v1/talent/assessments/:id/responses  -> { items, next_cursor }
aiRouter.get(
  '/talent/assessments/:id/responses',
  requireFeature(TALENT_ASSESSMENT),
  validate({ params: idParams }),
  async (req, res) => res.json(await talent.responsesForAi(req.auth, req.validated.params.id)),
);
// BE-068  GET /api/ai/v1/talent/assessments/:id/items  -> { items, next_cursor }  (with the answer key)
aiRouter.get(
  '/talent/assessments/:id/items',
  requireFeature(TALENT_ASSESSMENT),
  validate({ params: idParams }),
  async (req, res) => res.json(await talent.itemsForAi(req.auth, req.validated.params.id)),
);
