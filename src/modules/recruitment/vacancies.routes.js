import { z } from 'zod';

import { validate } from '../../middleware/validate.js';
import { recruitmentRouter, today, cvAnalysisSchema } from './common.js';
import * as vacancies from './vacancies.service.js';
import * as applications from './applications.service.js';

const idParams = z.object({ id: z.uuid({ error: 'Invalid id' }) });
const page = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
};
const date = z.iso.date({ error: 'Use a date like 2027-01-31' });
const money = z.number().int().min(0).max(100_000_000);

const fields = {
  title: z.string().trim().min(3, 'Give a title (at least 3 characters)').max(150),
  description: z.string().trim().max(20000),
  location: z.string().trim().max(200),
  employmentType: z.enum(['full_time', 'part_time', 'contract', 'temporary', 'internship']),
  workplace: z.enum(['on_site', 'hybrid', 'remote']),
  salaryMin: money.nullable(),
  salaryMax: money.nullable(),
  currency: z.string().trim().length(3, 'Use a 3-letter currency code').toUpperCase().nullable(),
  openings: z.number().int().min(1).max(500),
  closingDate: date.refine((d) => d >= today(), 'The closing date has passed').nullable(),
  jobRoleId: z.uuid().nullable(),
  departmentId: z.uuid().nullable(),
  assessmentId: z.uuid().nullable(),
  hiringManagerUserId: z.uuid().nullable(),
  // What candidates agree to; {organisation} becomes the organisation's name. null: the default wording.
  consentText: z
    .string()
    .trim()
    .min(20, 'Write the consent wording in full (at least 20 characters)')
    .max(4000)
    .nullable(),
  // The AI-avatar interview stage. Replaced as a whole on update.
  interview: z.object({
    enabled: z.boolean(),
    passMark: z.number().int().min(0).max(100).nullable().default(null),
    questionSetId: z.uuid().nullable().default(null),
  }),
  // Whether candidates keep their camera on in the assessment and interview.
  camera: z.enum(['off', 'optional', 'required']),
};
const optional = Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, f.optional()]));
const createSchema = z.object(optional);
const updateSchema = z
  .object(optional)
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Provide at least one field to update');
const listQuery = z.object({
  status: z
    .enum(['draft', 'awaiting_approval', 'returned', 'approved', 'published', 'paused', 'closed'])
    .optional(),
  departmentId: z.uuid().optional(),
  search: z.string().trim().max(150).optional(),
  ...page,
});
const returnSchema = z.object({ note: z.string().trim().min(3, 'Say what needs changing').max(2000) });

// Vacancies: /api/v1/vacancies (Talent Assessment feature). recruitment.view sees all; hiring
// managers see their own; recruitment.manage changes them; recruitment.approve approves.
export const vacancyRouter = recruitmentRouter();
const v = vacancyRouter;
v.get('/', validate({ query: listQuery }), async (req, res) =>
  res.json(await vacancies.list(req.auth, req.validated.query)),
);
v.post('/', validate({ body: createSchema }), async (req, res) => {
  res.status(201).json({ vacancy: await vacancies.create(req.auth, req.body) });
});
// GET /vacancies/:id/emails -> { emails: [{ id, to, subject, kind, status, sentAt, applicationId }] }
v.get('/:id/emails', validate({ params: idParams }), async (req, res) => {
  res.json(await vacancies.emails(req.auth, req.validated.params.id));
});
v.get('/:id', validate({ params: idParams }), async (req, res) => {
  res.json({ vacancy: await vacancies.get(req.auth, req.validated.params.id) });
});
v.patch('/:id', validate({ params: idParams, body: updateSchema }), async (req, res) => {
  res.json({ vacancy: await vacancies.update(req.auth, req.validated.params.id, req.body) });
});
v.delete('/:id', validate({ params: idParams }), async (req, res) => {
  await vacancies.remove(req.auth, req.validated.params.id);
  res.status(204).end();
});
v.post('/:id/submit', validate({ params: idParams }), async (req, res) => {
  res.json({ vacancy: await vacancies.submit(req.auth, req.validated.params.id) });
});
v.post('/:id/approve', validate({ params: idParams }), async (req, res) => {
  res.json({ vacancy: await vacancies.decide(req.auth, req.validated.params.id, true) });
});
v.post('/:id/return', validate({ params: idParams, body: returnSchema }), async (req, res) => {
  res.json({ vacancy: await vacancies.decide(req.auth, req.validated.params.id, false, req.body.note) });
});
for (const action of ['publish', 'pause']) {
  v.post(`/:id/${action}`, validate({ params: idParams }), async (req, res) => {
    res.json({ vacancy: await vacancies.move(req.auth, req.validated.params.id, action) });
  });
}
// POST /vacancies/:id/close  { reason? } -> { vacancy }  (the reason is kept as closeReason)
v.post(
  '/:id/close',
  validate({
    params: idParams,
    body: z.object({ reason: z.string().trim().max(1000).optional() }).default({}),
  }),
  async (req, res) => {
    res.json({ vacancy: await vacancies.move(req.auth, req.validated.params.id, 'close', req.body) });
  },
);

