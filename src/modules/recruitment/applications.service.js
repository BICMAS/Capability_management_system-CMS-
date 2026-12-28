import { prisma } from '../../lib/prisma.js';
import { notify } from '../../lib/notify.js';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import { has, need, actorName, newToken, emailCandidate, emailsWhere, firstNameOf } from './common.js';
import { canViewAll, STAGES } from './vacancies.service.js';
import { WRITTEN, AI_ROLEPLAY, WRITTEN_MAX_SCORE, markedByPerson } from '../../lib/assessmentOptions.js';
import { usable, versionToGive, snapshots, passMarkOf } from './assessmentVersions.js';
import { eventsOf, logEvent, presentEvents } from './assessmentEvents.js';
import { interviewEventsOf, presentInterviewEvents } from './interviewEvents.js';

const CLOSED = ['hired', 'rejected', 'withdrawn'];
const MOVABLE = ['new', 'screening', 'assessment', 'interview', 'offer'];
const DAY = 24 * 60 * 60 * 1000;
// Candidates may submit a little after the timer runs out (slow connections); later is marked late.
export const GRACE_MS = 2 * 60 * 1000;

const assessmentState = (c) => {
  if (c.submittedAt) return 'submitted';
  if (c.expiresAt <= new Date()) return 'expired';
  return c.startedAt ? 'in_progress' : 'invited';
};
/** HR's most extra time for one assessment, in minutes, in total. */
export const MAX_EXTRA_MINUTES = 120;
/** The extra minutes HR gave on this attempt. */
export const extraMinutesOf = (c) =>
  (Array.isArray(c.extraTime) ? c.extraTime : []).reduce((sum, x) => sum + (x.minutes ?? 0), 0);
/** Submitted after the time allowed (the assessment's, plus any extra time, plus grace). */
export const isLate = (c, durationMinutes) =>
  Boolean(
    c.startedAt &&
    c.submittedAt &&
    c.submittedAt - c.startedAt > (durationMinutes + extraMinutesOf(c)) * 60 * 1000 + GRACE_MS,
  );

const listSelect = {
  id: true,
  vacancyId: true,
  fullName: true,
  email: true,
  phone: true,
  status: true,
  assessmentScore: true,
  cvFileName: true,
  cvBankEntryId: true,
  cvAnalysis: true,
  referredAt: true,
  referralReason: true,
  referredById: true,
  referredByName: true,
  cvIssueNote: true,
  cvIssueAt: true,
  cvIssueById: true,
  cvIssueByName: true,
  consentAt: true,
  createdAt: true,
  updatedAt: true,
  vacancy: {
    select: {
      id: true,
      title: true,
      hiringManagerUserId: true,
      createdById: true,
      camera: true,
      interviewPassMark: true,
      assessment: { select: { passMark: true, version: true, approvedPassMark: true } },
    },
  },
  hiringDecisions: {
    select: {
      id: true,
      decision: true,
      note: true,
      fromOutcome: true,
      toOutcome: true,
      byUserId: true,
      byName: true,
      createdAt: true,
    },
    orderBy: { createdAt: 'asc' },
  },
};

const presentDecision = (d) => ({
  id: d.id,
  decision: d.decision,
  note: d.note,
  override: d.decision === 'override' ? { from: d.fromOutcome, to: d.toOutcome } : null,
  by: { id: d.byUserId, name: d.byName },
  at: d.createdAt,
});

/**
 * The candidate's outcome, for the Hiring Manager: qualified, not_progressed, human_review, or pending
 * while they are still going through the stages. A closed application's status decides it; then a
 * referral from HR that no later override has settled (human_review); then the latest override;
 * then the assessment score against the pass mark. Without a score, HR moving the candidate on to
 * interview or offer makes them qualified.
 */
export function outcomeOf(a) {
  if (a.status === 'hired') return 'qualified';
  if (a.status === 'rejected' || a.status === 'withdrawn') return 'not_progressed';
  const override = a.hiringDecisions.findLast((d) => d.decision === 'override');
  if (a.referredAt && !(override && override.createdAt > a.referredAt)) return 'human_review';
  if (override) return override.toOutcome;
  const passMark = passMarkOf(a.vacancy.assessment);
  if (a.assessmentScore !== null) {
    return passMark === null || passMark === undefined || a.assessmentScore >= passMark
      ? 'qualified'
      : 'not_progressed';
  }
  return ['interview', 'offer'].includes(a.status) ? 'qualified' : 'pending';
}

function presentRow(a) {
  const passMark = passMarkOf(a.vacancy.assessment);
  return {
    id: a.id,
    vacancy: { id: a.vacancy.id, title: a.vacancy.title },
    fullName: a.fullName,
    email: a.email,
    phone: a.phone,
    status: a.status,
    assessmentScore: a.assessmentScore,
    passed:
      a.assessmentScore === null || passMark === null || passMark === undefined
        ? null
        : a.assessmentScore >= passMark,
    hasCv: Boolean(a.cvFileName),
    fromCvBank: Boolean(a.cvBankEntryId),
    appliedAt: a.createdAt,
    updatedAt: a.updatedAt,
    outcome: outcomeOf(a),
    // HR's referral to the Hiring Manager for human review, or null.
    referral: a.referredAt
      ? { reason: a.referralReason, by: { id: a.referredById, name: a.referredByName }, at: a.referredAt }
      : null,
    // The latest saved CV analysis: { result, roleTitle, analysedAt, analysedBy: { id, name } }, or null.
    cvAnalysis: a.cvAnalysis ?? null,
    // HR's flag that the CV's text could not be read properly, or null.
    cvIssue: a.cvIssueAt
      ? { note: a.cvIssueNote, by: { id: a.cvIssueById, name: a.cvIssueByName }, at: a.cvIssueAt }
      : null,
    // The current Hiring Manager decision (the latest); every one is in the application's hiringDecisions.
    hiringDecision: a.hiringDecisions.length ? presentDecision(a.hiringDecisions.at(-1)) : null,
  };
}

