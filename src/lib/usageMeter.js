import { Prisma } from '@prisma/client';
import { prisma } from './prisma.js';
import { logger } from './logger.js';
import { env } from '../config/env.js';

// Counts authenticated API requests per tenant per UTC hour, for the super admin dashboard.
// Counts are kept in memory and written in one batch every FLUSH_INTERVAL_MS, so a request
// never waits on an extra database write. A crash loses at most one interval of counts.

const FLUSH_INTERVAL_MS = 30_000;
const HOUR_MS = 60 * 60 * 1000;

/** key `${organisationId}|${hourStartMs}` -> count */
let pending = new Map();
let timer = null;

/** Start of the UTC hour that `date` falls in. */
export function hourStart(date = new Date()) {
  return new Date(Math.floor(date.getTime() / HOUR_MS) * HOUR_MS);
}

/** Records one API request for an organisation. Cheap and synchronous. */
export function recordRequest(organisationId, at = new Date()) {
  if (!organisationId) return;
  const key = `${organisationId}|${hourStart(at).getTime()}`;
  pending.set(key, (pending.get(key) ?? 0) + 1);
  startTimer();
}

/** Writes buffered counts to tenant_usage_hourly. Safe to call at any time. */
export async function flushUsage() {
  if (pending.size === 0) return;
  const batch = pending;
  pending = new Map();

  const rows = [...batch].map(([key, count]) => {
    const [organisationId, ms] = key.split('|');
    return Prisma.sql`(${organisationId}::uuid, ${new Date(Number(ms))}, ${count})`;
  });

  try {
    await prisma.$executeRaw`
      INSERT INTO tenant_usage_hourly (organisation_id, period_start, request_count)
      VALUES ${Prisma.join(rows)}
      ON CONFLICT (organisation_id, period_start)
      DO UPDATE SET request_count = tenant_usage_hourly.request_count + EXCLUDED.request_count`;
  } catch (err) {
    // Put the counts back so the next flush retries them (e.g. a brief database outage).
    // A deleted organisation fails its foreign key forever, so drop the batch in that case.
    if (err?.code === 'P2003' || /foreign key/i.test(err?.message ?? '')) {
      logger.warn({ err }, 'Dropped usage counts for a deleted organisation');
      return;
    }
    for (const [key, count] of batch) pending.set(key, (pending.get(key) ?? 0) + count);
    logger.error({ err }, 'Failed to write usage counts; will retry');
  }
}

function startTimer() {
  if (timer || env.isTest) return;
  timer = setInterval(() => void flushUsage(), FLUSH_INTERVAL_MS);
  timer.unref(); // never keeps the process alive on its own
}

/** Stops the timer and writes whatever is buffered. Called on shutdown. */
export async function stopUsageMeter() {
  if (timer) clearInterval(timer);
  timer = null;
  await flushUsage();
}

/** Test helper: the buffered counts as { key: count }. */
export function _pendingUsage() {
  return Object.fromEntries(pending);
}
