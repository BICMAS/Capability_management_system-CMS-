import { prisma } from '../../lib/prisma.js';
import { env } from '../../config/env.js';
import { signAiToken } from '../../lib/aiTokens.js';
import { AI_ROLEPLAY } from '../../lib/assessmentOptions.js';
import { skillKeyOf } from '../../lib/skillKey.js';
import { storedRoleplay, transcriptText } from '../../lib/roleplay.js';
import { AppError } from '../../utils/AppError.js';
import { FEATURE as TALENT_ASSESSMENT, hashOf } from '../recruitment/common.js';
import { GRACE_MS, extraMinutesOf } from '../recruitment/applications.service.js';
import { asGiven } from '../recruitment/assessmentVersions.js';
import { profileVersion } from './ai.mappers.js';

/**
 * AI role-plays in assessments (BE-006, BE-060 for candidates, BE-062).
 *
 * A candidate has no BCMS account: their assessment link is their only credential. While their attempt
 * is running, the app exchanges the link for a short token (BE-006) that the AI service accepts, and
 * passes on to BCMS to read the assessment (BE-060) and send the role-play's transcript (BE-062). The
 * token names the one attempt and nothing else.
 */

const MAX_SESSION_SECONDS = 60 * 60;
const notFound = () => new AppError(404, 'NOT_FOUND', 'This link is not valid');

const attemptSelect = {
  id: true,
  assessmentId: true,
  assessmentVersion: true,
  expiresAt: true,
  startedAt: true,
  submittedAt: true,
  extraTime: true,
  answers: true,
  roleplays: true,
  application: { select: { id: true, organisationId: true, vacancy: { select: { jobRoleId: true } } } },
};

/** When a started attempt stops taking answers: its time, extra time and grace. */
const closesAt = (c, durationMinutes) =>
  new Date(c.startedAt.getTime() + (durationMinutes + extraMinutesOf(c)) * 60_000 + GRACE_MS);

/** The attempt is running: started, not submitted, and within its time. */
function checkRunning(c, durationMinutes) {
  if (c.submittedAt)
    throw new AppError(409, 'ALREADY_SUBMITTED', 'You have already completed this assessment');
  if (!c.startedAt) throw new AppError(409, 'NOT_STARTED', 'Start the assessment first');
  if (closesAt(c, durationMinutes) <= new Date())
    throw new AppError(410, 'LINK_EXPIRED', 'The time for this assessment is over');
}

async function aiEnabled(organisationId) {
  const org = await prisma.organisation.findUnique({
    where: { id: organisationId },
    select: { isActive: true, features: true },
  });
  return Boolean(org?.isActive && (org.features ?? []).includes(TALENT_ASSESSMENT));
}

/**
 * BE-006: a candidate's assessment link -> a token for the AI service, for the attempt in progress.
 * It lasts until the attempt's time runs out, an hour at most.
 */
export async function candidateSession(inviteToken) {
  const c = await prisma.candidateAssessment.findUnique({
    where: { tokenHash: hashOf(inviteToken) },
    select: attemptSelect,
  });
  if (!c || !(await aiEnabled(c.application.organisationId))) throw notFound();
  const { durationMinutes } = await asGiven(c.assessmentId, c.assessmentVersion);
  checkRunning(c, durationMinutes);
  const seconds = Math.min(
    MAX_SESSION_SECONDS,
    Math.floor((closesAt(c, durationMinutes).getTime() - Date.now()) / 1000),
  );
  const audience = [env.AI_API_AUDIENCE, ...(env.AI_SERVICE_AUDIENCE ? [env.AI_SERVICE_AUDIENCE] : [])];
  const accessToken = signAiToken({
    subject: `candidate:${c.id}`,
    audience: audience.length === 1 ? audience[0] : audience,
    seconds,
    claims: {
      token_use: 'candidate',
      tenant_id: c.application.organisationId,
      roles: ['candidate'],
      scope: `assessment:${c.id}`,
    },
  });
  return {
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: seconds,
    assessment_id: c.id,
  };
}

/** Who a candidate token is from (see oauth.js): the attempt it names, while the organisation uses AI. */
export async function candidateAuth(payload) {
  const id = String(payload.sub).replace(/^candidate:/, '');
  const scope = String(payload.scope ?? '').split(' ');
  if (!scope.includes(`assessment:${id}`)) throw AppError.unauthorized('Invalid token');
  if (!(await aiEnabled(payload.tenant_id))) throw AppError.unauthorized('Organisation is no longer active');
  return {
    userId: null,
    candidate: { assessmentId: id },
    token: { jti: null, exp: payload.exp },
    organisationId: payload.tenant_id,
    isSuperAdmin: false,
    isOrgAdmin: false,
    permissions: [],
    features: [TALENT_ASSESSMENT],
  };
}

/** The candidate's own attempt (others: 404). */
async function candidateAttempt(auth, id) {
  if (auth.candidate.assessmentId !== id) throw notFound();
  const c = await prisma.candidateAssessment.findFirst({
    where: { id, application: { organisationId: auth.organisationId } },
    select: attemptSelect,
  });
  if (!c) throw notFound();
  return c;
}

