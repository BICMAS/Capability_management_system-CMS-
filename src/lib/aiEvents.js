import { createHmac } from 'node:crypto';

import { env } from '../config/env.js';
import { logger } from './logger.js';
import { prisma } from './prisma.js';

/**
 * Events BCMS sends the AI service (BE-080): POST AI_EVENTS_URL with
 *   { event_id, type, tenant_id, occurred_at, subject: { type, id }, data }
 * signed as X-CFP-Signature: sha256=HMAC(AI_WEBHOOK_SECRET, X-CFP-Timestamp + "." + body).
 *
 * They tell the AI service that something changed (so it drops cached data, confirms a plan it
 * drafted, suggests a plan review, or erases a person); it re-reads BCMS for the facts, so events
 * carry ids and states only.
 *
 * aiEvent() records the event in ai_events (an outbox), so it survives restarts and the AI service
 * being down; the sender delivers due events every few seconds, at least once, retrying with
 * back-off. Recording never fails the change that caused it. With AI_EVENTS_URL unset, nothing is
 * recorded.
 */

export const EVENT_TYPES = [
  'framework.skill.updated',
  'framework.skill.published',
  'role.profile.published',
  'learning.catalogue.updated',
  'talent.library.updated',
  'employee.role.changed',
  'capability.verified',
  'evidence.submitted',
  'learning.record.completed',
  'assessment.cycle.completed',
  'talent.assessment.submitted',
  'development_plan.created',
  'development_plan.updated',
  'tenant.entitlements.changed',
  'employee.deleted',
  'user.erasure_requested',
];

export const MAX_ATTEMPTS = 20;
const BATCH = 50;
const INTERVAL_MS = 5_000;
const TIMEOUT_MS = 10_000;
const KEEP_DELIVERED_MS = 7 * 86_400_000;

export const aiEventsEnabled = () => Boolean(env.AI_EVENTS_URL && env.AI_WEBHOOK_SECRET);

/** Seconds to wait before attempt n+1: 30s, 1m, 2m … up to 6 hours. */
export const backoffMs = (attempts) => Math.min(30_000 * 2 ** (attempts - 1), 6 * 3_600_000);

/**
 * Records an event for the AI service. Never throws: a failure is logged and the change goes on.
 * `subject` is { type, id } (an employee, a job role, a plan…); `data` holds ids and states only.
 */
export async function aiEvent(organisationId, type, subject, data = {}) {
  if (!aiEventsEnabled() || !organisationId) return;
  if (!EVENT_TYPES.includes(type)) {
    logger.error({ type }, 'Unknown AI event type');
    return;
  }
  try {
    await prisma.aiEvent.create({
      data: { organisationId, type, subjectType: subject.type, subjectId: String(subject.id), data },
    });
  } catch (err) {
    logger.error({ err, type }, 'Could not record an AI event');
  }
}

/** Records several events of one type (one per subject); never throws. */
export async function aiEvents(organisationId, type, subjects, data = () => ({})) {
  for (const subject of subjects) await aiEvent(organisationId, type, subject, data(subject));
}

export function signedDelivery(event, now = Date.now()) {
  const body = JSON.stringify({
    event_id: event.id,
    type: event.type,
    tenant_id: event.organisationId,
    occurred_at: event.occurredAt.toISOString(),
    subject: { type: event.subjectType, id: event.subjectId },
    data: event.data ?? {},
  });
  const timestamp = String(Math.floor(now / 1000));
  const signature = createHmac('sha256', env.AI_WEBHOOK_SECRET).update(`${timestamp}.${body}`).digest('hex');
  return {
    body,
    headers: {
      'Content-Type': 'application/json',
      'X-CFP-Timestamp': timestamp,
      'X-CFP-Signature': `sha256=${signature}`,
    },
  };
}

// 4xx answers will not change by retrying, except a timeout or rate limit.
const retryable = (status) => status >= 500 || status === 408 || status === 429;

async function deliver(event) {
  const now = new Date();
  // Claim it (another BCMS replica may be sending too): the next try is pushed back first.
  const { count } = await prisma.aiEvent.updateMany({
    where: { id: event.id, attempts: event.attempts, deliveredAt: null },
    data: {
      attempts: event.attempts + 1,
      nextAttemptAt: new Date(now.getTime() + backoffMs(event.attempts + 1)),
    },
  });
  if (!count) return 'skipped';
  let error;
  let giveUp = event.attempts + 1 >= MAX_ATTEMPTS;
  try {
    const { body, headers } = signedDelivery(event);
    const res = await fetch(env.AI_EVENTS_URL, {
      method: 'POST',
      headers,
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) {
      await prisma.aiEvent.update({
        where: { id: event.id },
        data: { deliveredAt: new Date(), lastError: null },
      });
      return 'delivered';
    }
    error = `HTTP ${res.status}`;
    if (!retryable(res.status)) giveUp = true;
  } catch (err) {
    error = err.name === 'TimeoutError' ? 'Timed out' : err.message;
  }
  await prisma.aiEvent.update({
    where: { id: event.id },
    data: { lastError: String(error).slice(0, 500), ...(giveUp && { failedAt: new Date() }) },
  });
  if (giveUp) logger.error({ eventId: event.id, type: event.type, error }, 'Gave up sending an AI event');
  return giveUp ? 'failed' : 'retry';
}

/** Sends the events that are due, oldest first. Returns how each went (for tests and logs). */
export async function sendDueAiEvents() {
  if (!aiEventsEnabled()) return [];
  const due = await prisma.aiEvent.findMany({
    where: { deliveredAt: null, failedAt: null, nextAttemptAt: { lte: new Date() } },
    orderBy: { occurredAt: 'asc' },
    take: BATCH,
  });
  const outcomes = [];
  for (const event of due) outcomes.push(await deliver(event));
  return outcomes;
}

export async function purgeDeliveredAiEvents() {
  const { count } = await prisma.aiEvent.deleteMany({
    where: { deliveredAt: { lt: new Date(Date.now() - KEEP_DELIVERED_MS) } },
  });
  return count;
}

let timer;
let running = false;
let lastPurge = 0;
export function startAiEventSender() {
  if (!aiEventsEnabled()) return;
  timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await sendDueAiEvents();
      if (Date.now() - lastPurge > 3_600_000) {
        lastPurge = Date.now();
        await purgeDeliveredAiEvents();
      }
    } catch (err) {
      logger.error({ err }, 'AI event sender failed');
    } finally {
      running = false;
    }
  }, INTERVAL_MS);
  timer.unref();
}
export const stopAiEventSender = () => clearInterval(timer);
