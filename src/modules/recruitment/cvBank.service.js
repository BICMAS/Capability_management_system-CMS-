import { prisma } from '../../lib/prisma.js';
import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import { AppError } from '../../utils/AppError.js';
import {
  need,
  has,
  newToken,
  hashOf,
  emailCandidate,
  emailsWhere,
  firstNameOf,
  day,
  today,
  actorName,
} from './common.js';
import { publicUrlOf } from './vacancies.service.js';

const DAY = 24 * 60 * 60 * 1000;
const monthsFromNow = (months) => {
  const d = new Date();
  d.setUTCMonth(d.getUTCMonth() + months);
  return d;
};

export const canView = (auth) => has(auth, 'recruitment.view') || has(auth, 'recruitment.manage');

const select = {
  id: true,
  fullName: true,
  email: true,
  phone: true,
  skills: true,
  notes: true,
  cvFileName: true,
  source: true,
  sourceVacancyId: true,
  consentAt: true,
  consentUntil: true,
  lastInvitedAt: true,
  createdAt: true,
  updatedAt: true,
  fitChecks: {
    select: {
      result: true,
      roleTitle: true,
      analysedAt: true,
      analysedById: true,
      analysedByName: true,
      vacancy: { select: { id: true, title: true } },
    },
    orderBy: { analysedAt: 'desc' },
  },
};

const present = ({ fitChecks, ...e }) => ({
  ...e,
  // How well the CV fits each vacancy it was checked against, newest first.
  fitChecks: (fitChecks ?? []).map((f) => ({
    vacancy: f.vacancy,
    result: f.result,
    roleTitle: f.roleTitle,
    analysedAt: f.analysedAt,
    analysedBy: { id: f.analysedById, name: f.analysedByName },
  })),
  hasCv: Boolean(e.cvFileName),
  daysLeft: Math.max(Math.ceil((e.consentUntil - Date.now()) / DAY), 0),
});

const withdrawLink = (token) => `${env.APP_URL}/candidate/cv-bank/withdraw?token=${token}`;

function keptOnFileEmail(organisationId, entry, orgName, token) {
  emailCandidate(
    entry.email,
    {
      subject: `${orgName} has kept your CV on file`,
      heading: 'Your details are on file',
      firstName: firstNameOf(entry.fullName),
      paragraphs: [
        `As you agreed, ${orgName} will keep your CV and contact details so we can tell you about suitable roles.`,
        `We will delete them automatically on ${entry.consentUntil.toUTCString().slice(0, 16)}. You can ask us to delete them sooner at any time.`,
      ],
      button: { label: 'Remove my details', link: withdrawLink(token) },
    },
    'cv_bank_added',
    { organisationId, cvBankEntryId: entry.id },
  );
}

/**
 * Adds or refreshes a candidate in the CV bank (they ticked "keep me on file" when applying, or a
 * recruiter confirms the candidate agreed). Consent runs for `months` from now.
 */
export async function keep(
  organisationId,
  { fullName, email, phone, skills, notes, cv, source, sourceVacancyId, createdById, months },
) {
  const { token, tokenHash } = newToken();
  const consentAt = new Date();
  const consentUntil = monthsFromNow(months ?? env.CV_BANK_MONTHS);
  const data = {
    fullName,
    phone: phone ?? null,
    ...(skills && { skills }),
    ...(notes !== undefined && { notes }),
    ...(cv && { cv: cv.buffer, cvFileName: cv.originalname.slice(0, 200), cvMimeType: cv.mimetype }),
    source,
    sourceVacancyId: sourceVacancyId ?? null,
    consentAt,
    consentUntil,
    withdrawTokenHash: tokenHash,
  };
  const entry = await prisma.cvBankEntry.upsert({
    where: { organisationId_email: { organisationId, email } },
    create: { organisationId, email, createdById: createdById ?? null, ...data },
    update: data,
    select,
  });
  const org = await prisma.organisation.findUnique({ where: { id: organisationId }, select: { name: true } });
  keptOnFileEmail(organisationId, entry, org.name, token);
  return entry;
}

