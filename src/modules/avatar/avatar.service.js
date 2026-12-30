import { env } from '../../config/env.js';
import { prisma } from '../../lib/prisma.js';
import { logger } from '../../lib/logger.js';
import { AppError } from '../../utils/AppError.js';

/** Coach sessions last 10 minutes. If a longer session is refused, we ask once more at 10. */
export const COACH_MINUTES = 10;
const FALLBACK_MINUTES = 10;

const FEATURE_FOR = { coach: 'ai_coaching', assessment_interview: 'assessments' };

function monthStart(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/**
 * The minutes a session counts against the month: once it is ended, the time it ran, rounded up to a
 * whole minute (at least 1, at most its length); until then, its whole length.
 */
export function minutesCounted({ createdAt, endedAt, maxMinutes }) {
  if (!endedAt) return maxMinutes;
  const ran = Math.ceil((endedAt.getTime() - createdAt.getTime()) / 60_000);
  return Math.min(maxMinutes, Math.max(1, ran));
}

export async function usage(auth) {
  const since = monthStart();
  const sessions = await prisma.avatarSession.findMany({
    where: { organisationId: auth.organisationId, userId: auth.userId, createdAt: { gte: since } },
    select: { createdAt: true, endedAt: true, maxMinutes: true },
  });
  const usedMinutes = sessions.reduce((sum, session) => sum + minutesCounted(session), 0);
  return {
    month: since.toISOString().slice(0, 7),
    usedMinutes,
    allowanceMinutes: env.AVATAR_MONTHLY_MINUTES,
    remainingMinutes: Math.max(0, env.AVATAR_MONTHLY_MINUTES - usedMinutes),
  };
}

/** A Simli session closes after this long without audio. */
const SIMLI_IDLE_SECONDS = 120;

/** The Simli face for this session: the chosen coach's when both coaches have one, else the shared one. */
function simliFace(coach) {
  const own = { female: env.SIMLI_FACE_ID_FEMALE, male: env.SIMLI_FACE_ID_MALE };
  if (coach && own.female && own.male) return own[coach];
  return env.SIMLI_FACE_ID ?? null;
}

/** How each provider is set up and asked for a token. Only the provider in AVATAR_PROVIDER is used. */
const PROVIDERS = {
  heygen: {
    name: 'LiveAvatar',
    ready: () => Boolean(env.LIVEAVATAR_API_KEY && env.LIVEAVATAR_AVATAR_ID),
    sandbox: () => env.LIVEAVATAR_SANDBOX,
    requestToken: (minutes) => requestHeygenToken(minutes),
  },
  simli: {
    name: 'Simli',
    ready: (coach) => Boolean(env.SIMLI_API_KEY && simliFace(coach)),
    sandbox: () => false,
    requestToken: (minutes, coach) => requestSimliToken(minutes, simliFace(coach)),
  },
};

async function requestHeygenToken(minutes) {
  let response;
  try {
    response = await fetch(`${env.LIVEAVATAR_URL.replace(/\/+$/, '')}/v1/sessions/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-API-KEY': env.LIVEAVATAR_API_KEY,
      },
      body: JSON.stringify({
        mode: 'LITE',
        avatar_id: env.LIVEAVATAR_AVATAR_ID,
        is_sandbox: env.LIVEAVATAR_SANDBOX,
        max_session_duration: minutes * 60,
      }),
      signal: AbortSignal.timeout(20000),
    });
  } catch (err) {
    logger.error({ err }, 'LiveAvatar request failed');
    throw new AppError(502, 'AVATAR_PROVIDER_FAILED', 'Could not reach the video avatar service');
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) return { ok: false, status: response.status, body };
  const data = body?.data ?? body ?? {};
  const token = data.session_token ?? data.token;
  if (!token) {
    logger.error({ keys: Object.keys(data) }, 'LiveAvatar response had no token');
    throw new AppError(502, 'AVATAR_PROVIDER_FAILED', 'The video avatar service returned no session');
  }
  return { ok: true, token, sessionId: data.session_id ?? null };
}

async function requestSimliToken(minutes, faceId) {
  let response;
  try {
    response = await fetch(`${env.SIMLI_URL.replace(/\/+$/, '')}/compose/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'x-simli-api-key': env.SIMLI_API_KEY,
      },
      body: JSON.stringify({
        faceId,
        handleSilence: true,
        maxSessionLength: minutes * 60,
        maxIdleTime: SIMLI_IDLE_SECONDS,
        ...(env.SIMLI_BACKGROUND_ID && { background_id: env.SIMLI_BACKGROUND_ID }),
      }),
      signal: AbortSignal.timeout(20000),
    });
  } catch (err) {
    logger.error({ err }, 'Simli request failed');
    throw new AppError(502, 'AVATAR_PROVIDER_FAILED', 'Could not reach the video avatar service');
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) return { ok: false, status: response.status, body };
  // e.g. a background id that is not this account's: Simli drops it and uses the face's own.
  if (Array.isArray(body?.warnings) && body.warnings.length) {
    logger.warn({ warnings: body.warnings }, 'Simli accepted the session with warnings');
  }
  const token = body?.session_token;
  if (typeof token !== 'string' || !token) {
    logger.error({ keys: Object.keys(body ?? {}) }, 'Simli response had no token');
    throw new AppError(502, 'AVATAR_PROVIDER_FAILED', 'The video avatar service returned no session');
  }
  return { ok: true, token, sessionId: body.session_id ?? null };
}

