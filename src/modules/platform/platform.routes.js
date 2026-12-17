import { Router } from 'express';
import { z } from 'zod';

import { validate } from '../../middleware/validate.js';
import { authenticate, requireSuperAdmin } from '../../middleware/auth.js';
import { getOverview } from './platform.service.js';
import * as support from './support.service.js';

// Platform-wide views for super admins (the super admin dashboard).
export const platformRouter = Router();
platformRouter.use(authenticate, requireSuperAdmin);

const overviewQuery = z.object({
  // Months of activity trend to return, ending with the current month.
  months: z.coerce.number().int().min(1).max(24).default(5),
  // Rows in "Top tenants by platform usage".
  limit: z.coerce.number().int().min(1).max(50).default(5),
});

// GET /api/v1/platform/overview?months=5&limit=5
//   -> 200 {
//        generatedAt,
//        activeTenants:  { total, addedThisWeek },
//        globalUserBase: { total },
//        activityTrend:  [{ month: "2026-07", label: "Jul", requests }],
//        topTenants:     [{ id, reference, name, slug, initials, userCount, apiRequests24h,
//                           subscriptionTier, subscriptionTierLabel, status, statusLabel }]
//      }
platformRouter.get('/overview', validate({ query: overviewQuery }), async (req, res) => {
  res.json(await getOverview(req.validated.query));
});

// ---------------------------------------------------------------------------------------------
// Audit log and support (super admins)
// ---------------------------------------------------------------------------------------------

const page = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
};
const date = z.iso.date({ error: 'Use a date like 2026-12-01' });

const auditQuery = z.object({
  organisationId: z.uuid().optional(),
  userId: z.uuid().optional(),
  email: z.string().trim().max(254).optional(),
  method: z.enum(['POST', 'PUT', 'PATCH', 'DELETE']).optional(),
  outcome: z.enum(['success', 'failure']).optional(),
  supportSessionId: z.uuid().optional(),
  from: date.optional(),
  to: date.optional(),
  search: z.string().trim().max(200).optional(),
  format: z.enum(['json', 'csv']).default('json'),
  ...page,
});

// GET /platform/audit?organisationId=&userId=&email=&method=&outcome=&supportSessionId=&from=&to=&search=&page=&pageSize=
//   -> { entries, pagination }   (&format=csv: a CSV download of up to 10,000 entries)
platformRouter.get('/audit', validate({ query: auditQuery }), async (req, res) => {
  const query = req.validated.query;
  if (query.format === 'csv') {
    res.type('text/csv').attachment(`bicmas-audit-${new Date().toISOString().slice(0, 10)}.csv`);
    return res.send(await support.exportAuditCsv(query));
  }
  return res.json(await support.listAudit(query));
});

const PRIORITIES = ['low', 'normal', 'high', 'urgent'];
const TICKET_STATUSES = ['open', 'in_progress', 'resolved', 'closed'];
const ticketQuery = z.object({
  status: z.enum(TICKET_STATUSES).optional(),
  priority: z.enum(PRIORITIES).optional(),
  organisationId: z.uuid().optional(),
  search: z.string().trim().max(200).optional(),
  ...page,
});
const ticketSchema = z.object({
  organisationId: z.uuid({ error: 'Choose the organisation' }),
  subject: z.string().trim().min(3, 'Give a subject').max(200),
  description: z.string().trim().min(10, 'Describe the problem (at least 10 characters)').max(10000),
  priority: z.enum(PRIORITIES).default('normal'),
  contactEmail: z.email({ error: 'Enter a valid email address' }).optional(),
});
const ticketUpdate = z
  .object({ status: z.enum(TICKET_STATUSES).optional(), priority: z.enum(PRIORITIES).optional() })
  .refine((v) => v.status || v.priority, 'Provide status or priority');
const idParams = z.object({ id: z.uuid({ error: 'Invalid id' }) });

// GET /platform/support/tickets?status=&priority=&organisationId=&search= -> { tickets, counts, pagination }
platformRouter.get('/support/tickets', validate({ query: ticketQuery }), async (req, res) => {
  res.json(await support.listTickets(req.validated.query));
});
// POST /platform/support/tickets  { organisationId, subject, description, priority?, contactEmail? } -> 201 { ticket }
platformRouter.post('/support/tickets', validate({ body: ticketSchema }), async (req, res) => {
  res.status(201).json({ ticket: await support.createTicket(req.auth, req.body) });
});
// PATCH /platform/support/tickets/:id  { status?, priority? } -> { ticket }
platformRouter.patch(
  '/support/tickets/:id',
  validate({ params: idParams, body: ticketUpdate }),
  async (req, res) => {
    res.json({ ticket: await support.updateTicket(req.validated.params.id, req.body) });
  },
);

const sessionQuery = z.object({
  organisationId: z.uuid().optional(),
  state: z.enum(['active', 'ended']).optional(),
});
const sessionSchema = z.object({
  organisationId: z.uuid({ error: 'Choose the organisation' }),
  reason: z.string().trim().min(10, 'Give the reason (at least 10 characters)').max(1000),
  minutes: z.number().int().min(15).max(240).default(60),
  access: z.enum(['read_only', 'full']).default('read_only'),
  ticketId: z.uuid().optional(),
});

// GET /platform/support/sessions?organisationId=&state=active|ended -> { sessions }
platformRouter.get('/support/sessions', validate({ query: sessionQuery }), async (req, res) => {
  res.json(await support.listSessions(req.validated.query));
});
// POST /platform/support/sessions  { organisationId, reason, minutes?, access?, ticketId? }
//   -> 201 { session, accessToken, tokenType }  (use accessToken as the Bearer token for that tenant)
platformRouter.post('/support/sessions', validate({ body: sessionSchema }), async (req, res) => {
  const result = await support.startSession(req.auth, req.body);
  req.log.warn(
    { sessionId: result.session.id, organisationId: req.body.organisationId },
    'Support session started',
  );
  res.status(201).json(result);
});
// POST /platform/support/sessions/:id/end -> { session }
platformRouter.post('/support/sessions/:id/end', validate({ params: idParams }), async (req, res) => {
  res.json({ session: await support.endSession(req.auth, req.validated.params.id) });
});
