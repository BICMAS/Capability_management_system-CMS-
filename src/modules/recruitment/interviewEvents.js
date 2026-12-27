import { prisma } from '../../lib/prisma.js';
import { logger } from '../../lib/logger.js';
import { AppError } from '../../utils/AppError.js';
import { MAX_EVENTS, presentLog } from './assessmentEvents.js';

/**
 * What the candidate's interview page reports: the link was opened, a technical problem, a request
 * to reschedule, or a request for another way to take part (instead of agreeing to the interview).
 * BCMS records submitted itself; the camera takes the same events as an assessment's.
 */
export const CANDIDATE_INTERVIEW_EVENTS = [
  'opened',
  'technical_issue',
  'reschedule_requested',
  'consent_declined',
];

/** Requests the hiring team should hear about straight away. */
export const INTERVIEW_REQUESTS = {
  technical_issue: 'reported a technical problem with',
  reschedule_requested: 'asked to reschedule',
  consent_declined: 'asked for another way to take part in',
  alternative_requested: 'asked for an alternative to the camera in',
};

/** Records something BCMS or HR did. A failure is logged, never thrown. */
export async function logInterviewEvent(
  candidateInterviewId,
  kind,
  type,
  { note = null, byId = null, byName = null } = {},
) {
  try {
    await prisma.candidateInterviewEvent.create({
      data: { candidateInterviewId, kind, type, note, byId, byName },
    });
  } catch (err) {
    logger.error({ err, kind, type }, 'Failed to log an interview event');
  }
}

/** Records what the candidate's page reported, up to MAX_EVENTS an interview. */
export async function addInterviewEvent(candidateInterviewId, kind, type, note) {
  const count = await prisma.candidateInterviewEvent.count({ where: { candidateInterviewId } });
  if (count >= MAX_EVENTS)
    throw new AppError(409, 'TOO_MANY_EVENTS', 'This interview has logged too many events');
  await prisma.candidateInterviewEvent.create({
    data: { candidateInterviewId, kind, type, note: note || null },
  });
}

/** Every event of these interviews, oldest first. */
export async function interviewEventsOf(ids) {
  if (!ids.length) return [];
  return (
    (await prisma.candidateInterviewEvent.findMany({
      where: { candidateInterviewId: { in: ids } },
      orderBy: { createdAt: 'asc' },
    })) ?? []
  );
}

/** One interview's events and camera log for HR, as for an assessment attempt. */
export function presentInterviewEvents(i, rows, policy) {
  return presentLog(
    i.createdAt,
    rows.filter((e) => e.candidateInterviewId === i.id),
    policy,
  );
}
