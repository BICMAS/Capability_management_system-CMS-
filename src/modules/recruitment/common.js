import { createHash, randomBytes } from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';

import { prisma } from '../../lib/prisma.js';
import { sendMail } from '../../lib/mailer.js';
import { simpleEmail } from '../../lib/emailTemplates.js';
import { logger } from '../../lib/logger.js';
import { authenticate, requireFeature } from '../../middleware/auth.js';
import { AppError } from '../../utils/AppError.js';

export const FEATURE = 'talent_assessment';

/** What candidates agree to when a vacancy has no wording of its own. */
export const DEFAULT_CONSENT =
  'I agree that {organisation} may process my application, CV and assessment responses to assess my suitability for this vacancy, including with AI-assisted tools reviewed by people. My data is kept for 12 months after the vacancy closes and then deleted. I can ask for a copy or deletion at any time.';

/** The consent wording candidates see for a vacancy, with the organisation's name filled in. */
export const consentFor = (vacancy, organisationName) =>
  (vacancy.consentText || DEFAULT_CONSENT).replaceAll('{organisation}', organisationName);

/** A CV analysis from the AI service (talent.analyze_cv), kept as it came, up to 200 KB. */
export const cvAnalysisSchema = z.object({
  result: z
    .record(z.string(), z.unknown(), { error: 'result must be the analysis object' })
    .refine((r) => JSON.stringify(r).length <= 200_000, 'The analysis is too large'),
  roleTitle: z.string().trim().min(1, 'Name the role the CV was compared with').max(200),
});

/** An organisation router with the Talent Assessment feature. */
export function recruitmentRouter() {
  const r = Router();
  r.use(authenticate, (req, _res, next) => next(req.auth.organisationId ? undefined : AppError.forbidden()));
  r.use(requireFeature(FEATURE));
  return r;
}

export const has = (auth, permission) => auth.permissions.includes(permission);

export function need(auth, permission) {
  if (!has(auth, permission)) throw AppError.forbidden();
}

export const newToken = () => {
  const token = randomBytes(32).toString('base64url');
  return { token, tokenHash: hashOf(token) };
};
export const hashOf = (token) => createHash('sha256').update(String(token)).digest('hex');

export const day = (d) => (d ? d.toISOString().slice(0, 10) : null);
export const today = () => new Date().toISOString().slice(0, 10);
export const toDate = (s) => (s ? new Date(`${s}T00:00:00Z`) : s);

export async function actorName(userId) {
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: { firstName: true, lastName: true },
  });
  return u ? `${u.firstName} ${u.lastName}`.trim() : 'Someone';
}

export const firstNameOf = (fullName) => String(fullName).trim().split(/\s+/)[0];

/** Sends a candidate email in the background; failures are logged, never thrown. */
/**
 * Emails a candidate without holding up the request, and logs it for HR (to, subject, kind and
 * whether it was sent; not the body, whose links are personal). `about` names what it concerns:
 * { organisationId, applicationId?, vacancyId?, cvBankEntryId? }.
 */
export function emailCandidate(to, message, kind, about) {
  const log = async (status) => {
    try {
      await prisma.candidateEmail.create({ data: { ...about, to, subject: message.subject, kind, status } });
    } catch (err) {
      logger.error({ err, kind }, 'Failed to log a candidate email');
    }
  };
  return Promise.resolve()
    .then(() => sendMail({ to, ...simpleEmail(message) }))
    .then(
      () => log('sent'),
      (err) => {
        logger.error({ err, kind }, 'Failed to send candidate email');
        return log('failed');
      },
    );
}

/** The emails sent about one application, vacancy or CV bank entry, newest first. */
export async function emailsWhere(where) {
  const emails = await prisma.candidateEmail.findMany({
    where,
    select: {
      id: true,
      to: true,
      subject: true,
      kind: true,
      status: true,
      sentAt: true,
      applicationId: true,
    },
    orderBy: { sentAt: 'desc' },
    take: 500,
  });
  return { emails };
}

// CVs: PDF or Word, up to 5 MB.
export const CV_TYPES = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);
export const MAX_CV_BYTES = 5 * 1024 * 1024;

export function cvUpload(req, res, next) {
  multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_CV_BYTES, files: 1 },
    fileFilter: (_req, file, cb) =>
      CV_TYPES.has(file.mimetype)
        ? cb(null, true)
        : cb(new AppError(415, 'UNSUPPORTED_FILE', 'Upload your CV as a PDF or Word document')),
  }).single('cv')(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE')
      return next(new AppError(413, 'FILE_TOO_LARGE', 'The CV must be 5 MB or smaller'));
    if (err.code === 'LIMIT_UNEXPECTED_FILE')
      return next(AppError.badRequest('Attach the CV in the "cv" field'));
    return next(err instanceof multer.MulterError ? AppError.badRequest(err.message) : err);
  });
}

/** Common status-change claim: moves a record from one of `from` to `to`, or 409. */
export async function claim(model, id, from, data, message) {
  const done = await prisma[model].updateMany({ where: { id, status: { in: from } }, data });
  if (done.count === 0) throw new AppError(409, 'STATUS_CHANGED', message);
}