// Applications: /api/v1/applications
const appListQuery = z.object({
  vacancyId: z.uuid().optional(),
  status: z.enum(vacancies.STAGES).optional(),
  search: z.string().trim().max(200).optional(),
  ...page,
});
const noteSchema = z.object({ text: z.string().trim().min(1, 'Write the note').max(5000) });
const stageSchema = z.object({ status: z.enum(['new', 'screening', 'assessment', 'interview', 'offer']) });
const decisionSchema = z.object({
  decision: z.enum(['hired', 'rejected']),
  note: z.string().trim().max(5000).optional(),
  notifyCandidate: z.boolean().default(true),
});
const hiringDecisionSchema = z
  .object({
    decision: z.enum(['selected', 'hold', 'not_progressed']),
    note: z.string().trim().max(5000).default(''),
    notifyCandidate: z.boolean().default(true),
  })
  .refine((b) => b.decision === 'selected' || b.note.length > 0, {
    message: 'Give a reason for holding or not progressing the candidate',
    path: ['note'],
  });
const hiringOverrideSchema = z.object({
  to: z.enum(['qualified', 'not_progressed']),
  reason: z.string().trim().min(15, 'Give a clear reason (at least 15 characters)').max(5000),
});
const expiresInDays = z.number().int().min(1).max(30).default(7);
const assessmentInvite = z.object({ assessmentId: z.uuid().optional(), expiresInDays });
const attemptParams = idParams.extend({ assessmentId: z.uuid() });
const resendLink = z.object({ expiresInDays });
const extraTime = z.object({
  minutes: z.number().int().min(1).max(120),
  reason: z.string().trim().min(3, 'Give a reason for the extra time').max(500),
});
const cameraWaiver = z.object({ reason: z.string().trim().min(3, 'Give a reason').max(500) });
const writtenParams = idParams.extend({ assessmentId: z.uuid(), questionId: z.uuid() });
const interviewParams = idParams.extend({ interviewId: z.uuid() });
// Interview questions are numbered q1..q10.
const interviewAnswerParams = idParams.extend({
  interviewId: z.uuid(),
  questionId: z.string().regex(/^q\d{1,2}$/, 'Invalid question id'),
});
const writtenMark = z.object({
  score: z.number().int().min(0).max(5),
  comment: z.string().trim().max(2000).default(''),
});
const interviewInvite = z.object({
  questions: z
    .array(z.string().trim().min(10, 'Each question needs at least 10 characters').max(1000))
    .min(1, 'Add at least one question')
    .max(10, 'Add at most 10 questions'),
  expiresInDays,
});

