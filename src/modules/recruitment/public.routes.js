import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';

import { prisma } from '../../lib/prisma.js';
import { env } from '../../config/env.js';
import { validate } from '../../middleware/validate.js';
import { AppError } from '../../utils/AppError.js';
import { isUniqueViolation } from '../../utils/prismaErrors.js';
import { logoUrlOf } from '../settings/settings.service.js';
import { FEATURE, cvUpload, hashOf, emailCandidate, firstNameOf, day, today, consentFor } from './common.js';
import { tellRecruiters, isLate, GRACE_MS, scoreOf, extraMinutesOf } from './applications.service.js';
import {
  addCandidateEvent,
  CANDIDATE_ATTEMPT_EVENTS,
  CANDIDATE_CAMERA_EVENTS,
  logEvent,
} from './assessmentEvents.js';
import {
  addInterviewEvent,
  CANDIDATE_INTERVIEW_EVENTS,
  INTERVIEW_REQUESTS,
  logInterviewEvent,
} from './interviewEvents.js';
import { WRITTEN, AI_ROLEPLAY } from '../../lib/assessmentOptions.js';
import { asGiven } from './assessmentVersions.js';
import * as cvBank from './cvBank.service.js';

// Public candidate pages (no sign-in): the careers page and applying, and the token links in
// candidate emails (assessment, written interview, removing CV bank details).
export const publicRecruitmentRouter = Router();

const limiter = (limit) =>
  rateLimit({
    windowMs: 60 * 1000,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: () => env.isTest,
    handler: (_req, _res, next) =>
      next(new AppError(429, 'TOO_MANY_REQUESTS', 'Too many requests. Try again in a minute.')),
  });
const reads = limiter(120);
const applies = limiter(10); // applications: 10 a minute per IP
const writes = limiter(30); // candidate links
const logs = limiter(120); // the candidate page's event and camera log

const slugParams = z.object({ slug: z.string().trim().toLowerCase().min(1).max(60) });
const vacancyParams = slugParams.extend({ id: z.uuid({ error: 'Vacancy not found' }) });
const tokenParams = z.object({ token: z.string().min(20).max(200) });

/** An active organisation with recruitment switched on. */
async function careersOrg(slug) {
  const org = await prisma.organisation.findUnique({
    where: { slug },
    select: {
      id: true,
      slug: true,
      name: true,
      status: true,
      features: true,
      logoMimeType: true,
      updatedAt: true,
      primaryColour: true,
      accentColour: true,
    },
  });
  if (!org || org.status !== 'ACTIVE' || !org.features.includes(FEATURE)) {
    throw new AppError(404, 'NOT_FOUND', 'No careers page here');
  }
  return org;
}

const openWhere = (organisationId) => ({
  organisationId,
  status: 'published',
  OR: [{ closingDate: null }, { closingDate: { gte: new Date(`${today()}T00:00:00Z`) } }],
});

const publicVacancy = (v, full, organisationName) => ({
  id: v.id,
  title: v.title,
  location: v.location,
  employmentType: v.employmentType,
  workplace: v.workplace,
  salary: v.salaryMin || v.salaryMax ? { min: v.salaryMin, max: v.salaryMax, currency: v.currency } : null,
  closingDate: day(v.closingDate),
  department: v.department?.name ?? null,
  publishedAt: v.publishedAt,
  ...(full && {
    description: v.description,
    hasAssessment: Boolean(v.assessmentId),
    hasInterview: v.interviewEnabled,
    // off, optional or required: whether the candidate will be asked to keep their camera on.
    camera: v.camera,
    // What the candidate agrees to by applying.
    consentText: consentFor(v, organisationName),
  }),
});

