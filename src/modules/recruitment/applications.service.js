import { prisma } from '../../lib/prisma.js';
import { notify } from '../../lib/notify.js';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import { has, need, actorName, newToken, emailCandidate, firstNameOf } from './common.js';
import { canViewAll, STAGES } from './vacancies.service.js';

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
export const isLate = (c, durationMinutes) =>
  Boolean(
    c.startedAt && c.submittedAt && c.submittedAt - c.startedAt > durationMinutes * 60 * 1000 + GRACE_MS,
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
  consentAt: true,
  createdAt: true,
  updatedAt: true,
  vacancy: {
    select: { id: true, title: true, hiringManagerUserId: true, assessment: { select: { passMark: true } } },
  },
};

function presentRow(a) {
  const passMark = a.vacancy.assessment?.passMark;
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

async function find(auth, id) {
  const a = await prisma.application.findFirst({ where: { id, ...visibleWhere(auth) }, select: listSelect });
  if (!a) throw AppError.notFound('Application not found');
  return a;
}

export async function get(auth, id) {
  const a = await find(auth, id);
  const [full, notes, assessments, interviews] = await Promise.all([
    prisma.application.findUnique({ where: { id }, select: { coverLetter: true } }),
    prisma.applicationNote.findMany({ where: { applicationId: id }, orderBy: { createdAt: 'desc' } }),
    prisma.candidateAssessment.findMany({
      where: { applicationId: id },
      include: { assessment: { select: { id: true, name: true, durationMinutes: true, passMark: true } } },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.candidateInterview.findMany({ where: { applicationId: id }, orderBy: { createdAt: 'desc' } }),
  ]);
  return {
    ...presentRow(a),
    coverLetter: full.coverLetter,
    cvFileName: a.cvFileName,
    consentAt: a.consentAt,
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
      passed: c.score === null || c.assessment.passMark === null ? null : c.score >= c.assessment.passMark,
      late: isLate(c, c.assessment.durationMinutes),
    })),
    interviews: interviews.map((i) => ({
      id: i.id,
      state: i.submittedAt ? 'submitted' : i.expiresAt <= new Date() ? 'expired' : 'invited',
      invitedAt: i.createdAt,
      expiresAt: i.expiresAt,
      submittedAt: i.submittedAt,
      questions: i.questions.map((q) => ({ ...q, answer: i.answers?.[q.id] ?? null })),
    })),
  };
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
  // Expire open links, so a rejected candidate can't keep taking the assessment.
  await prisma.candidateAssessment.updateMany({
    where: { applicationId: id, submittedAt: null, expiresAt: { gt: new Date() } },
    data: { expiresAt: new Date() },
  });
  await prisma.candidateInterview.updateMany({
    where: { applicationId: id, submittedAt: null, expiresAt: { gt: new Date() } },
    data: { expiresAt: new Date() },
  });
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
    );
  }
  const hired = await prisma.application.count({ where: { vacancyId: a.vacancyId, status: 'hired' } });
  const vacancy = await prisma.vacancy.findUnique({ where: { id: a.vacancyId }, select: { openings: true } });
  return { application: await get(auth, id), openingsFilled: hired >= vacancy.openings };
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
    select: { id: true, name: true, status: true, durationMinutes: true },
  });
  if (!assessment || assessment.status !== 'approved') {
    throw new AppError(422, 'ASSESSMENT_NOT_APPROVED', 'Choose an approved recruitment assessment');
  }
  const pending = await prisma.candidateAssessment.findFirst({
    where: { applicationId: id, assessmentId: chosen, submittedAt: null, expiresAt: { gt: new Date() } },
    select: { id: true },
  });
  if (pending)
    throw new AppError(409, 'ALREADY_INVITED', 'The candidate already has an open link for this assessment');
  const { token, tokenHash } = newToken();
  const expiresAt = new Date(Date.now() + expiresInDays * DAY);
  await prisma.candidateAssessment.create({
    data: { applicationId: id, assessmentId: chosen, tokenHash, expiresAt },
  });
  await bumpTo(id, 'assessment');
  await addNote(auth, id, 'note', `Invited to the assessment "${assessment.name}"`);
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
  );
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
  );
  return { application: await get(auth, id), link, expiresAt };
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
