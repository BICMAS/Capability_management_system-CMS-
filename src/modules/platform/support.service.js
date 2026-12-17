import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../utils/AppError.js';
import { notify } from '../../lib/notify.js';
import { signSupportToken } from '../../lib/jwt.js';

const name = (u) => (u ? `${u.firstName} ${u.lastName}`.trim() : null);
const csvCell = (v) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s)
    ? `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`
    : s;
};

async function usersById(ids) {
  const list = await prisma.user.findMany({
    where: { id: { in: [...new Set(ids.filter(Boolean))] } },
    select: { id: true, email: true, firstName: true, lastName: true },
  });
  return new Map(list.map((u) => [u.id, u]));
}
async function orgsById(ids) {
  const list = await prisma.organisation.findMany({
    where: { id: { in: [...new Set(ids.filter(Boolean))] } },
    select: { id: true, name: true, reference: true, slug: true },
  });
  return new Map(list.map((o) => [o.id, o]));
}

// ---------------------------------------------------------------------------------------------
// Audit log: GET /platform/audit
// ---------------------------------------------------------------------------------------------

function auditWhere({ organisationId, userId, email, method, outcome, from, to, search, supportSessionId }) {
  return {
    ...(organisationId && { organisationId }),
    ...(userId && { actorUserId: userId }),
    ...(email && { actorEmail: email.toLowerCase() }),
    ...(method && { method }),
    ...(supportSessionId && { supportSessionId }),
    ...(outcome === 'success' && { status: { lt: 400 } }),
    ...(outcome === 'failure' && { status: { gte: 400 } }),
    ...((from || to) && {
      at: {
        ...(from && { gte: new Date(`${from}T00:00:00Z`) }),
        ...(to && { lte: new Date(`${to}T23:59:59.999Z`) }),
      },
    }),
    ...(search && { path: { contains: search, mode: 'insensitive' } }),
  };
}

async function presentAudit(rows) {
  const [users, orgs] = await Promise.all([
    usersById(rows.map((r) => r.actorUserId)),
    orgsById(rows.map((r) => r.organisationId)),
  ]);
  return rows.map((r) => {
    const u = users.get(r.actorUserId);
    const o = orgs.get(r.organisationId);
    return {
      id: r.id,
      at: r.at,
      actor: u
        ? { id: u.id, name: name(u), email: u.email }
        : r.actorEmail
          ? { id: null, name: null, email: r.actorEmail }
          : null,
      organisation: o ?? null,
      supportSessionId: r.supportSessionId,
      action: `${r.method} ${r.path}`,
      method: r.method,
      path: r.path,
      status: r.status,
      outcome: r.status < 400 ? 'success' : 'failure',
      ip: r.ip,
      userAgent: r.userAgent,
    };
  });
}

export async function listAudit(query) {
  const where = auditWhere(query);
  const [total, rows] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({
      where,
      orderBy: { at: 'desc' },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
  ]);
  return {
    entries: await presentAudit(rows),
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages: Math.ceil(total / query.pageSize),
    },
  };
}

const EXPORT_LIMIT = 10000;

export async function exportAuditCsv(query) {
  const rows = await prisma.auditLog.findMany({
    where: auditWhere(query),
    orderBy: { at: 'desc' },
    take: EXPORT_LIMIT,
  });
  const entries = await presentAudit(rows);
  const header = [
    'At',
    'Organisation',
    'Tenant ID',
    'User',
    'Email',
    'Support session',
    'Method',
    'Path',
    'Status',
    'Outcome',
    'IP',
  ];
  const lines = entries.map((e) =>
    [
      e.at.toISOString(),
      e.organisation?.name,
      e.organisation?.reference,
      e.actor?.name,
      e.actor?.email,
      e.supportSessionId,
      e.method,
      e.path,
      e.status,
      e.outcome,
      e.ip,
    ]
      .map(csvCell)
      .join(','),
  );
  return [header.join(','), ...lines].join('\r\n') + '\r\n';
}

// ---------------------------------------------------------------------------------------------
// Support tickets: /platform/support/tickets
// ---------------------------------------------------------------------------------------------

const ticketRef = (n) => `SUP-${10000 + n}`;

async function presentTickets(tickets) {
  const [orgs, users] = await Promise.all([
    orgsById(tickets.map((t) => t.organisationId)),
    usersById(tickets.map((t) => t.createdById)),
  ]);
  return tickets.map((t) => ({
    id: t.id,
    reference: ticketRef(t.number),
    organisation: orgs.get(t.organisationId) ?? null,
    subject: t.subject,
    description: t.description,
    priority: t.priority,
    status: t.status,
    contactEmail: t.contactEmail,
    createdBy: users.has(t.createdById) ? { id: t.createdById, name: name(users.get(t.createdById)) } : null,
    resolvedAt: t.resolvedAt,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    sessions: t.sessions?.length ?? undefined,
  }));
}

