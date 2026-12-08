import { Router } from 'express';

import { validate } from '../../middleware/validate.js';
import { authenticate, requireSuperAdmin } from '../../middleware/auth.js';
import {
  idParams,
  adminParams,
  listQuery,
  slugAvailabilityQuery,
  createOrganisationSchema,
  createDraftSchema,
  updateOrganisationSchema,
} from './organisations.schemas.js';
import * as controller from './organisations.controller.js';

// Every route here is for platform super admins only.
export const organisationRouter = Router();
organisationRouter.use(authenticate, requireSuperAdmin);

// --- Setup form helpers (declared before "/:id" so they are not read as ids) ---

// GET /api/v1/organisations/subscription-tiers -> { tiers: [{ value, label, defaultFeatures }] }
organisationRouter.get('/subscription-tiers', controller.subscriptionTiers);

// GET /api/v1/organisations/features -> { features: [{ key, label, description }] }  (the checklist)
organisationRouter.get('/features', controller.features);

// GET /api/v1/organisations/slug-availability?slug=acme -> { slug, available, reason?, message? }
organisationRouter.get(
  '/slug-availability',
  validate({ query: slugAvailabilityQuery }),
  controller.slugAvailability,
);

// --- Create ---

// "Provision Resources" on a new form.
// POST /api/v1/organisations  { name, slug?, subscriptionTier, features?, billingCycle?, renewalDate?, shardCount?,
//                               admin: { name, email } }
//   -> 201 { organisation, admin, inviteSent }  (the admin is emailed a set-password link)
organisationRouter.post('/', validate({ body: createOrganisationSchema }), controller.create);

// "Save Draft" on a new form. Only name is required.
// POST /api/v1/organisations/drafts  { name, slug?, subscriptionTier?, features?, billingCycle?, renewalDate?,
//                                      shardCount?, admin?: { name?, email? } }
//   -> 201 { organisation }  (status "draft", no users created)
organisationRouter.post('/drafts', validate({ body: createDraftSchema }), controller.createDraft);

// "Provision Resources" on a saved draft.
// POST /api/v1/organisations/:id/provision -> { organisation, admin, inviteSent }
organisationRouter.post('/:id/provision', validate({ params: idParams }), controller.provision);

// --- Read / update ---

// GET /api/v1/organisations?search=&status=&sort=&order=&page=&pageSize=  (the tenant directory)
//   search: name, tenant ID ("FEE-8831-N31"), slug or UUID
//   status: draft | mfa_pending | active | suspended
//   sort:   createdAt (default, newest first) | name | subscription | status;  order: asc | desc
//   -> { organisations, pagination: { page, pageSize, total, totalPages } }
organisationRouter.get('/', validate({ query: listQuery }), controller.list);

// GET /api/v1/organisations/:id -> { organisation }  (same fields as the directory, plus its admins)
organisationRouter.get('/:id', validate({ params: idParams }), controller.get);

// PATCH /api/v1/organisations/:id
//   draft:  { name?, slug?, subscriptionTier?, features?, billingCycle?, renewalDate?, shardCount?,
//             admin?: { name?, email? } }  ("Save Draft" again)
//   active: { name?, subscriptionTier?, features?, billingCycle?, renewalDate?, shardCount?, isActive? }
//   features omitted + tier changed -> features reset to the new tier's defaults
organisationRouter.patch(
  '/:id',
  validate({ params: idParams, body: updateOrganisationSchema }),
  controller.update,
);

// DELETE /api/v1/organisations/:id -> 204  (drafts only)
organisationRouter.delete('/:id', validate({ params: idParams }), controller.removeDraft);

// POST /api/v1/organisations/:id/admins/:userId/resend-invite -> { inviteSent, inviteUrl }
//   A fresh set-password link (earlier ones stop working), emailed and also returned, so it can be
//   copied and passed on when email is not arriving.
organisationRouter.post(
  '/:id/admins/:userId/resend-invite',
  validate({ params: adminParams }),
  controller.resendAdminInvite,
);