// GET /public/careers/:slug -> { organisation: { name, logoUrl, primaryColour, accentColour }, vacancies }
publicRecruitmentRouter.get('/careers/:slug', reads, validate({ params: slugParams }), async (req, res) => {
  const org = await careersOrg(req.validated.params.slug);
  const vacancies = await prisma.vacancy.findMany({
    where: openWhere(org.id),
    include: { department: { select: { name: true } } },
    orderBy: { publishedAt: 'desc' },
  });
  res.json({
    organisation: {
      name: org.name,
      logoUrl: logoUrlOf(org),
      primaryColour: org.primaryColour,
      accentColour: org.accentColour,
    },
    vacancies: vacancies.map((v) => publicVacancy(v)),
  });
});

// GET /public/careers/:slug/vacancies/:id -> { organisation, vacancy }
publicRecruitmentRouter.get(
  '/careers/:slug/vacancies/:id',
  reads,
  validate({ params: vacancyParams }),
  async (req, res) => {
    const org = await careersOrg(req.validated.params.slug);
    const v = await prisma.vacancy.findFirst({
      where: { id: req.validated.params.id, ...openWhere(org.id) },
      include: { department: { select: { name: true } } },
    });
    if (!v) throw new AppError(404, 'NOT_FOUND', 'This vacancy is closed or does not exist');
    res.json({
      organisation: {
        name: org.name,
        logoUrl: logoUrlOf(org),
        primaryColour: org.primaryColour,
        accentColour: org.accentColour,
      },
      vacancy: publicVacancy(v, true, org.name),
    });
  },
);

const yes = z.preprocess((v) => v === true || v === 'true', z.boolean());
const applySchema = z.object({
  fullName: z.string().trim().min(2, 'Enter your full name').max(150),
  email: z.email({ error: 'Enter a valid email address' }).trim().toLowerCase().max(254),
  phone: z.string().trim().max(40).optional(),
  coverLetter: z.string().trim().max(10000).default(''),
  consent: yes.refine((v) => v, 'Agree to your data being used for this application'),
  keepOnFile: yes.default(false),
});

// POST /public/careers/:slug/vacancies/:id/apply  (multipart: fullName, email, phone?, coverLetter?,
//   consent=true, keepOnFile?, cv: PDF or Word up to 5 MB) -> 201 { applicationId }
publicRecruitmentRouter.post(
  '/careers/:slug/vacancies/:id/apply',
  applies,
  cvUpload,
  validate({ params: vacancyParams, body: applySchema }),
  async (req, res) => {
    const org = await careersOrg(req.validated.params.slug);
    const v = await prisma.vacancy.findFirst({
      where: { id: req.validated.params.id, ...openWhere(org.id) },
      select: { id: true, title: true, consentText: true },
    });
    if (!v) throw new AppError(404, 'NOT_FOUND', 'This vacancy is closed or does not exist');
    if (!req.file) throw AppError.badRequest('Attach your CV');
    const { keepOnFile, consent: _consent, ...data } = req.body;
    const bankEntry = await prisma.cvBankEntry.findUnique({
      where: { organisationId_email: { organisationId: org.id, email: data.email } },
      select: { id: true },
    });
    let application;
    try {
      application = await prisma.application.create({
        data: {
          ...data,
          organisationId: org.id,
          vacancyId: v.id,
          consentAt: new Date(),
          consentText: consentFor(v, org.name),
          cv: req.file.buffer,
          cvFileName: req.file.originalname.slice(0, 200),
          cvMimeType: req.file.mimetype,
          cvBankEntryId: bankEntry?.id ?? null,
        },
        select: { id: true },
      });
    } catch (err) {
      if (isUniqueViolation(err))
        throw new AppError(409, 'ALREADY_APPLIED', 'You have already applied for this role');
      throw err;
    }
    if (keepOnFile) {
      await cvBank.keep(org.id, { ...data, cv: req.file, source: 'application', sourceVacancyId: v.id });
    }
    emailCandidate(
      data.email,
      {
        subject: `${org.name}: we received your application`,
        heading: 'Application received',
        firstName: firstNameOf(data.fullName),
        paragraphs: [
          `Thank you for applying for ${v.title} at ${org.name}. We will be in touch about the next steps.`,
        ],
      },
      'application_received',
      { organisationId: org.id, applicationId: application.id, vacancyId: v.id },
    );
    await tellRecruiters(org.id, v.id, {
      kind: 'application_received',
      title: `New application for ${v.title} from ${data.fullName}`,
      link: `/recruitment/applications/${application.id}`,
    });
    res.status(201).json({ applicationId: application.id, keptOnFile: keepOnFile });
  },
);