/** Applications the user can see: all, or those for vacancies they are hiring manager for. */
const visibleWhere = (auth) => ({
  organisationId: auth.organisationId,
  ...(!canViewAll(auth) && { vacancy: { is: { hiringManagerUserId: auth.userId } } }),
});

export async function list(auth, { vacancyId, status, search, page, pageSize }) {
  const where = {
    ...visibleWhere(auth),
    ...(vacancyId && { vacancyId }),
    ...(status && { status }),
    ...(search && {
      OR: [
        { fullName: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
      ],
    }),
  };
  const [total, rows] = await Promise.all([
    prisma.application.count({ where }),
    prisma.application.findMany({
      where,
      select: listSelect,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);
  return {
    applications: rows.map(presentRow),
    pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) },
  };
}

/** A score out of 100: each question counts the same; a written mark of 5/5 counts as one correct answer. */
export const scoreOf = (correct, writtenScores, total) =>
  total
    ? Math.round(
        ((correct + Object.values(writtenScores).reduce((sum, m) => sum + m.score / WRITTEN_MAX_SCORE, 0)) /
          total) *
          100,
      )
    : 0;

/**
 * Each submitted attempt's written questions and pass mark, from the version the candidate was given
 * (or the live assessment for attempts from before versions were kept). Keyed by attempt id.
 */
async function asTakenByAttempt(attempts) {
  const done = attempts.filter((c) => c.submittedAt);
  const pinned = await snapshots(
    done.map((c) => ({ assessmentId: c.assessmentId, version: c.assessmentVersion })),
  );
  const liveIds = [...new Set(done.filter((c) => !c.assessmentVersion).map((c) => c.assessmentId))];
  const live = liveIds.length
    ? await prisma.orgAssessmentQuestion.findMany({
        where: { assessmentId: { in: liveIds }, responseType: { in: [WRITTEN, AI_ROLEPLAY] } },
        select: { id: true, assessmentId: true, title: true, text: true, rubric: true },
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      })
    : [];
  return new Map(
    done.map((c) => {
      const snapshot = c.assessmentVersion && pinned.get(`${c.assessmentId}:${c.assessmentVersion}`);
      return [
        c.id,
        snapshot
          ? {
              written: snapshot.questions.filter((q) => markedByPerson(q.responseType)),
              passMark: snapshot.passMark,
            }
          : {
              written: live.filter((q) => q.assessmentId === c.assessmentId),
              passMark: c.assessment?.passMark,
            },
      ];
    }),
  );
}

const passedOf = (score, passMark) =>
  score === null || passMark === null || passMark === undefined ? null : score >= passMark;

const writtenOf = (c, questions) =>
  questions.map((q) => ({
    questionId: q.id,
    title: q.title,
    text: q.text,
    rubric: q.rubric,
    answer: c.answers?.[q.id] ?? null,
    maxScore: WRITTEN_MAX_SCORE,
    mark: c.writtenScores?.[q.id] ?? null,
  }));

// Answered written questions without a mark (unanswered ones score 0).
const toMark = (c, questions) => questions.filter((q) => c.answers?.[q.id] && !c.writtenScores?.[q.id]);

async function find(auth, id) {
  const a = await prisma.application.findFirst({ where: { id, ...visibleWhere(auth) }, select: listSelect });
  if (!a) throw AppError.notFound('Application not found');
  return a;
}

export async function get(auth, id) {
  const a = await find(auth, id);
  const [full, notes, assessments, interviews] = await Promise.all([
    prisma.application.findUnique({ where: { id }, select: { coverLetter: true, consentText: true } }),
    prisma.applicationNote.findMany({ where: { applicationId: id }, orderBy: { createdAt: 'desc' } }),
    prisma.candidateAssessment.findMany({
      where: { applicationId: id },
      include: { assessment: { select: { id: true, name: true, durationMinutes: true, passMark: true } } },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.candidateInterview.findMany({ where: { applicationId: id }, orderBy: { createdAt: 'desc' } }),
  ]);
  const [taken, events, interviewEvents] = await Promise.all([
    asTakenByAttempt(assessments),
    eventsOf(assessments.map((c) => c.id)),
    interviewEventsOf(interviews.map((i) => i.id)),
  ]);
  return {
    ...presentRow(a),
    coverLetter: full.coverLetter,
    cvFileName: a.cvFileName,
    consentAt: a.consentAt,
    consentText: full.consentText,
    hiringDecisions: a.hiringDecisions.map(presentDecision),
    notes: notes.map((n) => ({
      id: n.id,
      kind: n.kind,
      text: n.text,
      author: n.authorId ? { id: n.authorId, name: n.authorName } : null,
      createdAt: n.createdAt,
    })),
    assessments: assessments.map((c) => ({
      id: c.id,
      assessment: { id: c.assessment.id, name: c.assessment.name },
      state: assessmentState(c),
      invitedAt: c.createdAt,
      expiresAt: c.expiresAt,
      startedAt: c.startedAt,
      submittedAt: c.submittedAt,
      score: c.score,
      correct: c.correct,
      total: c.total,
      // The version the candidate was given (null: from before versions were kept).
      version: c.assessmentVersion ?? null,
      passed: passedOf(c.score, taken.get(c.id)?.passMark ?? c.assessment.passMark),
      // Each written question with the candidate's answer and its mark (null until marked).
      written: c.submittedAt ? writtenOf(c, taken.get(c.id).written) : [],
      awaitingMarking: c.submittedAt ? toMark(c, taken.get(c.id).written).length : 0,
      late: isLate(c, c.assessment.durationMinutes),
      // Extra minutes HR gave, oldest first.
      extraTime: (Array.isArray(c.extraTime) ? c.extraTime : []).map((x) => ({
        minutes: x.minutes,
        reason: x.reason,
        by: { id: x.byId ?? null, name: x.byName ?? null },
        at: x.at,
      })),
      // What happened during the attempt, and the camera log (times only, never scored).
      ...presentEvents(c, events, a.vacancy.camera ?? 'off'),
    })),
    interviews: interviews.map((i) => ({
      ...presentInterview(i, a.vacancy.interviewPassMark ?? null),
      // What happened on the interview link, and the camera log (times only, never scored).
      ...presentInterviewEvents(i, interviewEvents, a.vacancy.camera ?? 'off'),
    })),
  };
}

/** The emails sent to the candidate about this application, newest first. */
export async function emails(auth, id) {
  await find(auth, id);
  return emailsWhere({ applicationId: id });
}

export async function cv(auth, id) {
  await find(auth, id);
  const a = await prisma.application.findUnique({
    where: { id },
    select: { cv: true, cvFileName: true, cvMimeType: true },
  });
  if (!a.cv) throw AppError.notFound('This application has no CV');
  return { data: Buffer.from(a.cv), fileName: a.cvFileName, mimeType: a.cvMimeType };
}

async function addNote(auth, applicationId, kind, text) {
  return prisma.applicationNote.create({
    data: { applicationId, authorId: auth.userId, authorName: await actorName(auth.userId), kind, text },
  });
}

/** Notes: anyone who can see the application (hiring managers included). */
export async function note(auth, id, text) {
  await find(auth, id);
  await addNote(auth, id, 'note', text);
  return get(auth, id);
}

/** Keeps the latest CV analysis: anyone who can see the application (hiring managers included). */
export async function saveCvAnalysis(auth, id, { result, roleTitle }) {
  await find(auth, id);
  await prisma.application.update({
    where: { id },
    data: {
      cvAnalysis: {
        result,
        roleTitle,
        analysedAt: new Date().toISOString(),
        analysedBy: { id: auth.userId, name: await actorName(auth.userId) },
      },
    },
  });
  return get(auth, id);
}

/**
 * Flags that the CV's text could not be read properly (a scanned image, garbled text...), so others
 * know an analysis may be missing or wrong. Flagging again replaces the note.
 */
export async function flagCvIssue(auth, id, { note }) {
  need(auth, 'recruitment.manage');
  await find(auth, id);
  const byName = await actorName(auth.userId);
  await prisma.application.update({
    where: { id },
    data: { cvIssueNote: note, cvIssueAt: new Date(), cvIssueById: auth.userId, cvIssueByName: byName },
  });
  await addNote(auth, id, 'note', `Flagged a problem reading the CV: ${note}`);
  return get(auth, id);
}

/** Clears the CV reading flag (the problem is resolved). Nothing happens if there is none. */
export async function clearCvIssue(auth, id) {
  need(auth, 'recruitment.manage');
  const a = await find(auth, id);
  if (!a.cvIssueAt) return get(auth, id);
  await prisma.application.update({
    where: { id },
    data: { cvIssueNote: null, cvIssueAt: null, cvIssueById: null, cvIssueByName: null },
  });
  await addNote(auth, id, 'note', `Cleared the CV reading problem ("${a.cvIssueNote}")`);
  return get(auth, id);
}

function open(a) {
  if (CLOSED.includes(a.status)) {
    throw new AppError(409, 'APPLICATION_CLOSED', `This application is ${a.status}`);
  }
}

/** Moves the candidate to a stage (new, screening, assessment, interview or offer). */
export async function stage(auth, id, status) {
  need(auth, 'recruitment.manage');
  const a = await find(auth, id);
  open(a);
  const done = await prisma.application.updateMany({
    where: { id, status: { in: MOVABLE } },
    data: { status },
  });
  if (!done.count) throw new AppError(409, 'STATUS_CHANGED', 'The application has changed; reload it');
  return get(auth, id);
}

/** Expires open assessment and interview links, so a rejected candidate can't keep taking them. */
async function expireLinks(applicationId) {
  await prisma.candidateAssessment.updateMany({
    where: { applicationId, submittedAt: null, expiresAt: { gt: new Date() } },
    data: { expiresAt: new Date() },
  });
  await prisma.candidateInterview.updateMany({
    where: { applicationId, submittedAt: null, expiresAt: { gt: new Date() } },
    data: { expiresAt: new Date() },
  });
}

/** hired or rejected; the candidate is emailed unless notifyCandidate is false. */
export async function decision(auth, id, { decision: outcome, note: text, notifyCandidate }) {
  need(auth, 'recruitment.manage');
  const a = await find(auth, id);
  open(a);
  const done = await prisma.application.updateMany({
    where: { id, status: { in: MOVABLE } },
    data: { status: outcome },
  });
  if (!done.count) throw new AppError(409, 'STATUS_CHANGED', 'The application has changed; reload it');
  await addNote(
    auth,
    id,
    'decision',
    `${outcome === 'hired' ? 'Hired' : 'Rejected'}${text ? `: ${text}` : ''}`,
  );
  await expireLinks(id);
  if (notifyCandidate) {
    const org = await prisma.organisation.findUnique({
      where: { id: auth.organisationId },
      select: { name: true },
    });
    emailCandidate(
      a.email,
      outcome === 'hired'
        ? {
            subject: `Your application for ${a.vacancy.title}`,
            heading: 'Good news',
            firstName: firstNameOf(a.fullName),
            paragraphs: [
              `We are delighted to let you know that ${org.name} would like to offer you the role of ${a.vacancy.title}.`,
              'A member of the team will be in touch shortly with the details.',
            ],
          }
        : {
            subject: `Your application for ${a.vacancy.title}`,
            heading: 'Thank you for applying',
            firstName: firstNameOf(a.fullName),
            paragraphs: [
              `Thank you for your interest in the ${a.vacancy.title} role at ${org.name}.`,
              'After careful consideration, we will not be taking your application further on this occasion. We wish you every success.',
            ],
          },
      'decision',
      { organisationId: auth.organisationId, applicationId: id, vacancyId: a.vacancyId },
    );
  }
  const hired = await prisma.application.count({ where: { vacancyId: a.vacancyId, status: 'hired' } });
  const vacancy = await prisma.vacancy.findUnique({ where: { id: a.vacancyId }, select: { openings: true } });
  return { application: await get(auth, id), openingsFilled: hired >= vacancy.openings };
}

/* ── Hiring Manager decisions ────────────────────────────────────────────── */

const DECISION_LABEL = {
  selected: 'selected for a physical interview',
  hold: 'put on hold',
  not_progressed: 'not progressed',
};

/** Only the vacancy's Hiring Manager decides on its candidates (HR keeps hire and reject). */
/**
 * HR sends a candidate whose outcome is not_progressed (below the pass mark, not yet settled) to the
 * vacancy's Hiring Manager, with a reason. The outcome is human_review until the Hiring Manager
 * overrides it or does not progress the candidate. The Hiring Manager is notified.
 */
export async function refer(auth, id, { reason }) {
  need(auth, 'recruitment.manage');
  const a = await find(auth, id);
  open(a);
  const outcome = outcomeOf(a);
  if (outcome === 'human_review') {
    throw new AppError(
      409,
      'ALREADY_REFERRED',
      'This candidate is already with the Hiring Manager for review',
    );
  }
  if (outcome !== 'not_progressed') {
    throw new AppError(
      409,
      'NOT_BELOW_PASS_MARK',
      'Only a candidate whose outcome is not progressed can be referred',
    );
  }
  if (!a.vacancy.hiringManagerUserId) {
    throw new AppError(
      422,
      'NO_HIRING_MANAGER',
      'The vacancy has no Hiring Manager to refer the candidate to',
    );
  }
  await prisma.application.update({
    where: { id },
    data: {
      referredAt: new Date(),
      referralReason: reason,
      referredById: auth.userId,
      referredByName: await actorName(auth.userId),
    },
  });
  await notify(auth.organisationId, [a.vacancy.hiringManagerUserId], {
    kind: 'hiring_review',
    title: `${a.fullName} (${a.vacancy.title}) needs your review`,
    body: reason,
    link: `/manager/recruitment/${a.vacancy.id}/${a.id}`,
  });
  return { application: await get(auth, id) };
}

function asHiringManager(auth, a) {
  if (a.vacancy.hiringManagerUserId !== auth.userId) {
    throw new AppError(
      403,
      'NOT_HIRING_MANAGER',
      "Only the vacancy's Hiring Manager can decide on its candidates",
    );
  }
}

function readyForDecision(a) {
  open(a);
  const outcome = outcomeOf(a);
  if (outcome === 'pending') {
    throw new AppError(409, 'NOT_READY', 'This candidate has not finished the recruitment stages yet');
  }
  return outcome;
}

async function recordDecision(auth, applicationId, data) {
  await prisma.hiringDecision.create({
    data: { applicationId, byUserId: auth.userId, byName: await actorName(auth.userId), ...data },
  });
}

/** Tells the vacancy's creator (usually HR) what the Hiring Manager decided. */
async function tellVacancyOwner(auth, a, title) {
  await notify(
    auth.organisationId,
    [a.vacancy.createdById].filter((id) => id && id !== auth.userId),
    { kind: 'hiring_decision', title, link: `/recruitment/applications/${a.id}` },
  );
}

/**
 * The Hiring Manager's decision: selected (for a physical interview), hold or not_progressed. Selecting
 * needs a qualified outcome (override it first otherwise). Not progressed rejects the application and
 * expires its open links. The candidate is emailed for selected and not_progressed unless
 * notifyCandidate is false.
 */
export async function hiringDecision(auth, id, { decision, note: text, notifyCandidate }) {
  const a = await find(auth, id);
  asHiringManager(auth, a);
  const outcome = readyForDecision(a);
  if (decision === 'selected' && outcome !== 'qualified') {
    throw new AppError(
      409,
      'NOT_QUALIFIED',
      'Only qualified candidates can be selected. Override the outcome with a reason first.',
    );
  }
  if (decision === 'not_progressed') {
    const done = await prisma.application.updateMany({
      where: { id, status: { in: MOVABLE } },
      data: { status: 'rejected' },
    });
    if (!done.count) throw new AppError(409, 'STATUS_CHANGED', 'The application has changed; reload it');
    await expireLinks(id);
  }
  await recordDecision(auth, id, { decision, note: text });
  await tellVacancyOwner(auth, a, `${a.fullName} was ${DECISION_LABEL[decision]} for ${a.vacancy.title}`);

  if (notifyCandidate && decision !== 'hold') {
    const org = await prisma.organisation.findUnique({
      where: { id: auth.organisationId },
      select: { name: true },
    });
    emailCandidate(
      a.email,
      decision === 'selected'
        ? {
            subject: `Next step: interview for ${a.vacancy.title}`,
            heading: 'Next step: an interview',
            firstName: firstNameOf(a.fullName),
            paragraphs: [
              `Thank you for your application for the ${a.vacancy.title} role at ${org.name}. We would like to invite you to an in-person interview.`,
              'Our recruitment team will contact you to arrange a time.',
            ],
          }
        : {
            subject: `Your application for ${a.vacancy.title}`,
            heading: 'Thank you for applying',
            firstName: firstNameOf(a.fullName),
            paragraphs: [
              `Thank you for your interest in the ${a.vacancy.title} role at ${org.name}.`,
              'After careful consideration, we will not be taking your application further on this occasion. We wish you every success.',
            ],
          },
      'hiring_decision',
      { organisationId: auth.organisationId, applicationId: id, vacancyId: a.vacancyId },
    );
  }
  return { application: await get(auth, id) };
}

/**
 * Changes the threshold-based outcome (qualified or not_progressed) with a reason, which is kept.
 * It changes what the Hiring Manager may decide next, not the application's status.
 */
export async function hiringOverride(auth, id, { to, reason }) {
  const a = await find(auth, id);
  asHiringManager(auth, a);
  const from = readyForDecision(a);
  if (from === to) throw new AppError(409, 'SAME_OUTCOME', 'The candidate already has this outcome');
  await recordDecision(auth, id, { decision: 'override', note: reason, fromOutcome: from, toOutcome: to });
  await tellVacancyOwner(
    auth,
    a,
    `${a.fullName}'s outcome for ${a.vacancy.title} was changed to ${to === 'qualified' ? 'qualified' : 'not progressed'}`,
  );
  return { application: await get(auth, id) };
}

const bumpTo = async (id, status) => {
  const order = STAGES.indexOf(status);
  const earlier = MOVABLE.filter((s) => STAGES.indexOf(s) < order);
  await prisma.application.updateMany({ where: { id, status: { in: earlier } }, data: { status } });
};

/** Emails the candidate a link to take an approved assessment (the vacancy's, unless another is chosen). */
export async function inviteToAssessment(auth, id, { assessmentId, expiresInDays }) {
  need(auth, 'recruitment.manage');
  const a = await find(auth, id);
  open(a);
  const vacancy = await prisma.vacancy.findUnique({
    where: { id: a.vacancyId },
    select: { assessmentId: true },
  });
  const chosen = assessmentId ?? vacancy.assessmentId;
  if (!chosen) throw new AppError(422, 'NO_ASSESSMENT', 'The vacancy has no assessment; choose one');
  const assessment = await prisma.orgAssessment.findFirst({
    where: { id: chosen, organisationId: auth.organisationId },
    select: { id: true, name: true, status: true, version: true, durationMinutes: true },
  });
  if (!assessment || !usable(assessment)) {
    throw new AppError(422, 'ASSESSMENT_NOT_APPROVED', 'Choose an approved recruitment assessment');
  }
  const pending = await prisma.candidateAssessment.findFirst({
    where: { applicationId: id, assessmentId: chosen, submittedAt: null, expiresAt: { gt: new Date() } },
    select: { id: true },
  });
  if (pending)
    throw new AppError(
      409,
      'ALREADY_INVITED',
      'The candidate already has an open link for this assessment; send a new one with resend',
      { candidateAssessmentId: pending.id },
    );
  const { token, tokenHash } = newToken();
  const expiresAt = new Date(Date.now() + expiresInDays * DAY);
  await prisma.candidateAssessment.create({
    // The candidate keeps the latest approved version even if the assessment is revised later.
    data: {
      applicationId: id,
      assessmentId: chosen,
      assessmentVersion: versionToGive(assessment),
      tokenHash,
      expiresAt,
    },
  });
  await bumpTo(id, 'assessment');
  await addNote(auth, id, 'note', `Invited to the assessment "${assessment.name}"`);
  const link = await emailAssessmentLink(auth, a, assessment, token, expiresAt);
  return { application: await get(auth, id), link, expiresAt };
}

/** Emails the candidate their personal assessment link and returns it. */
async function emailAssessmentLink(auth, a, assessment, token, expiresAt) {
  const org = await prisma.organisation.findUnique({
    where: { id: auth.organisationId },
    select: { name: true },
  });
  const link = `${env.APP_URL}/candidate/assessment?token=${token}`;
  emailCandidate(
    a.email,
    {
      subject: `${org.name}: an assessment for ${a.vacancy.title}`,
      heading: 'Your assessment',
      firstName: firstNameOf(a.fullName),
      paragraphs: [
        `Thank you for applying for ${a.vacancy.title} at ${org.name}. The next step is a short assessment.`,
        `It takes about ${assessment.durationMinutes} minutes; the timer starts when you begin. Please complete it by ${expiresAt.toUTCString().slice(0, 16)}.`,
      ],
      button: { label: 'Start the assessment', link },
      footer: 'This link is personal to you; please do not share it.',
    },
    'assessment_invite',
    { organisationId: auth.organisationId, applicationId: a.id, vacancyId: a.vacancyId },
  );
  return link;
}

/**
 * Gives the candidate extra minutes on an assessment they have not submitted, before or while they
 * take it (an adjustment, for example). At most MAX_EXTRA_MINUTES in total; the timer the candidate
 * sees and the late flag both count it. The link's expiry does not change: send a new link for that.
 */
export async function giveExtraTime(auth, id, candidateAssessmentId, { minutes, reason }) {
  need(auth, 'recruitment.manage');
  const a = await find(auth, id);
  open(a);
  const c = await prisma.candidateAssessment.findFirst({
    where: { id: candidateAssessmentId, applicationId: id },
    select: { id: true, submittedAt: true, extraTime: true, assessment: { select: { name: true } } },
  });
  if (!c) throw AppError.notFound('Assessment not found');
  const submitted = () =>
    new AppError(409, 'ALREADY_SUBMITTED', 'The candidate has already submitted this assessment');
  if (c.submittedAt) throw submitted();
  const given = extraMinutesOf(c);
  if (given + minutes > MAX_EXTRA_MINUTES) {
    throw new AppError(
      422,
      'TOO_MUCH_EXTRA_TIME',
      `Extra time cannot be more than ${MAX_EXTRA_MINUTES} minutes in total; ${given} already given`,
      { given, max: MAX_EXTRA_MINUTES },
    );
  }
  const before = Array.isArray(c.extraTime) ? c.extraTime : [];
  const extraTime = [
    ...before,
    {
      minutes,
      reason,
      byId: auth.userId,
      byName: await actorName(auth.userId),
      at: new Date().toISOString(),
    },
  ];
  // Only if nothing changed meanwhile: not submitted, and no one else gave time.
  const { count } = await prisma.candidateAssessment.updateMany({
    where: { id: c.id, submittedAt: null, extraTime: { equals: before } },
    data: { extraTime },
  });
  if (!count) {
    throw new AppError(409, 'CHANGED', 'The assessment changed meanwhile; reload and try again');
  }
  await addNote(
    auth,
    id,
    'note',
    `Gave ${minutes} extra minute${minutes === 1 ? '' : 's'} on "${c.assessment.name}": ${reason}`,
  );
  await logEvent(c.id, 'attempt', 'extra_time', {
    note: `${minutes} minute${minutes === 1 ? '' : 's'}: ${reason}`,
    byId: auth.userId,
    byName: extraTime.at(-1).byName,
  });
  return { application: await get(auth, id) };
}

/**
 * Lets the candidate answer a written interview without the camera the vacancy requires (for example
 * as a reasonable adjustment). Only while it is not submitted; once per interview.
 */
export async function waiveInterviewCamera(auth, id, interviewId, { reason }) {
  need(auth, 'recruitment.manage');
  const a = await find(auth, id);
  open(a);
  if (a.vacancy.camera !== 'required') {
    throw new AppError(422, 'CAMERA_NOT_REQUIRED', 'This vacancy does not require the camera');
  }
  const i = await prisma.candidateInterview.findFirst({
    where: { id: interviewId, applicationId: id },
    select: { id: true, submittedAt: true },
  });
  if (!i) throw AppError.notFound('Interview not found');
  if (i.submittedAt) {
    throw new AppError(409, 'ALREADY_SUBMITTED', 'The candidate has already sent this interview');
  }
  const waived = await prisma.candidateInterviewEvent.findFirst({
    where: { candidateInterviewId: i.id, kind: 'camera', type: 'waived' },
    select: { id: true },
  });
  if (waived)
    throw new AppError(409, 'ALREADY_WAIVED', 'The candidate may already continue without the camera');
  await prisma.candidateInterviewEvent.create({
    data: {
      candidateInterviewId: i.id,
      kind: 'camera',
      type: 'waived',
      note: reason,
      byId: auth.userId,
      byName: await actorName(auth.userId),
    },
  });
  await addNote(auth, id, 'note', `Allowed the written interview without the camera: ${reason}`);
  return { application: await get(auth, id) };
}

/**
 * Lets the candidate take an assessment without the camera the vacancy requires (for example as a
 * reasonable adjustment). Only while it is not submitted; once per attempt.
 */
export async function waiveCamera(auth, id, candidateAssessmentId, { reason }) {
  need(auth, 'recruitment.manage');
  const a = await find(auth, id);
  open(a);
  if (a.vacancy.camera !== 'required') {
    throw new AppError(422, 'CAMERA_NOT_REQUIRED', 'This vacancy does not require the camera');
  }
  const c = await prisma.candidateAssessment.findFirst({
    where: { id: candidateAssessmentId, applicationId: id },
    select: { id: true, submittedAt: true, assessment: { select: { name: true } } },
  });
  if (!c) throw AppError.notFound('Assessment not found');
  if (c.submittedAt) {
    throw new AppError(409, 'ALREADY_SUBMITTED', 'The candidate has already submitted this assessment');
  }
  const waived = await prisma.candidateAssessmentEvent.findFirst({
    where: { candidateAssessmentId: c.id, kind: 'camera', type: 'waived' },
    select: { id: true },
  });
  if (waived)
    throw new AppError(409, 'ALREADY_WAIVED', 'The candidate may already continue without the camera');
  await prisma.candidateAssessmentEvent.create({
    data: {
      candidateAssessmentId: c.id,
      kind: 'camera',
      type: 'waived',
      note: reason,
      byId: auth.userId,
      byName: await actorName(auth.userId),
    },
  });
  await addNote(auth, id, 'note', `Allowed "${c.assessment.name}" without the camera: ${reason}`);
  return { application: await get(auth, id) };
}

/**
 * Emails the candidate a new link to an assessment they have not submitted, open for another
 * `expiresInDays`. Earlier links stop working. The attempt stays as it is: a candidate who already
 * started carries on with their answers, and the time allowed still counts from when they started.
 */
export async function resendAssessment(auth, id, candidateAssessmentId, { expiresInDays }) {
  need(auth, 'recruitment.manage');
  const a = await find(auth, id);
  open(a);
  const c = await prisma.candidateAssessment.findFirst({
    where: { id: candidateAssessmentId, applicationId: id },
    select: { id: true, submittedAt: true, assessment: { select: { name: true, durationMinutes: true } } },
  });
  if (!c) throw AppError.notFound('Assessment not found');
  const submitted = () =>
    new AppError(409, 'ALREADY_SUBMITTED', 'The candidate has already submitted this assessment');
  if (c.submittedAt) throw submitted();
  const { token, tokenHash } = newToken();
  const expiresAt = new Date(Date.now() + expiresInDays * DAY);
  // Only while it is still unsubmitted, so a submission in between is never reopened.
  const { count } = await prisma.candidateAssessment.updateMany({
    where: { id: c.id, submittedAt: null },
    data: { tokenHash, expiresAt },
  });
  if (!count) throw submitted();
  await addNote(auth, id, 'note', `Sent a new link to the assessment "${c.assessment.name}"`);
  await logEvent(c.id, 'attempt', 'resent', { byId: auth.userId, byName: await actorName(auth.userId) });
  const link = await emailAssessmentLink(auth, a, c.assessment, token, expiresAt);
  return { application: await get(auth, id), link, expiresAt };
}

/** Emails the candidate a link to a written interview (1-10 questions answered in their own words). */
export async function inviteToInterview(auth, id, { questions, expiresInDays }) {
  need(auth, 'recruitment.manage');
  const a = await find(auth, id);
  open(a);
  const { token, tokenHash } = newToken();
  const expiresAt = new Date(Date.now() + expiresInDays * DAY);
  await prisma.candidateInterview.create({
    data: {
      applicationId: id,
      tokenHash,
      expiresAt,
      questions: questions.map((text, i) => ({ id: `q${i + 1}`, text })),
    },
  });
  await bumpTo(id, 'interview');
  await addNote(auth, id, 'note', `Invited to a written interview (${questions.length} questions)`);
  const org = await prisma.organisation.findUnique({
    where: { id: auth.organisationId },
    select: { name: true },
  });
  const link = `${env.APP_URL}/candidate/interview?token=${token}`;
  emailCandidate(
    a.email,
    {
      subject: `${org.name}: interview questions for ${a.vacancy.title}`,
      heading: 'Your interview',
      firstName: firstNameOf(a.fullName),
      paragraphs: [
        `We would like to learn more about you for the ${a.vacancy.title} role at ${org.name}.`,
        `Please answer ${questions.length} question${questions.length === 1 ? '' : 's'} by ${expiresAt.toUTCString().slice(0, 16)}.`,
      ],
      button: { label: 'Answer the questions', link },
      footer: 'This link is personal to you; please do not share it.',
    },
    'interview_invite',
    { organisationId: auth.organisationId, applicationId: id, vacancyId: a.vacancyId },
  );
  return { application: await get(auth, id), link, expiresAt };
}

/**
 * A person marks one written answer 0-5 against the question's rubric. Once every written answer
 * is marked, the assessment's score is worked out and set on the application.
 */
export async function markWritten(auth, id, candidateAssessmentId, questionId, { score, comment }) {
  need(auth, 'recruitment.manage');
  await find(auth, id);
  const c = await prisma.candidateAssessment.findFirst({
    where: { id: candidateAssessmentId, applicationId: id },
    select: {
      id: true,
      assessmentId: true,
      assessmentVersion: true,
      submittedAt: true,
      answers: true,
      writtenScores: true,
      correct: true,
      total: true,
    },
  });
  if (!c) throw AppError.notFound('Assessment not found');
  if (!c.submittedAt)
    throw new AppError(409, 'NOT_SUBMITTED', 'The candidate has not submitted this assessment yet');
  const questions = (await asTakenByAttempt([c])).get(c.id).written;
  if (!questions.some((q) => q.id === questionId)) throw AppError.notFound('Written question not found');
  if (!c.answers?.[questionId]) {
    throw new AppError(422, 'NOT_ANSWERED', 'The candidate did not answer this question, so it scores 0');
  }
  const writtenScores = {
    ...c.writtenScores,
    [questionId]: {
      score,
      maxScore: WRITTEN_MAX_SCORE,
      comment,
      scoredById: auth.userId,
      scoredByName: await actorName(auth.userId),
      scoredAt: new Date().toISOString(),
    },
  };
  const marked = { ...c, writtenScores };
  const total = toMark(marked, questions).length
    ? null
    : scoreOf(c.correct ?? 0, writtenScores, c.total ?? 0);
  // Only if nobody else marked meanwhile, so no mark is lost.
  const done = await prisma.candidateAssessment.updateMany({
    where: { id: c.id, writtenScores: { equals: c.writtenScores } },
    data: { writtenScores, score: total },
  });
  if (!done.count)
    throw new AppError(409, 'CHANGED', 'Someone else marked this assessment just now; reload and try again');
  if (total !== null) {
    await prisma.application.update({ where: { id }, data: { assessmentScore: total } });
    await addNote(auth, id, 'note', `Written answers marked: the assessment scores ${total}%`);
  }
  return get(auth, id);
}

/** The interview's questions that were answered and still need a mark. */
const interviewToMark = (i, scores = i.scores ?? {}) =>
  i.questions.filter((q) => String(i.answers?.[q.id] ?? '').trim() && !scores[q.id]);

/** 0-100: each question counts the same, marked out of 5; unanswered questions score 0. */
const interviewScoreOf = (i, scores) =>
  i.questions.length
    ? Math.round(
        (i.questions.reduce((sum, q) => sum + (scores[q.id]?.score ?? 0) / WRITTEN_MAX_SCORE, 0) /
          i.questions.length) *
          100,
      )
    : 0;

function presentInterview(i, passMark) {
  const scores = i.scores ?? {};
  const score = i.score ?? null;
  return {
    id: i.id,
    state: i.submittedAt ? 'submitted' : i.expiresAt <= new Date() ? 'expired' : 'invited',
    invitedAt: i.createdAt,
    expiresAt: i.expiresAt,
    submittedAt: i.submittedAt,
    questions: i.questions.map((q) => {
      const m = scores[q.id];
      return {
        ...q,
        answer: i.answers?.[q.id] ?? null,
        maxScore: WRITTEN_MAX_SCORE,
        mark: m
          ? {
              score: m.score,
              maxScore: m.maxScore,
              comment: m.comment || null,
              scoredById: m.scoredById ?? null,
              scoredByName: m.scoredByName ?? null,
              scoredAt: m.scoredAt,
            }
          : null,
      };
    }),
    // Null until every answer is marked.
    score,
    passed: passedOf(score, passMark),
    awaitingMarking: i.submittedAt ? interviewToMark(i).length : 0,
  };
}

/**
 * Marks one interview answer 0-5. Once every answered question is marked, the interview scores
 * 0-100 (each question counts the same; unanswered ones score 0), against the vacancy's interview
 * pass mark.
 */
export async function markInterviewAnswer(auth, id, interviewId, questionId, { score, comment }) {
  need(auth, 'recruitment.manage');
  await find(auth, id);
  const i = await prisma.candidateInterview.findFirst({
    where: { id: interviewId, applicationId: id },
    select: { id: true, questions: true, answers: true, scores: true, submittedAt: true },
  });
  if (!i) throw AppError.notFound('Interview not found');
  if (!i.submittedAt)
    throw new AppError(409, 'NOT_SUBMITTED', 'The candidate has not submitted this interview yet');
  if (!i.questions.some((q) => q.id === questionId)) throw AppError.notFound('Interview question not found');
  if (!String(i.answers?.[questionId] ?? '').trim()) {
    throw new AppError(422, 'NOT_ANSWERED', 'The candidate did not answer this question, so it scores 0');
  }
  const before = i.scores ?? {};
  const scores = {
    ...before,
    [questionId]: {
      score,
      maxScore: WRITTEN_MAX_SCORE,
      comment,
      scoredById: auth.userId,
      scoredByName: await actorName(auth.userId),
      scoredAt: new Date().toISOString(),
    },
  };
  const total = interviewToMark(i, scores).length ? null : interviewScoreOf(i, scores);
  // Only if nobody else marked meanwhile, so no mark is lost.
  const done = await prisma.candidateInterview.updateMany({
    where: { id: i.id, scores: { equals: before } },
    data: { scores, score: total },
  });
  if (!done.count)
    throw new AppError(409, 'CHANGED', 'Someone else marked this interview just now; reload and try again');
  if (total !== null)
    await addNote(auth, id, 'note', `Interview answers marked: the interview scores ${total}%`);
  return get(auth, id);
}

export const canManage = (auth) => has(auth, 'recruitment.manage');

/** Tells hiring manager and the vacancy's creator about a new application or a finished step. */
export async function tellRecruiters(organisationId, vacancyId, message) {
  const v = await prisma.vacancy.findUnique({
    where: { id: vacancyId },
    select: { hiringManagerUserId: true, createdById: true },
  });
  await notify(organisationId, [v?.hiringManagerUserId, v?.createdById].filter(Boolean), message);
}