/**
 * Issues a video avatar session token (HeyGen LiveAvatar or Simli, as AVATAR_PROVIDER says) for the
 * signed-in user, after checking their plan and their monthly allowance. The API key never leaves
 * the server.
 */
export async function createSession(auth, { purpose, assessmentId, coach }) {
  if (!auth.features.includes(FEATURE_FOR[purpose])) {
    throw new AppError(403, 'FEATURE_NOT_ENABLED', "This feature is not part of your organisation's plan");
  }
  if (purpose === 'assessment_interview') {
    // Capability assessments are not built yet; once they are, check the assessment belongs to
    // the user and its interview is open, and take the planned minutes from it.
    void assessmentId;
    throw new AppError(422, 'INTERVIEW_NOT_OPEN', 'There is no open AI interview for this assessment');
  }
  const provider = PROVIDERS[env.AVATAR_PROVIDER];
  if (!provider.ready(coach)) {
    throw new AppError(503, 'AVATAR_UNAVAILABLE', 'The video avatar is not set up');
  }

  let minutes = COACH_MINUTES;
  const { remainingMinutes } = await usage(auth);
  if (remainingMinutes < 1) {
    throw new AppError(429, 'AVATAR_ALLOWANCE_USED', 'You have used this month’s video avatar minutes');
  }
  minutes = Math.min(minutes, remainingMinutes);

  let result = await provider.requestToken(minutes, coach);
  if (!result.ok && minutes > FALLBACK_MINUTES) {
    minutes = FALLBACK_MINUTES;
    result = await provider.requestToken(minutes, coach);
  }
  if (!result.ok) {
    logger.error({ status: result.status, body: result.body }, `${provider.name} refused the session`);
    throw new AppError(
      502,
      'AVATAR_PROVIDER_FAILED',
      `The video avatar service returned an error (${result.status})`,
    );
  }

  const session = await prisma.avatarSession.create({
    data: {
      organisationId: auth.organisationId,
      userId: auth.userId,
      purpose,
      assessmentId: assessmentId ?? null,
      provider: env.AVATAR_PROVIDER,
      providerSessionId: result.sessionId,
      maxMinutes: minutes,
      sandbox: provider.sandbox(),
    },
    select: { id: true },
  });
  return {
    token: result.token,
    sessionId: session.id,
    maxMinutes: minutes,
    sandbox: provider.sandbox(),
    provider: env.AVATAR_PROVIDER,
  };
}

/**
 * Records that the person's video session stopped, so only the minutes it ran count. The time is the
 * server's. Ending it again changes nothing. Only the person who started it can end it.
 */
export async function endSession(auth, id) {
  const where = { id, organisationId: auth.organisationId, userId: auth.userId };
  const select = { id: true, createdAt: true, endedAt: true, maxMinutes: true };
  let session = await prisma.avatarSession.findFirst({ where, select });
  if (!session) throw AppError.notFound('Video session not found');
  if (!session.endedAt) {
    // Only the first end counts, also when two arrive together.
    await prisma.avatarSession.updateMany({
      where: { ...where, endedAt: null },
      data: { endedAt: new Date() },
    });
    session = await prisma.avatarSession.findFirst({ where, select });
  }
  return { sessionId: session.id, endedAt: session.endedAt.toISOString(), minutes: minutesCounted(session) };
}