// --- Candidate assessment ------------------------------------------------------------------------

async function candidateAssessment(token) {
  const c = await prisma.candidateAssessment.findUnique({
    where: { tokenHash: hashOf(token) },
    include: {
      assessment: { select: { id: true, name: true, purpose: true, durationMinutes: true } },
      // HR's camera waiver, if any.
      events: { where: { kind: 'camera', type: 'waived' }, select: { id: true }, take: 1 },
      application: {
        select: {
          id: true,
          fullName: true,
          organisationId: true,
          vacancyId: true,
          status: true,
          vacancy: { select: { title: true, camera: true, organisation: { select: { name: true } } } },
        },
      },
    },
  });
  if (!c) throw new AppError(404, 'NOT_FOUND', 'This link is not valid');
  if (!c.assessmentVersion) return c;
  // The version the candidate was given, even if the assessment has been revised since.
  const given = await asGiven(c.assessmentId, c.assessmentVersion);
  return {
    ...c,
    assessment: {
      ...c.assessment,
      name: given.name,
      purpose: given.purpose,
      durationMinutes: given.durationMinutes,
    },
  };
}

// The time allowed counts any extra minutes HR gave.
const minutesAllowed = (c) => c.assessment.durationMinutes + extraMinutesOf(c);
const endsAtOf = (c) =>
  c.startedAt ? new Date(c.startedAt.getTime() + minutesAllowed(c) * 60 * 1000) : null;
const stateOf = (c) =>
  c.submittedAt
    ? 'submitted'
    : c.expiresAt <= new Date()
      ? 'expired'
      : c.startedAt
        ? 'in_progress'
        : 'not_started';

async function candidateQuestions(c) {
  const { questions } = await asGiven(c.assessmentId, c.assessmentVersion);
  // The correct answer is never sent to the candidate.
  return questions.map((q, i) => ({
    id: q.id,
    number: i + 1,
    title: q.title,
    text: q.text,
    responseType: q.responseType,
    options: q.options.map((o) => ({ id: o.id, text: o.text })),
    // An AI role-play opens this scenario in the AI service (BE-082).
    ...(q.responseType === AI_ROLEPLAY && { scenarioId: q.scenarioId ?? null }),
  }));
}

function assessmentView(c, questions) {
  return {
    organisation: c.application.vacancy.organisation.name,
    vacancy: c.application.vacancy.title,
    camera: c.application.vacancy.camera,
    // HR allowed this candidate to continue without the camera.
    cameraWaived: Boolean(c.events?.length),
    candidate: firstNameOf(c.application.fullName),
    assessment: {
      name: c.assessment.name,
      purpose: c.assessment.purpose,
      durationMinutes: c.assessment.durationMinutes,
    },
    // Extra minutes HR gave on top of durationMinutes; endsAt includes them.
    extraMinutes: extraMinutesOf(c),
    state: stateOf(c),
    expiresAt: c.expiresAt,
    startedAt: c.startedAt,
    endsAt: endsAtOf(c),
    ...(questions && { questions }),
  };
}

// GET /public/assessments/:token -> { organisation, vacancy, assessment, state, expiresAt, startedAt, endsAt, questions? }
publicRecruitmentRouter.get(
  '/assessments/:token',
  reads,
  validate({ params: tokenParams }),
  async (req, res) => {
    const c = await candidateAssessment(req.validated.params.token);
    const showQuestions = stateOf(c) === 'in_progress';
    res.json(assessmentView(c, showQuestions ? await candidateQuestions(c) : undefined));
  },
);

