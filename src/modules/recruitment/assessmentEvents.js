import { prisma } from '../../lib/prisma.js';
import { logger } from '../../lib/logger.js';
import { AppError } from '../../utils/AppError.js';

/** The most events one attempt keeps; the candidate's link refuses more. */
export const MAX_EVENTS = 500;
/** What the candidate's page reports; BCMS records started, resumed and submitted itself. */
export const CANDIDATE_ATTEMPT_EVENTS = ['opened', 'autosaved', 'support_requested', 'time_expired'];
export const CANDIDATE_CAMERA_EVENTS = ['agreed', 'on', 'off', 'alternative_requested'];

/**
 * Records something BCMS or HR did (started, resent, extra time, waived...). A failure is logged,
 * never thrown: the event log must not stop the candidate or HR.
 */
export async function logEvent(
  candidateAssessmentId,
  kind,
  type,
  { note = null, byId = null, byName = null } = {},
) {
  try {
    await prisma.candidateAssessmentEvent.create({
      data: { candidateAssessmentId, kind, type, note, byId, byName },
    });
  } catch (err) {
    logger.error({ err, kind, type }, 'Failed to log an assessment event');
  }
}

/** Records what the candidate's page reported, up to MAX_EVENTS an attempt. */
export async function addCandidateEvent(candidateAssessmentId, kind, type, note) {
  const count = await prisma.candidateAssessmentEvent.count({ where: { candidateAssessmentId } });
  if (count >= MAX_EVENTS)
    throw new AppError(409, 'TOO_MANY_EVENTS', 'This assessment has logged too many events');
  await prisma.candidateAssessmentEvent.create({
    data: { candidateAssessmentId, kind, type, note: note || null },
  });
}

/** Every event of these attempts, oldest first. */
export async function eventsOf(ids) {
  if (!ids.length) return [];
  return (
    (await prisma.candidateAssessmentEvent.findMany({
      where: { candidateAssessmentId: { in: ids } },
      orderBy: { createdAt: 'asc' },
    })) ?? []
  );
}

const present = (e) => ({
  type: e.type,
  at: e.createdAt,
  note: e.note ?? null,
  by: e.byId || e.byName ? { id: e.byId ?? null, name: e.byName ?? null } : null,
});

/**
 * One attempt's events for HR: `events` (the attempt, starting with the invitation) and `camera`
 * (the vacancy's camera setting, when the candidate agreed, HR's waiver, whether it was last on,
 * and every on/off).
 */
export function presentEvents(c, rows, policy) {
  return presentLog(
    c.createdAt,
    rows.filter((e) => e.candidateAssessmentId === c.id),
    policy,
  );
}

/** A link's events for HR, starting with the invitation, and its camera log (also for interviews). */
export function presentLog(invitedAt, mine, policy) {
  const camera = mine.filter((e) => e.kind === 'camera');
  const waiver = camera.find((e) => e.type === 'waived');
  const switches = camera.filter((e) => e.type === 'on' || e.type === 'off');
  return {
    events: [
      { type: 'invited', at: invitedAt, note: null, by: null },
      ...mine.filter((e) => e.kind === 'attempt').map(present),
    ],
    camera: {
      policy,
      agreedAt: camera.find((e) => e.type === 'agreed')?.createdAt ?? null,
      waived: waiver
        ? {
            by: { id: waiver.byId ?? null, name: waiver.byName ?? null },
            at: waiver.createdAt,
            reason: waiver.note ?? '',
          }
        : null,
      on: switches.at(-1)?.type === 'on',
      events: camera.map(present),
    },
  };
}
