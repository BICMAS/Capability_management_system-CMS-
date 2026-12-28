import express, { Router } from 'express';
import jwt from 'jsonwebtoken';

import { validate } from '../../middleware/validate.js';
import { FEATURE as TALENT_ASSESSMENT } from '../recruitment/common.js';
import * as talent from '../talentAssessments/talentAssessments.service.js';
import { canView as canViewLibrary } from '../recruitment/orgAssessments.service.js';
import { authenticate, requireFeature, requirePermission } from '../../middleware/auth.js';
import { AppError } from '../../utils/AppError.js';
import {
  catalogueQuery,
  idParams,
  insightsQuery,
  inviteParams,
  libraryQuery,
  orgUnitsQuery,
  profileQuery,
  rolesQuery,
  skillParams,
  skillsQuery,
} from './ai.schemas.js';
import { plansQuery } from '../developmentPlans/developmentPlans.schemas.js';
import * as controller from './ai.controller.js';
import { aiOpenApi } from './ai.openapi.js';
import { aiJwks } from '../../lib/aiTokens.js';
import { aiTokenAuth, token as oauthToken } from './oauth.js';
import { candidateAssessmentForAi, candidateSession, submitRoleplay } from './roleplay.js';
import { getInsights } from './insights.js';
import { inboundEvent, receive as receiveEvent } from './inboundEvents.js';
import { roleplaySubmission } from '../../lib/roleplay.js';

/**
 * Read-only data for the AI service, mounted at /api/ai/v1 (not under /api/v1, where /roles already
 * means access roles). The BE-xxx numbers are the AI service's names for these endpoints.
 */
export const aiRouter = Router();

// BE-090  GET /api/ai/v1/openapi.json  (no sign-in: the description of these routes, for contract tests)
aiRouter.get('/openapi.json', (_req, res) => {
  res.set('Cache-Control', 'public, max-age=300');
  res.set('X-API-Version', '1');
  res.json(aiOpenApi());
});

// BE-001  GET /api/ai/v1/.well-known/jwks.json  (no sign-in: the public keys of tokens BCMS issues
// for the AI service; empty until AI_SIGNING_KEY is set)
aiRouter.get('/.well-known/jwks.json', (_req, res) => {
  res.set('Cache-Control', 'public, max-age=600');
  res.json(aiJwks());
});

// BE-002, BE-003  POST /api/ai/v1/oauth/token  (the AI service's client id and secret; see oauth.js)
aiRouter.post('/oauth/token', express.urlencoded({ extended: false, limit: '20kb' }), oauthToken);

// BE-006  POST /api/ai/v1/talent/invites/:invite_token/session  (no sign-in: the candidate's assessment
// link token, while the attempt is running -> a token for the AI service; see roleplay.js)
aiRouter.post(
  '/talent/invites/:invite_token/session',
  validate({ params: inviteParams }),
  async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(await candidateSession(req.validated.params.invite_token));
  },
);

/**
 * A person's BCMS token, as everywhere else, or a token BCMS issued for the AI service (ES256, see
 * oauth.js): exchanged for a user (BE-002), a service token for one organisation (BE-003), or a
 * candidate's token for one assessment attempt (BE-006).
 */
async function authenticateAi(req, res, next) {
  const [scheme, token] = (req.headers.authorization ?? '').split(' ');
  if (scheme === 'Bearer' && token && jwt.decode(token, { complete: true })?.header?.alg === 'ES256') {
    try {
      req.auth = await aiTokenAuth(token, req);
    } catch (err) {
      return next(err);
    }
    return next();
  }
  return authenticate(req, res, next);
}

/** The only routes a service token may call, and the scope each needs. Everything else is per user. */
export const SERVICE_ROUTES = [
  { method: 'GET', path: /^\/skills$/, scope: 'ai.reference.read' }, // BE-021
  { method: 'GET', path: /^\/roles$/, scope: 'ai.reference.read' }, // BE-025
  { method: 'GET', path: /^\/tenants\/[^/]+\/entitlements$/, scope: 'ai.reference.read' }, // BE-005
  { method: 'GET', path: /^\/talent\/library$/, scope: 'ai.reference.read' }, // BE-064
  { method: 'POST', path: /^\/integrations\/ai\/events$/, scope: 'ai.events.write' }, // BE-081
];

/** The only routes a candidate token may call: its own attempt (the id is checked in roleplay.js). */
export const CANDIDATE_ROUTES = [
  { method: 'GET', path: /^\/talent\/assessments\/[^/]+$/ }, // BE-060
  { method: 'POST', path: /^\/talent\/assessments\/[^/]+\/responses$/ }, // BE-062
];

aiRouter.use(authenticateAi);
aiRouter.use((req, res, next) => {
  // Answers depend on who is asking: the AI service must not cache them across a tenant.
  res.set('Cache-Control', 'private, no-store');
  res.set('X-API-Version', '1');
  // Super admins sit above all organisations, so there is no tenant to read.
  if (!req.auth.organisationId) return next(AppError.forbidden());
  if (req.auth.candidate) {
    return CANDIDATE_ROUTES.some((r) => r.method === req.method && r.path.test(req.path))
      ? next()
      : next(new AppError(403, 'CANDIDATE_TOKEN_NOT_ALLOWED', 'A candidate token cannot read this'));
  }
  const service = req.auth.service;
  if (!service) return next();
  const route = SERVICE_ROUTES.find((r) => r.method === req.method && r.path.test(req.path));
  if (!route) {
    return next(
      new AppError(403, 'SERVICE_TOKEN_NOT_ALLOWED', 'A service token cannot read this; use a user token'),
    );
  }
  if (!service.scopes.includes(route.scope)) {
    return next(new AppError(403, 'INSUFFICIENT_SCOPE', `This needs the ${route.scope} scope`));
  }
  return next();
});