// POST /public/assessments/:token/start -> the questions; the timer starts now
publicRecruitmentRouter.post(
  '/assessments/:token/start',
  writes,
  validate({ params: tokenParams }),
  async (req, res) => {
    const c = await candidateAssessment(req.validated.params.token);
    const state = stateOf(c);
    if (state === 'submitted')
      throw new AppError(409, 'ALREADY_SUBMITTED', 'You have already completed this assessment');
    if (state === 'expired') throw new AppError(410, 'LINK_EXPIRED', 'This link has expired');
    if (!c.startedAt) {
      const { count } = await prisma.candidateAssessment.updateMany({
        where: { id: c.id, startedAt: null },
        data: { startedAt: new Date() },
      });
      await logEvent(c.id, 'attempt', count ? 'started' : 'resumed');
    } else {
      await logEvent(c.id, 'attempt', 'resumed');
    }
    const fresh = await candidateAssessment(req.validated.params.token);
    res.json(assessmentView(fresh, await candidateQuestions(c)));
  },
);

// The chosen option's id, or the answer's text for a written question.
const answersSchema = z.object({ answers: z.record(z.uuid(), z.string().trim().max(10000)).default({}) });

// POST /public/assessments/:token/submit { answers: { [questionId]: optionId or written text } } -> { submitted: true }
// With written answers, the score waits until a person has marked them.
publicRecruitmentRouter.post(
  '/assessments/:token/submit',
  writes,
  validate({ params: tokenParams, body: answersSchema }),
  async (req, res) => {
    const c = await candidateAssessment(req.validated.params.token);
    if (c.submittedAt)
      throw new AppError(409, 'ALREADY_SUBMITTED', 'You have already completed this assessment');
    if (!c.startedAt) throw new AppError(409, 'NOT_STARTED', 'Start the assessment first');
    // Expired links still accept answers within the timer (plus grace) of a started attempt.
    if (c.expiresAt <= new Date() && Date.now() > endsAtOf(c).getTime() + GRACE_MS) {
      throw new AppError(410, 'LINK_EXPIRED', 'This link has expired');
    }
    const { questions } = await asGiven(c.assessmentId, c.assessmentVersion);
    const answers = {};
    let correct = 0;
    let toMark = 0;
    for (const q of questions) {
      // A role-play's answer is the transcript the AI service sent (BE-062), not the candidate's.
      const given = q.responseType === AI_ROLEPLAY ? c.answers?.[q.id] : req.body.answers[q.id];
      if (!given) continue;
      answers[q.id] = given;
      if (q.responseType === WRITTEN || q.responseType === AI_ROLEPLAY) {
        toMark += 1;
        continue;
      }
      const option = q.options.find((o) => o.id === given);
      if (!option) throw AppError.badRequest('One of the answers is not an option of its question');
      if (option.isCorrect) correct += 1;
    }
    const total = questions.length;
    // Unanswered written questions score 0; answered ones wait for a person to mark them.
    const score = toMark ? null : scoreOf(correct, {}, total);
    const done = await prisma.candidateAssessment.updateMany({
      where: { id: c.id, submittedAt: null },
      data: { submittedAt: new Date(), answers, correct, total, score },
    });
    if (!done.count)
      throw new AppError(409, 'ALREADY_SUBMITTED', 'You have already completed this assessment');
    if (score !== null) {
      await prisma.application.update({ where: { id: c.application.id }, data: { assessmentScore: score } });
    }
    await logEvent(c.id, 'attempt', 'submitted');
    const late = isLate(
      { startedAt: c.startedAt, submittedAt: new Date(), extraTime: c.extraTime },
      c.assessment.durationMinutes,
    );
    const result =
      score === null ? `${toMark} written answer${toMark === 1 ? '' : 's'} to mark` : `${score}%`;
    await tellRecruiters(c.application.organisationId, c.application.vacancyId, {
      kind: 'candidate_assessment_completed',
      title: `${c.application.fullName} completed "${c.assessment.name}": ${result}${late ? ' (late)' : ''}`,
      link: `/recruitment/applications/${c.application.id}`,
    });
    res.json({ submitted: true });
  },
);