/**
 * BE-060 for a candidate: their recruitment assessment, its questions and the vacancy role's rubric
 * (no scores). Needs the vacancy to have a job role.
 */
export async function candidateAssessmentForAi(auth, id) {
  const c = await candidateAttempt(auth, id);
  const jobRoleId = c.application.vacancy.jobRoleId;
  const [given, jobRole] = await Promise.all([
    asGiven(c.assessmentId, c.assessmentVersion),
    jobRoleId &&
      prisma.jobRole.findFirst({
        where: { id: jobRoleId, organisationId: auth.organisationId },
        select: {
          id: true,
          status: true,
          profileGeneratedAt: true,
          updatedAt: true,
          skills: {
            select: { skillRef: true, name: true, requiredLevel: true, isApproved: true },
            orderBy: { sortOrder: 'asc' },
          },
        },
      }),
  ]);
  if (!jobRole) {
    throw new AppError(409, 'NO_JOB_ROLE', 'The vacancy has no job role, so the assessment has no rubric');
  }
  return {
    id: c.id,
    type: 'recruitment',
    subject: { type: 'candidate', id: c.application.id },
    role_id: jobRole.id,
    role_profile_version: profileVersion(jobRole) ?? jobRole.updatedAt.toISOString(),
    status: c.submittedAt ? 'submitted' : c.startedAt ? 'in_progress' : 'assigned',
    rubric_version: c.startedAt?.toISOString() ?? jobRole.updatedAt.toISOString(),
    rubric: jobRole.skills
      .filter((s) => s.isApproved && s.requiredLevel >= 1 && s.requiredLevel <= 10)
      .map((s) => {
        const key = skillKeyOf(s);
        return {
          row_id: key,
          skill_id: key,
          required_level: s.requiredLevel,
          score: null,
          score_source: null,
        };
      }),
    library_item_ids: given.questions.map((q) => q.id),
    created_by: null,
    title: given.name,
    objectives: given.purpose?.trim() ? [given.purpose.trim()] : [],
  };
}

function roleplayQuestion(questions, id) {
  const q = questions.find((x) => x.id === id);
  if (!q) throw new AppError(422, 'UNKNOWN_ITEM', 'The role-play is for a question not in this assessment');
  if (q.responseType !== AI_ROLEPLAY)
    throw new AppError(422, 'NOT_A_ROLEPLAY', 'That question is not an AI role-play');
  return q;
}

const accepted = (body, receivedAt) => ({
  library_item_id: body.library_item_id,
  roleplay_id: body.roleplay_id,
  received_at: receivedAt.toISOString(),
});

/**
 * BE-062: a role-play's transcript, from the candidate's token or the employee's own (exchanged)
 * token, while their attempt is open. A later transcript for the same question replaces it.
 */
export async function submitRoleplay(auth, id, body) {
  return auth.candidate ? candidateRoleplay(auth, id, body) : employeeRoleplay(auth, id, body);
}

async function candidateRoleplay(auth, id, body) {
  const c = await candidateAttempt(auth, id);
  const given = await asGiven(c.assessmentId, c.assessmentVersion);
  checkRunning(c, given.durationMinutes);
  roleplayQuestion(given.questions, body.library_item_id);
  const now = new Date();
  const { count } = await prisma.candidateAssessment.updateMany({
    where: { id: c.id, submittedAt: null },
    data: {
      roleplays: { ...c.roleplays, [body.library_item_id]: storedRoleplay(body, now) },
      // The text is the answer a person marks once the candidate submits.
      answers: { ...c.answers, [body.library_item_id]: transcriptText(body.transcript) },
    },
  });
  if (!count) throw new AppError(409, 'ALREADY_SUBMITTED', 'You have already completed this assessment');
  return accepted(body, now);
}

async function employeeRoleplay(auth, id, body) {
  const a = await prisma.talentAssessment.findFirst({
    where: { id, organisationId: auth.organisationId, employee: { userId: auth.userId, removedAt: null } },
    select: { id: true, status: true, roleplays: true, orgAssessmentId: true, orgAssessmentVersion: true },
  });
  if (!a) throw new AppError(404, 'NOT_FOUND', 'Assessment not found');
  if (!['assigned', 'in_progress'].includes(a.status)) {
    throw new AppError(409, 'ALREADY_SUBMITTED', 'This assessment has already been submitted');
  }
  const given = await asGiven(a.orgAssessmentId, a.orgAssessmentVersion);
  roleplayQuestion(given.questions, body.library_item_id);
  const now = new Date();
  const { count } = await prisma.talentAssessment.updateMany({
    where: { id: a.id, status: { in: ['assigned', 'in_progress'] } },
    data: {
      roleplays: { ...a.roleplays, [body.library_item_id]: storedRoleplay(body, now) },
      status: 'in_progress',
      ...(a.status === 'assigned' && { startedAt: now }),
    },
  });
  if (!count) throw new AppError(409, 'ALREADY_SUBMITTED', 'This assessment has already been submitted');
  return accepted(body, now);
}
