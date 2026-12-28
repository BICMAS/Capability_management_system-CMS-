import { z } from 'zod';

import { prisma } from '../../lib/prisma.js';
import { logger } from '../../lib/logger.js';
import { AppError } from '../../utils/AppError.js';
import { isUniqueViolation } from '../../utils/prismaErrors.js';

/**
 * BE-081: events the AI service sends BCMS, with a service token (scope ai.events.write):
 *   { event_id, type, tenant_id, occurred_at, subject, data }
 * Each is kept once per event_id (the AI service retries with the same id and Idempotency-Key), and
 * answered 202. BCMS keeps them; nothing is shown to people yet.
 *
 * - coaching.session.completed: a finished practice session (data checked as below). A practice
 *   signal only: it never changes a verified level.
 * - ai.recommendation.available: a recommendation is ready for someone.
 * - ai.job.failed: an AI job failed (also logged).
 */

const time = z.iso.datetime({ offset: true, error: 'Must be an ISO date and time' });

export const inboundEvent = z.strictObject({
  event_id: z.string().trim().min(1).max(200),
  type: z.enum(['coaching.session.completed', 'ai.recommendation.available', 'ai.job.failed']),
  tenant_id: z.uuid({ error: 'tenant_id must be the organisation id' }),
  occurred_at: time,
  subject: z.record(z.string(), z.string().max(500)),
  data: z.record(z.string(), z.unknown()),
});

// The AI service's CoachingSessionCompletedData.
const coachingSession = z.strictObject({
  employee_id: z.uuid(),
  session_id: z.string().min(1).max(200),
  scenario_id: z.string().min(1).max(200),
  skill_ids: z.array(z.string().max(200)).max(100),
  practice_score: z.number().int().min(0).max(100),
  duration_s: z.number().int().min(0),
  completed_at: time,
});

const MAX_DATA_BYTES = 64 * 1024;

/** The employee an event names (data.employee_id, or an employee subject), if it is one of the organisation's. */
async function employeeOf(organisationId, event) {
  const id =
    typeof event.data.employee_id === 'string'
      ? event.data.employee_id
      : event.subject.type === 'employee'
        ? event.subject.id
        : null;
  if (!id || !z.uuid().safeParse(id).success) return null;
  const employee = await prisma.employee.findFirst({ where: { id, organisationId }, select: { id: true } });
  return employee?.id ?? null;
}

export async function receive(auth, event, idempotencyKey) {
  if (event.tenant_id !== auth.organisationId) {
    throw new AppError(403, 'TENANT_MISMATCH', 'tenant_id must be the organisation of the service token');
  }
  if (idempotencyKey !== undefined && idempotencyKey !== event.event_id) {
    throw AppError.badRequest('Idempotency-Key must be the event_id');
  }
  if (Buffer.byteLength(JSON.stringify(event.data)) > MAX_DATA_BYTES) {
    throw AppError.badRequest('data is too large');
  }
  const employeeId = await employeeOf(auth.organisationId, event);
  if (event.type === 'coaching.session.completed') {
    const checked = coachingSession.safeParse(event.data);
    if (!checked.success) {
      throw AppError.badRequest(
        'data is not a coaching session',
        checked.error.issues.map((i) => ({
          location: 'body',
          path: `data.${i.path.join('.')}`,
          message: i.message,
        })),
      );
    }
    if (!employeeId) throw new AppError(422, 'UNKNOWN_EMPLOYEE', 'data.employee_id is not an employee here');
  }
  try {
    await prisma.aiInboundEvent.create({
      data: {
        organisationId: auth.organisationId,
        eventId: event.event_id,
        type: event.type,
        subject: event.subject,
        data: event.data,
        employeeId,
        occurredAt: new Date(event.occurred_at),
      },
      select: { id: true },
    });
  } catch (err) {
    // Sent again (a retry): already kept.
    if (isUniqueViolation(err)) return { accepted: true, duplicate: true };
    throw err;
  }
  if (event.type === 'ai.job.failed') {
    logger.warn(
      { organisationId: auth.organisationId, eventId: event.event_id, data: event.data },
      'AI job failed',
    );
  }
  return { accepted: true, duplicate: false };
}