const eventBody = (types) => z.object({ type: z.enum(types), note: z.string().trim().max(500).optional() });

/** The candidate's attempt, if it still takes events: not submitted, and started or still open. */
async function loggingAttempt(token) {
  const c = await candidateAssessment(token);
  if (c.submittedAt)
    throw new AppError(409, 'ALREADY_SUBMITTED', 'You have already completed this assessment');
  if (!c.startedAt && c.expiresAt <= new Date())
    throw new AppError(410, 'LINK_EXPIRED', 'This link has expired');
  return c;
}

// POST /public/assessments/:token/events { type: opened|autosaved|support_requested|time_expired, note? } -> 204
// What the candidate's page reports for HR; BCMS records started, resumed and submitted itself.
publicRecruitmentRouter.post(
  '/assessments/:token/events',
  logs,
  validate({ params: tokenParams, body: eventBody(CANDIDATE_ATTEMPT_EVENTS) }),
  async (req, res) => {
    const c = await loggingAttempt(req.validated.params.token);
    await addCandidateEvent(c.id, 'attempt', req.body.type, req.body.note);
    res.status(204).end();
  },
);

// POST /public/assessments/:token/camera { type: agreed|on|off|alternative_requested, note? } -> 204
// The camera log: times only, never images, and never scored. 422 CAMERA_OFF when the vacancy does not use it.
publicRecruitmentRouter.post(
  '/assessments/:token/camera',
  logs,
  validate({ params: tokenParams, body: eventBody(CANDIDATE_CAMERA_EVENTS) }),
  async (req, res) => {
    const c = await loggingAttempt(req.validated.params.token);
    if (c.application.vacancy.camera === 'off') {
      throw new AppError(422, 'CAMERA_OFF', 'This assessment does not use the camera');
    }
    await addCandidateEvent(c.id, 'camera', req.body.type, req.body.note);
    res.status(204).end();
  },
);

// --- Candidate written interview ------------------------------------------------------------------

async function candidateInterview(token) {
  const i = await prisma.candidateInterview.findUnique({
    where: { tokenHash: hashOf(token) },
    include: {
      // HR's camera waiver, if any.
      events: { where: { kind: 'camera', type: 'waived' }, select: { id: true }, take: 1 },
      application: {
        select: {
          id: true,
          fullName: true,
          organisationId: true,
          vacancyId: true,
          vacancy: { select: { title: true, camera: true, organisation: { select: { name: true } } } },
        },
      },
    },
  });
  if (!i) throw new AppError(404, 'NOT_FOUND', 'This link is not valid');
  return i;
}

// GET /public/interviews/:token -> { organisation, vacancy, camera, cameraWaived, candidate, state, expiresAt, questions }
publicRecruitmentRouter.get(
  '/interviews/:token',
  reads,
  validate({ params: tokenParams }),
  async (req, res) => {
    const i = await candidateInterview(req.validated.params.token);
    res.json({
      organisation: i.application.vacancy.organisation.name,
      vacancy: i.application.vacancy.title,
      camera: i.application.vacancy.camera,
      // HR let this candidate take part without the camera the vacancy requires.
      cameraWaived: Boolean(i.events?.length),
      candidate: firstNameOf(i.application.fullName),
      state: i.submittedAt ? 'submitted' : i.expiresAt <= new Date() ? 'expired' : 'open',
      expiresAt: i.expiresAt,
      questions: i.questions,
    });
  },
);

const interviewAnswers = z.object({
  consent: yes.refine((v) => v, 'Agree to your answers being shared with the hiring team'),
  answers: z.record(z.string().max(10), z.string().trim().max(10000)),
});