export async function list(auth, { search, skill, expiringWithinDays, page, pageSize }) {
  const where = {
    organisationId: auth.organisationId,
    consentUntil: {
      gt: new Date(),
      ...(expiringWithinDays && { lte: new Date(Date.now() + expiringWithinDays * DAY) }),
    },
    ...(skill && { skills: { has: skill } }),
    ...(search && {
      OR: [
        { fullName: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
        { notes: { contains: search, mode: 'insensitive' } },
      ],
    }),
  };
  const [total, rows] = await Promise.all([
    prisma.cvBankEntry.count({ where }),
    prisma.cvBankEntry.findMany({
      where,
      select,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);
  return {
    entries: rows.map(present),
    pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) },
  };
}

async function find(auth, id) {
  const e = await prisma.cvBankEntry.findFirst({
    where: { id, organisationId: auth.organisationId, consentUntil: { gt: new Date() } },
    select,
  });
  if (!e) throw AppError.notFound('Candidate not found in the CV bank');
  return e;
}

export async function get(auth, id) {
  return present(await find(auth, id));
}

/** Keeps the latest fit check of the candidate's CV against one of the organisation's vacancies. */
export async function saveFitCheck(auth, id, vacancyId, { result, roleTitle }) {
  need(auth, 'recruitment.manage');
  await find(auth, id);
  const vacancy = await prisma.vacancy.findFirst({
    where: { id: vacancyId, organisationId: auth.organisationId },
    select: { id: true },
  });
  if (!vacancy) throw AppError.notFound('Vacancy not found');
  const analysed = {
    result,
    roleTitle,
    analysedById: auth.userId,
    analysedByName: await actorName(auth.userId),
    analysedAt: new Date(),
  };
  await prisma.cvBankFitCheck.upsert({
    where: { cvBankEntryId_vacancyId: { cvBankEntryId: id, vacancyId } },
    create: { cvBankEntryId: id, vacancyId, ...analysed },
    update: analysed,
  });
  return get(auth, id);
}

/** The emails sent to the person while on file (kept on file, invitations), newest first. */
export async function emails(auth, id) {
  await find(auth, id);
  return emailsWhere({ cvBankEntryId: id });
}

export async function cv(auth, id) {
  await find(auth, id);
  const e = await prisma.cvBankEntry.findUnique({
    where: { id },
    select: { cv: true, cvFileName: true, cvMimeType: true },
  });
  if (!e.cv) throw AppError.notFound('No CV on file');
  return { data: Buffer.from(e.cv), fileName: e.cvFileName, mimeType: e.cvMimeType };
}

export async function add(auth, { consentMonths, ...data }, file) {
  need(auth, 'recruitment.manage');
  const existing = await prisma.cvBankEntry.findUnique({
    where: { organisationId_email: { organisationId: auth.organisationId, email: data.email } },
    select: { id: true, consentUntil: true },
  });
  if (existing && existing.consentUntil > new Date()) {
    throw new AppError(409, 'ALREADY_ON_FILE', 'This candidate is already in the CV bank', {
      id: existing.id,
    });
  }
  return present(
    await keep(auth.organisationId, {
      ...data,
      cv: file,
      source: 'manual',
      createdById: auth.userId,
      months: consentMonths,
    }),
  );
}

export async function update(auth, id, data) {
  need(auth, 'recruitment.manage');
  await find(auth, id);
  return present(await prisma.cvBankEntry.update({ where: { id }, data, select }));
}

/** Deletes the candidate's details and CV permanently. */
export async function remove(auth, id) {
  need(auth, 'recruitment.manage');
  await find(auth, id);
  await prisma.cvBankEntry.delete({ where: { id } });
}

/** Emails the candidate a link to a published vacancy. */
export async function invite(auth, id, { vacancyId, message }) {
  need(auth, 'recruitment.manage');
  const e = await find(auth, id);
  const v = await prisma.vacancy.findFirst({
    where: { id: vacancyId, organisationId: auth.organisationId },
    select: {
      id: true,
      title: true,
      status: true,
      closingDate: true,
      organisation: { select: { slug: true, name: true } },
    },
  });
  if (!v || v.status !== 'published' || (v.closingDate && day(v.closingDate) < today())) {
    throw new AppError(422, 'VACANCY_NOT_OPEN', 'Choose a vacancy that is open for applications');
  }
  const already = await prisma.application.findUnique({
    where: { vacancyId_email: { vacancyId, email: e.email } },
    select: { id: true },
  });
  if (already)
    throw new AppError(409, 'ALREADY_APPLIED', 'This candidate has already applied for that vacancy');
  emailCandidate(
    e.email,
    {
      subject: `${v.organisation.name}: a role you may be interested in`,
      heading: v.title,
      firstName: firstNameOf(e.fullName),
      paragraphs: [
        `You asked ${v.organisation.name} to keep your details on file, and we think you would be a good fit for ${v.title}.`,
        ...(message ? [message] : []),
      ],
      button: { label: 'View the role and apply', link: publicUrlOf(v.organisation.slug, v.id) },
    },
    'cv_bank_invite',
    { organisationId: auth.organisationId, cvBankEntryId: id, vacancyId },
  );
  return present(
    await prisma.cvBankEntry.update({ where: { id }, data: { lastInvitedAt: new Date() }, select }),
  );
}

/** The candidate's own "remove my details" link. */
export async function withdraw(token) {
  const done = await prisma.cvBankEntry.deleteMany({ where: { withdrawTokenHash: hashOf(token) } });
  if (!done.count) throw new AppError(404, 'NOT_FOUND', 'These details have already been removed');
}

/** Deletes entries whose consent has run out. Runs hourly (see startCvBankPurge). */
export async function purgeExpired() {
  const done = await prisma.cvBankEntry.deleteMany({ where: { consentUntil: { lte: new Date() } } });
  if (done.count) logger.info({ deleted: done.count }, 'Deleted CV bank entries whose consent expired');
  return done.count;
}

let timer;
export function startCvBankPurge() {
  const run = () => purgeExpired().catch((err) => logger.error({ err }, 'CV bank purge failed'));
  run();
  timer = setInterval(run, 60 * 60 * 1000);
  timer.unref();
}
export const stopCvBankPurge = () => clearInterval(timer);