export async function listTickets({ status, priority, organisationId, search, page, pageSize }) {
  const where = {
    ...(status && { status }),
    ...(priority && { priority }),
    ...(organisationId && { organisationId }),
    ...(search && {
      OR: [
        { subject: { contains: search, mode: 'insensitive' } },
        ...(/^(sup-)?\d+$/i.test(search) ? [{ number: Number(search.replace(/\D/g, '')) - 10000 }] : []),
      ],
    }),
  };
  const [total, tickets, open] = await Promise.all([
    prisma.supportTicket.count({ where }),
    prisma.supportTicket.findMany({
      where,
      include: { sessions: { select: { id: true } } },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.supportTicket.groupBy({ by: ['status'], _count: true }),
  ]);
  return {
    tickets: await presentTickets(tickets),
    counts: Object.fromEntries(
      ['open', 'in_progress', 'resolved', 'closed'].map((s) => [
        s,
        open.find((o) => o.status === s)?._count ?? 0,
      ]),
    ),
    pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) },
  };
}

async function activeOrganisation(id) {
  const org = await prisma.organisation.findUnique({ where: { id }, select: { id: true, status: true } });
  if (!org || org.status !== 'ACTIVE')
    throw new AppError(422, 'UNKNOWN_ORGANISATION', 'Choose an active organisation');
  return org;
}

export async function createTicket(auth, data) {
  await activeOrganisation(data.organisationId);
  const t = await prisma.supportTicket.create({ data: { ...data, createdById: auth.userId } });
  return (await presentTickets([t]))[0];
}

export async function updateTicket(id, data) {
  const t = await prisma.supportTicket.findUnique({ where: { id } });
  if (!t) throw AppError.notFound('Ticket not found');
  const resolved = data.status === 'resolved' || data.status === 'closed';
  const updated = await prisma.supportTicket.update({
    where: { id },
    data: { ...data, ...(data.status && { resolvedAt: resolved ? (t.resolvedAt ?? new Date()) : null }) },
  });
  return (await presentTickets([updated]))[0];
}

// ---------------------------------------------------------------------------------------------
// Support sessions: /platform/support/sessions
// ---------------------------------------------------------------------------------------------

function sessionState(s) {
  if (s.endedAt) return 'ended';
  if (s.expiresAt <= new Date()) return 'expired';
  return 'active';
}

async function presentSessions(sessions) {
  const [orgs, users] = await Promise.all([
    orgsById(sessions.map((s) => s.organisationId)),
    usersById(sessions.flatMap((s) => [s.superAdminId, s.endedById])),
  ]);
  return sessions.map((s) => ({
    id: s.id,
    organisation: orgs.get(s.organisationId) ?? null,
    superAdmin: users.has(s.superAdminId)
      ? { id: s.superAdminId, name: name(users.get(s.superAdminId)) }
      : null,
    ticketId: s.ticketId,
    reason: s.reason,
    access: s.access,
    state: sessionState(s),
    startedAt: s.startedAt,
    expiresAt: s.expiresAt,
    endedAt: s.endedAt,
    endedBy:
      s.endedById && users.has(s.endedById) ? { id: s.endedById, name: name(users.get(s.endedById)) } : null,
  }));
}

export async function listSessions({ organisationId, state }) {
  const now = new Date();
  const sessions = await prisma.supportSession.findMany({
    where: {
      ...(organisationId && { organisationId }),
      ...(state === 'active' && { endedAt: null, expiresAt: { gt: now } }),
      ...(state === 'ended' && { OR: [{ endedAt: { not: null } }, { expiresAt: { lte: now } }] }),
    },
    orderBy: { startedAt: 'desc' },
    take: 200,
  });
  return { sessions: await presentSessions(sessions) };
}

/**
 * Starts access to a tenant and returns a token for it (shown once). The tenant's organisation
 * admins get a notification; everything done with the token is audited with the session id.
 */
export async function startSession(auth, { organisationId, reason, minutes, access, ticketId }) {
  await activeOrganisation(organisationId);
  if (ticketId) {
    const t = await prisma.supportTicket.findUnique({
      where: { id: ticketId },
      select: { organisationId: true },
    });
    if (!t || t.organisationId !== organisationId) {
      throw new AppError(422, 'TICKET_MISMATCH', 'That ticket belongs to another organisation');
    }
  }
  const session = await prisma.supportSession.create({
    data: {
      organisationId,
      superAdminId: auth.userId,
      ticketId: ticketId ?? null,
      reason,
      access,
      expiresAt: new Date(Date.now() + minutes * 60 * 1000),
    },
  });
  const admins = await prisma.user.findMany({
    where: { organisationId, isActive: true, role: { is: { isSystem: true } } },
    select: { id: true },
  });
  await notify(
    organisationId,
    admins.map((a) => a.id),
    {
      kind: 'support_access',
      title: `BICMAS support has ${access === 'full' ? 'full' : 'read-only'} access to your organisation`,
      body: `${reason} (until ${session.expiresAt.toISOString().slice(11, 16)} UTC)`,
    },
  );
  const user = { id: auth.userId };
  return {
    session: (await presentSessions([session]))[0],
    accessToken: signSupportToken(user, session),
    tokenType: 'Bearer',
  };
}

export async function endSession(auth, id) {
  const done = await prisma.supportSession.updateMany({
    where: { id, endedAt: null },
    data: { endedAt: new Date(), endedById: auth.userId },
  });
  const session = await prisma.supportSession.findUnique({ where: { id } });
  if (!session) throw AppError.notFound('Support session not found');
  if (done.count === 0) throw new AppError(409, 'SESSION_ENDED', 'This support session has already ended');
  return (await presentSessions([session]))[0];
}