export const applicationRouter = recruitmentRouter();
const a = applicationRouter;
// GET /applications?vacancyId=&status=&search=&page=&pageSize= -> { applications, pagination }
a.get('/', validate({ query: appListQuery }), async (req, res) =>
  res.json(await applications.list(req.auth, req.validated.query)),
);
a.get('/:id', validate({ params: idParams }), async (req, res) => {
  res.json({ application: await applications.get(req.auth, req.validated.params.id) });
});
// GET /applications/:id/emails -> { emails }  (what the candidate was sent, newest first)
a.get('/:id/emails', validate({ params: idParams }), async (req, res) => {
  res.json(await applications.emails(req.auth, req.validated.params.id));
});
a.get('/:id/cv', validate({ params: idParams }), async (req, res) => {
  const file = await applications.cv(req.auth, req.validated.params.id);
  res.set('Content-Security-Policy', 'sandbox').type(file.mimeType).attachment(file.fileName).send(file.data);
});
a.post('/:id/notes', validate({ params: idParams, body: noteSchema }), async (req, res) => {
  res
    .status(201)
    .json({ application: await applications.note(req.auth, req.validated.params.id, req.body.text) });
});
// PUT /applications/:id/cv-analysis  { result, roleTitle } -> { application }  (keeps the latest)
a.put('/:id/cv-analysis', validate({ params: idParams, body: cvAnalysisSchema }), async (req, res) => {
  res.json({ application: await applications.saveCvAnalysis(req.auth, req.validated.params.id, req.body) });
});
// PUT /applications/:id/cv-issue { note } -> { application }  (HR's flag that the CV text could not be read)
a.put(
  '/:id/cv-issue',
  validate({
    params: idParams,
    body: z.object({ note: z.string().trim().min(3, 'Describe the problem with the CV text').max(1000) }),
  }),
  async (req, res) => {
    res.json({ application: await applications.flagCvIssue(req.auth, req.validated.params.id, req.body) });
  },
);
// DELETE /applications/:id/cv-issue -> { application }  (clears the flag)
a.delete('/:id/cv-issue', validate({ params: idParams }), async (req, res) => {
  res.json({ application: await applications.clearCvIssue(req.auth, req.validated.params.id) });
});
a.post('/:id/stage', validate({ params: idParams, body: stageSchema }), async (req, res) => {
  res.json({ application: await applications.stage(req.auth, req.validated.params.id, req.body.status) });
});
a.post('/:id/decision', validate({ params: idParams, body: decisionSchema }), async (req, res) => {
  res.json(await applications.decision(req.auth, req.validated.params.id, req.body));
});
// POST /applications/:id/refer  { reason } -> { application }  (recruitment.manage: below the pass mark → human review)
a.post(
  '/:id/refer',
  validate({
    params: idParams,
    body: z.object({ reason: z.string().trim().min(10, 'Say why (at least 10 characters)').max(5000) }),
  }),
  async (req, res) => {
    res.json(await applications.refer(req.auth, req.validated.params.id, req.body));
  },
);
// The vacancy's Hiring Manager only:
// POST /applications/:id/hiring-decision  { decision: selected|hold|not_progressed, note, notifyCandidate? } -> { application }
a.post(
  '/:id/hiring-decision',
  validate({ params: idParams, body: hiringDecisionSchema }),
  async (req, res) => {
    res.json(await applications.hiringDecision(req.auth, req.validated.params.id, req.body));
  },
);
// POST /applications/:id/hiring-override  { to: qualified|not_progressed, reason } -> { application }
a.post(
  '/:id/hiring-override',
  validate({ params: idParams, body: hiringOverrideSchema }),
  async (req, res) => {
    res.json(await applications.hiringOverride(req.auth, req.validated.params.id, req.body));
  },
);
a.post('/:id/assessment-invite', validate({ params: idParams, body: assessmentInvite }), async (req, res) => {
  res.status(201).json(await applications.inviteToAssessment(req.auth, req.validated.params.id, req.body));
});
// POST /applications/:id/assessments/:assessmentId/resend { expiresInDays? } -> { application, link, expiresAt }
//   A new link to an assessment the candidate has not submitted; earlier links stop working.
//   409 ALREADY_SUBMITTED once submitted. :assessmentId is assessments[].id on the application.
a.post(
  '/:id/assessments/:assessmentId/resend',
  validate({ params: attemptParams, body: resendLink }),
  async (req, res) => {
    const { id, assessmentId } = req.validated.params;
    res.json(await applications.resendAssessment(req.auth, id, assessmentId, req.body));
  },
);
// POST /applications/:id/assessments/:assessmentId/extra-time { minutes: 1-120, reason } -> { application }
//   Extra minutes before or during the attempt; at most 120 in total (422 TOO_MUCH_EXTRA_TIME).
//   409 ALREADY_SUBMITTED once submitted. assessments[].extraTime lists what was given.
a.post(
  '/:id/assessments/:assessmentId/extra-time',
  validate({ params: attemptParams, body: extraTime }),
  async (req, res) => {
    const { id, assessmentId } = req.validated.params;
    res.json(await applications.giveExtraTime(req.auth, id, assessmentId, req.body));
  },
);
// POST /applications/:id/assessments/:assessmentId/camera-waiver { reason } -> { application }
//   Lets the candidate continue without the camera the vacancy requires (422 CAMERA_NOT_REQUIRED
//   otherwise); before submission, once (409 ALREADY_WAIVED). Shown in assessments[].camera.waived.
a.post(
  '/:id/assessments/:assessmentId/camera-waiver',
  validate({ params: attemptParams, body: cameraWaiver }),
  async (req, res) => {
    const { id, assessmentId } = req.validated.params;
    res.json(await applications.waiveCamera(req.auth, id, assessmentId, req.body));
  },
);
// POST /applications/:id/interviews/:interviewId/camera-waiver { reason } -> { application }
//   Lets the candidate answer the written interview without the camera the vacancy requires (422
//   CAMERA_NOT_REQUIRED otherwise); before submission, once (409 ALREADY_WAIVED). Shown in
//   interviews[].camera.waived.
a.post(
  '/:id/interviews/:interviewId/camera-waiver',
  validate({ params: interviewParams, body: cameraWaiver }),
  async (req, res) => {
    const { id, interviewId } = req.validated.params;
    res.json(await applications.waiveInterviewCamera(req.auth, id, interviewId, req.body));
  },
);
// PUT /applications/:id/assessments/:assessmentId/written/:questionId { score: 0-5, comment? } -> { application }
//   :assessmentId is the candidate's assessment (assessments[].id on the application).
a.put(
  '/:id/assessments/:assessmentId/written/:questionId',
  validate({ params: writtenParams, body: writtenMark }),
  async (req, res) => {
    const { id, assessmentId, questionId } = req.validated.params;
    res.json({
      application: await applications.markWritten(req.auth, id, assessmentId, questionId, req.body),
    });
  },
);
// PUT /applications/:id/interviews/:interviewId/answers/:questionId { score: 0-5, comment? } -> { application }
//   Marks a submitted interview answer. interviews[].score (0-100) and passed (against the vacancy's
//   interview pass mark) wait until every answered question is marked.
a.put(
  '/:id/interviews/:interviewId/answers/:questionId',
  validate({ params: interviewAnswerParams, body: writtenMark }),
  async (req, res) => {
    const { id, interviewId, questionId } = req.validated.params;
    res.json({
      application: await applications.markInterviewAnswer(req.auth, id, interviewId, questionId, req.body),
    });
  },
);
a.post('/:id/interview-invite', validate({ params: idParams, body: interviewInvite }), async (req, res) => {
  res.status(201).json(await applications.inviteToInterview(req.auth, req.validated.params.id, req.body));
});
