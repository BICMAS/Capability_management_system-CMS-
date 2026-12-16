import { Router } from 'express';

import { validate } from '../../middleware/validate.js';
import { authenticate, requireFeature } from '../../middleware/auth.js';
import { AppError } from '../../utils/AppError.js';
import { memberParams, overviewQuery, selfAssessmentSchema, verifySchema } from './capabilities.schemas.js';
import * as controller from './capabilities.controller.js';

/**
 * These routes need no access-role permission: a manager only ever sees their own direct
 * reports, and an employee only their own record. Super admins have no employee record.
 *
 * Both need the organisation's "assessments" feature (capability assessment and verification):
 * without it every route here returns 403 FEATURE_NOT_ENABLED, whatever the app shows.
 */
function organisationUser(req, _res, next) {
  return req.auth.organisationId ? next() : next(AppError.forbidden());
}

// Manager Hub: /api/v1/manager
export const managerRouter = Router();
managerRouter.use(authenticate, organisationUser, requireFeature('assessments'));

// GET /manager/team/overview?gapLimit=5|all -> { team, cards, actions, skillGaps, pendingVerification }
managerRouter.get('/team/overview', validate({ query: overviewQuery }), controller.teamOverview);

// GET /manager/team -> { team, members }
managerRouter.get('/team', controller.listTeam);

// GET /manager/team/skill-gaps -> { skillGaps }  ("Full gap analysis")
managerRouter.get('/team/skill-gaps', controller.skillGaps);

// GET /manager/team/export -> CSV ("Export Team Report")
managerRouter.get('/team/export', controller.exportTeam);

// GET /manager/team/members/:employeeId/capabilities -> { member }  (skills to verify or assess)
managerRouter.get(
  '/team/members/:employeeId/capabilities',
  validate({ params: memberParams }),
  controller.memberCapabilities,
);

// POST /manager/team/members/:employeeId/capabilities/verify  { decisions: [{ skillKey, verifiedLevel }] }
managerRouter.post(
  '/team/members/:employeeId/capabilities/verify',
  validate({ params: memberParams, body: verifySchema }),
  controller.verifyMember,
);

// An employee's own capabilities: /api/v1/me
export const meRouter = Router();
meRouter.use(authenticate, organisationUser);
// Only the capability routes need the feature; other /me routes may be added later.
meRouter.use('/capabilities', requireFeature('assessments'));

// GET /me/capabilities -> { employee }  (role skills with required, self-assessed and verified levels)
meRouter.get('/capabilities', controller.myCapabilities);

// PUT /me/capabilities  { skills: [{ skillKey, level }] } -> { employee }  (self-assessment)
meRouter.put('/capabilities', validate({ body: selfAssessmentSchema }), controller.selfAssess);
