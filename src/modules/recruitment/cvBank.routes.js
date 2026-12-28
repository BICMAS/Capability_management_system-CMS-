import { z } from 'zod';

import { validate } from '../../middleware/validate.js';
import { AppError } from '../../utils/AppError.js';
import { recruitmentRouter, cvUpload, cvAnalysisSchema } from './common.js';
import * as service from './cvBank.service.js';

// CV bank: /api/v1/cv-bank (Talent Assessment feature). recruitment.view reads; recruitment.manage changes.
export const cvBankRouter = recruitmentRouter();
cvBankRouter.use((req, _res, next) => next(service.canView(req.auth) ? undefined : AppError.forbidden()));

const idParams = z.object({ id: z.uuid({ error: 'Invalid id' }) });
const skills = z.preprocess(
  (v) => (typeof v === 'string' ? v.split(',') : v),
  z
    .array(z.string().trim().max(60))
    .max(30)
    .transform((a) => [...new Set(a.filter(Boolean))]),
);
const listQuery = z.object({
  search: z.string().trim().max(200).optional(),
  skill: z.string().trim().max(60).optional(),
  expiringWithinDays: z.coerce.number().int().min(1).max(365).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
const addSchema = z.object({
  fullName: z.string().trim().min(2, 'Enter the full name').max(150),
  email: z.email({ error: 'Enter a valid email address' }).trim().toLowerCase().max(254),
  phone: z.string().trim().max(40).optional(),
  skills: skills.default([]),
  notes: z.string().trim().max(5000).default(''),
  consentConfirmed: z.preprocess(
    (v) => v === true || v === 'true',
    z.literal(true, { error: 'Confirm the candidate agreed to be kept on file' }),
  ),
  consentMonths: z.coerce.number().int().min(1).max(24).optional(),
});
const updateSchema = z
  .object({
    phone: z.string().trim().max(40).nullable().optional(),
    skills: skills.optional(),
    notes: z.string().trim().max(5000).optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Provide at least one field to update');
const inviteSchema = z.object({
  vacancyId: z.uuid({ error: 'Choose the vacancy' }),
  message: z.string().trim().max(2000).optional(),
});

const r = cvBankRouter;
// GET /cv-bank?search=&skill=&expiringWithinDays=&page=&pageSize= -> { entries, pagination }
r.get('/', validate({ query: listQuery }), async (req, res) =>
  res.json(await service.list(req.auth, req.validated.query)),
);
// POST /cv-bank (multipart: fullName, email, phone?, skills?, notes?, consentConfirmed=true, consentMonths?, cv?) -> 201 { entry }
r.post('/', cvUpload, validate({ body: addSchema }), async (req, res) => {
  const { consentConfirmed: _c, ...data } = req.body;
  res.status(201).json({ entry: await service.add(req.auth, data, req.file) });
});
r.get('/:id', validate({ params: idParams }), async (req, res) =>
  res.json({ entry: await service.get(req.auth, req.validated.params.id) }),
);
// GET /cv-bank/:id/emails -> { emails }
r.get('/:id/emails', validate({ params: idParams }), async (req, res) =>
  res.json(await service.emails(req.auth, req.validated.params.id)),
);
r.get('/:id/cv', validate({ params: idParams }), async (req, res) => {
  const file = await service.cv(req.auth, req.validated.params.id);
  res.set('Content-Security-Policy', 'sandbox').type(file.mimeType).attachment(file.fileName).send(file.data);
});
r.patch('/:id', validate({ params: idParams, body: updateSchema }), async (req, res) => {
  res.json({ entry: await service.update(req.auth, req.validated.params.id, req.body) });
});
r.delete('/:id', validate({ params: idParams }), async (req, res) => {
  await service.remove(req.auth, req.validated.params.id);
  res.status(204).end();
});
// PUT /cv-bank/:id/fit-checks/:vacancyId  { result, roleTitle } -> { entry }  (keeps the latest per vacancy)
r.put(
  '/:id/fit-checks/:vacancyId',
  validate({ params: z.object({ id: z.uuid(), vacancyId: z.uuid() }), body: cvAnalysisSchema }),
  async (req, res) => {
    const { id, vacancyId } = req.validated.params;
    res.json({ entry: await service.saveFitCheck(req.auth, id, vacancyId, req.body) });
  },
);
// POST /cv-bank/:id/invite { vacancyId, message? } -> { entry }  (emails a link to the vacancy)
r.post('/:id/invite', validate({ params: idParams, body: inviteSchema }), async (req, res) => {
  res.json({ entry: await service.invite(req.auth, req.validated.params.id, req.body) });
});