// BE-081  POST /api/ai/v1/integrations/ai/events  (a service token with ai.events.write)
//   { event_id, type, tenant_id, occurred_at, subject, data } -> 202 { accepted, duplicate }
aiRouter.post(
  '/integrations/ai/events',
  (req, _res, next) =>
    next(
      req.auth.service
        ? undefined
        : new AppError(403, 'SERVICE_TOKEN_REQUIRED', "Only the AI service's service token can send events"),
    ),
  validate({ body: inboundEvent }),
  async (req, res) =>
    res.status(202).json(await receiveEvent(req.auth, req.validated.body, req.get('Idempotency-Key'))),
);

// BE-004  GET /api/ai/v1/me
aiRouter.get('/me', controller.me);

// BE-005  GET /api/ai/v1/tenants/:id/entitlements  (the caller's own organisation; a service token or a user)
aiRouter.get('/tenants/:id/entitlements', validate({ params: idParams }), controller.entitlements);

// BE-010  GET /api/ai/v1/employees/:id
aiRouter.get('/employees/:id', validate({ params: idParams }), controller.employee);

// BE-030  GET /api/ai/v1/employees/:id/capabilities  (capability levels are part of the assessments feature)
aiRouter.get(
  '/employees/:id/capabilities',
  requireFeature('assessments'),
  validate({ params: idParams }),
  controller.employeeCapabilities,
);

// BE-031  GET /api/ai/v1/employees/:id/assessment-history  -> { items, next_cursor }, one row per skill
aiRouter.get(
  '/employees/:id/assessment-history',
  requireFeature('assessments'),
  validate({ params: idParams }),
  controller.assessmentHistory,
);

// BE-032  GET /api/ai/v1/employees/:id/performance-summary  (from the employee's goals)
aiRouter.get(
  '/employees/:id/performance-summary',
  validate({ params: idParams }),
  controller.performanceSummary,
);

// BE-070  GET /api/ai/v1/evidence/:id  (capability assessment evidence)
aiRouter.get(
  '/evidence/:id',
  requireFeature('assessments'),
  validate({ params: idParams }),
  controller.evidence,
);

// BE-071  GET /api/ai/v1/files/:id/content  (an evidence file, streamed)
aiRouter.get(
  '/files/:id/content',
  requireFeature('assessments'),
  validate({ params: idParams }),
  controller.fileContent,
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

// BE-020  GET /api/ai/v1/framework/levels  -> { items, next_cursor }  (the organisation's level framework)
aiRouter.get('/framework/levels', controller.frameworkLevels);

// BE-021, BE-026  GET /api/ai/v1/skills?status=&q=&category=&updated_since=&limit=&cursor=  (the skills library)
aiRouter.get('/skills', validate({ query: skillsQuery }), controller.skills);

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

// BE-025  GET /api/ai/v1/roles?status=&updated_since=&limit=&cursor=  (job roles the caller may see)
aiRouter.get('/roles', validate({ query: rolesQuery }), controller.roles);

// BE-024  GET /api/ai/v1/roles/:id  (a job role)
aiRouter.get('/roles/:id', validate({ params: idParams }), controller.role);

// BE-023  GET /api/ai/v1/roles/:id/profile?version=
aiRouter.get(
  '/roles/:id/profile',
  validate({ params: idParams, query: profileQuery }),
  controller.roleProfile,
);

// BE-064  GET /api/ai/v1/talent/library?updated_since=&limit=&cursor=  -> { items, next_cursor }
// (the recruitment assessment library: a service token, or someone who may see the library)
aiRouter.get(
  '/talent/library',
  requireFeature(TALENT_ASSESSMENT),
  (req, _res, next) => next(req.auth.service || canViewLibrary(req.auth) ? undefined : AppError.forbidden()),
  validate({ query: libraryQuery }),
  controller.library,
);

// BE-066  GET /api/ai/v1/talent/insights?from=&to=&vacancy_id=&role_id=  -> summary figures (see insights.js)
aiRouter.get(
  '/talent/insights',
  requireFeature(TALENT_ASSESSMENT),
  validate({ query: insightsQuery }),
  async (req, res) => res.json(await getInsights(req.auth, req.validated.query)),
);

// Talent assessments, read with an assessor's token (assessments.view or .manage), or a candidate's
// token for their own attempt (BE-060 only). Others get 404.
// BE-060  GET /api/ai/v1/talent/assessments/:id  -> the record and its rubric
aiRouter.get(
  '/talent/assessments/:id',
  requireFeature(TALENT_ASSESSMENT),
  validate({ params: idParams }),
  async (req, res) =>
    res.json(
      req.auth.candidate
        ? await candidateAssessmentForAi(req.auth, req.validated.params.id)
        : await talent.forAi(req.auth, req.validated.params.id),
    ),
);
// BE-062  POST /api/ai/v1/talent/assessments/:id/responses  -> 201 { library_item_id, roleplay_id, received_at }
// An AI role-play's transcript, with the candidate's token (BE-006) or the employee's own token.
aiRouter.post(
  '/talent/assessments/:id/responses',
  requireFeature(TALENT_ASSESSMENT),
  validate({ params: idParams, body: roleplaySubmission }),
  async (req, res) =>
    res.status(201).json(await submitRoleplay(req.auth, req.validated.params.id, req.validated.body)),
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