// POST /public/interviews/:token/submit { consent: true, answers: { q1: "...", ... } } -> { submitted: true }
publicRecruitmentRouter.post(
  '/interviews/:token/submit',
  writes,
  validate({ params: tokenParams, body: interviewAnswers }),
  async (req, res) => {
    const i = await candidateInterview(req.validated.params.token);
    if (i.submittedAt) throw new AppError(409, 'ALREADY_SUBMITTED', 'You have already sent your answers');
    if (i.expiresAt <= new Date()) throw new AppError(410, 'LINK_EXPIRED', 'This link has expired');
    const missing = i.questions.filter((q) => !req.body.answers[q.id]?.trim()).map((q) => q.id);
    if (missing.length)
      throw new AppError(422, 'ANSWERS_MISSING', 'Answer every question', { questions: missing });
    const answers = Object.fromEntries(i.questions.map((q) => [q.id, req.body.answers[q.id]]));
    const done = await prisma.candidateInterview.updateMany({
      where: { id: i.id, submittedAt: null },
      data: { answers, consentAt: new Date(), submittedAt: new Date() },
    });
    if (!done.count) throw new AppError(409, 'ALREADY_SUBMITTED', 'You have already sent your answers');
    await logInterviewEvent(i.id, 'attempt', 'submitted');
    await tellRecruiters(i.application.organisationId, i.application.vacancyId, {
      kind: 'candidate_interview_completed',
      title: `${i.application.fullName} answered the interview questions`,
      link: `/recruitment/applications/${i.application.id}`,
    });
    res.json({ submitted: true });
  },
);

/** The candidate's interview, if it still takes events: not submitted and not expired. */
async function loggingInterview(token) {
  const i = await candidateInterview(token);
  if (i.submittedAt) throw new AppError(409, 'ALREADY_SUBMITTED', 'You have already sent your answers');
  if (i.expiresAt <= new Date()) throw new AppError(410, 'LINK_EXPIRED', 'This link has expired');
  return i;
}

/** Tells the hiring team about a candidate's request, with their message. */
async function tellAboutRequest(i, type, note) {
  const what = INTERVIEW_REQUESTS[type];
  if (!what) return;
  await tellRecruiters(i.application.organisationId, i.application.vacancyId, {
    kind: 'candidate_interview_request',
    title: `${i.application.fullName} ${what} the interview for ${i.application.vacancy.title}`,
    body: note || null,
    link: `/recruitment/applications/${i.application.id}`,
  });
}

// POST /public/interviews/:token/events { type: opened|technical_issue|reschedule_requested|consent_declined, note? } -> 204
// What the candidate's interview page reports for HR; requests are also sent to the hiring team.
publicRecruitmentRouter.post(
  '/interviews/:token/events',
  logs,
  validate({ params: tokenParams, body: eventBody(CANDIDATE_INTERVIEW_EVENTS) }),
  async (req, res) => {
    const i = await loggingInterview(req.validated.params.token);
    await addInterviewEvent(i.id, 'attempt', req.body.type, req.body.note);
    await tellAboutRequest(i, req.body.type, req.body.note);
    res.status(204).end();
  },
);

// POST /public/interviews/:token/camera { type: agreed|on|off|alternative_requested, note? } -> 204
// The interview's camera log: times only, never images, and never scored. 422 CAMERA_OFF when the
// vacancy does not use the camera.
publicRecruitmentRouter.post(
  '/interviews/:token/camera',
  logs,
  validate({ params: tokenParams, body: eventBody(CANDIDATE_CAMERA_EVENTS) }),
  async (req, res) => {
    const i = await loggingInterview(req.validated.params.token);
    if (i.application.vacancy.camera === 'off') {
      throw new AppError(422, 'CAMERA_OFF', 'This interview does not use the camera');
    }
    await addInterviewEvent(i.id, 'camera', req.body.type, req.body.note);
    await tellAboutRequest(i, req.body.type, req.body.note);
    res.status(204).end();
  },
);

// POST /public/cv-bank/withdraw { token } -> 204  (the "remove my details" link in CV bank emails)
publicRecruitmentRouter.post(
  '/cv-bank/withdraw',
  writes,
  validate({ body: z.object({ token: z.string().min(20).max(200) }) }),
  async (req, res) => {
    await cvBank.withdraw(req.body.token);
    res.status(204).end();
  },
);
