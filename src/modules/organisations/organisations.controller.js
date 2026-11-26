import * as organisationsService from './organisations.service.js';
import { listSubscriptionTiers, listFeatures } from '../../lib/subscriptionTiers.js';

function logProvisioned(req, result, message) {
  req.log.info(
    { organisationId: result.organisation.id, adminId: result.admin.id, inviteSent: result.inviteSent },
    message,
  );
}

export async function create(req, res) {
  const result = await organisationsService.createOrganisation(req.body);
  logProvisioned(req, result, 'Organisation provisioned');
  res.status(201).json(result);
}

export async function createDraft(req, res) {
  const organisation = await organisationsService.createDraft(req.body);
  req.log.info({ organisationId: organisation.id }, 'Organisation draft saved');
  res.status(201).json({ organisation });
}

export async function provision(req, res) {
  const result = await organisationsService.provisionDraft(req.validated.params.id);
  logProvisioned(req, result, 'Organisation draft provisioned');
  res.json(result);
}

export async function list(req, res) {
  const organisations = await organisationsService.listOrganisations(req.validated.query);
  res.json({ organisations });
}

export async function get(req, res) {
  const organisation = await organisationsService.getOrganisation(req.validated.params.id);
  res.json({ organisation });
}

export async function update(req, res) {
  const organisation = await organisationsService.updateOrganisation(req.validated.params.id, req.body);
  res.json({ organisation });
}

export async function removeDraft(req, res) {
  await organisationsService.deleteDraft(req.validated.params.id);
  res.status(204).end();
}

export function subscriptionTiers(_req, res) {
  res.json({ tiers: listSubscriptionTiers() });
}

export function features(_req, res) {
  res.json({ features: listFeatures() });
}

export async function slugAvailability(req, res) {
  res.json(await organisationsService.checkSlugAvailability(req.validated.query.slug));
}

export async function resendAdminInvite(req, res) {
  const { id, userId } = req.validated.params;
  const result = await organisationsService.resendAdminInvite(id, userId);
  res.json(result);
}
