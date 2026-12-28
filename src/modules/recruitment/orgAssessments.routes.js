import { z } from 'zod';

import { validate } from '../../middleware/validate.js';
import { AppError } from '../../utils/AppError.js';
import { ASSESSMENT_TYPES, ROLE_FAMILIES, values } from '../../lib/assessmentOptions.js';
import { templateFields } from '../assessmentTemplates/assessmentTemplates.schemas.js';
import {
  createOrgQuestionSchema,
  updateOrgQuestionSchema,
  reorderQuestionsSchema,
} from '../assessmentTemplates/questions.schemas.js';
import { recruitmentRouter } from './common.js';
import * as service from './orgAssessments.service.js';

// Recruitment assessment library: /api/v1/org-assessments (Talent Assessment feature).
export const orgAssessmentRouter = recruitmentRouter();
orgAssessmentRouter.use((req, _res, next) =>
  next(service.canView(req.auth) ? undefined : AppError.forbidden()),
);

const STATUSES = ['draft', 'awaiting_approval', 'returned', 'approved', 'retired'];
const idParams = z.object({ id: z.uuid({ error: 'Invalid id' }) });
const versionParams = idParams.extend({ version: z.coerce.number().int().min(1) });
const questionParams = idParams.extend({ questionId: z.uuid({ error: 'Invalid question id' }) });
const passMark = z.number().int().min(0).max(100).nullable();

const optionalFields = Object.fromEntries(Object.entries(templateFields).map(([k, f]) => [k, f.optional()]));
// The job roles the assessment is for; replaces the current list.
const jobRoleIds = z.array(z.uuid({ error: 'Invalid job role id' })).max(50, 'Link at most 50 roles');
const createSchema = z.object({
  templateId: z.uuid().optional(),
  ...optionalFields,
  passMark: passMark.optional(),
  jobRoleIds: jobRoleIds.optional(),
});
const updateSchema = z
  .object({ ...optionalFields, passMark: passMark.optional(), jobRoleIds: jobRoleIds.optional() })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Provide at least one field to update');
const listQuery = z.object({
  status: z.enum(STATUSES).optional(),
  jobRoleId: z.uuid().optional(),
  assessmentType: z.enum(values(ASSESSMENT_TYPES)).optional(),
  search: z.string().trim().max(120).optional(),
});
const templateQuery = z.object({
  search: z.string().trim().max(120).optional(),
  assessmentType: z.enum(values(ASSESSMENT_TYPES)).optional(),
  roleFamily: z.enum(values(ROLE_FAMILIES)).optional(),
});
const reviewSchema = z
  .object({
    decision: z.enum(['approved', 'returned', 'rejected']),
    comment: z.string().trim().max(2000).default(''),
  })
  .refine((v) => v.decision === 'approved' || v.comment.length >= 3, {
    path: ['comment'],
    message: 'Say what needs changing',
  });
const returnSchema = z.object({ note: z.string().trim().min(3, 'Say what needs changing').max(2000) });

const r = orgAssessmentRouter;
// GET /org-assessments/templates -> { templates }  (published master templates to start from)
r.get('/templates', validate({ query: templateQuery }), async (req, res) =>
  res.json(await service.listTemplates(req.validated.query)),
);
// GET /org-assessments/templates/:id -> { template }  (a published master with its questions, to preview before copying)
r.get('/templates/:id', validate({ params: idParams }), async (req, res) =>
  res.json({ template: await service.getTemplate(req.validated.params.id) }),
);
// GET /org-assessments?status=&assessmentType=&jobRoleId=&search= -> { assessments, counts }
r.get('/', validate({ query: listQuery }), async (req, res) =>
  res.json(await service.list(req.auth, req.validated.query)),
);
// POST /org-assessments { templateId? , name, purpose, assessmentType, roleFamily, targetProficiency, durationMinutes, competencies, passMark, jobRoleIds? }
r.post('/', validate({ body: createSchema }), async (req, res) => {
  res.status(201).json({ assessment: await service.create(req.auth, req.body) });
});
r.get('/:id', validate({ params: idParams }), async (req, res) => {
  res.json({ assessment: await service.get(req.auth, req.validated.params.id) });
});
r.patch('/:id', validate({ params: idParams, body: updateSchema }), async (req, res) => {
  res.json({ assessment: await service.update(req.auth, req.validated.params.id, req.body) });
});
r.delete('/:id', validate({ params: idParams }), async (req, res) => {
  await service.remove(req.auth, req.validated.params.id);
  res.status(204).end();
});
r.post('/:id/copy', validate({ params: idParams }), async (req, res) => {
  res.status(201).json({ assessment: await service.copy(req.auth, req.validated.params.id) });
});

// Questions
// Where a new question came from (AI draft or master template), kept for review and audit.
const originSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('ai'),
    model: z.string().trim().min(1, 'Name the model').max(100),
    promptVersion: z.string().trim().max(50).default(''),
    generatedAt: z.iso.datetime({ error: 'generatedAt must be an ISO date and time' }),
    draftId: z.string().trim().max(100).default(''),
    source: z.string().trim().max(1000).default(''),
  }),
  z.object({ kind: z.literal('template'), source: z.string().trim().max(300).default('') }),
]);
const orgQuestionSchema = z.intersection(
  createOrgQuestionSchema,
  z.object({ origin: originSchema.optional() }),
);

// POST /org-assessments/:id/questions { ...question, origin? } -> { question }
r.post('/:id/questions', validate({ params: idParams, body: orgQuestionSchema }), async (req, res) => {
  res.status(201).json({ question: await service.addQuestion(req.auth, req.validated.params.id, req.body) });
});
r.put(
  '/:id/questions/order',
  validate({ params: idParams, body: reorderQuestionsSchema }),
  async (req, res) => {
    res.json({
      assessment: await service.reorderQuestions(req.auth, req.validated.params.id, req.body.questionIds),
    });
  },
);
r.patch(
  '/:id/questions/:questionId',
  validate({ params: questionParams, body: updateOrgQuestionSchema }),
  async (req, res) => {
    const { id, questionId } = req.validated.params;
    res.json({ question: await service.updateQuestion(req.auth, id, questionId, req.body) });
  },
);
// POST /org-assessments/:id/questions/:questionId/review { decision: approved|returned|rejected, comment? }
//   -> { question }  (an approver, while the assessment awaits approval; returned/rejected need a comment)
r.post(
  '/:id/questions/:questionId/review',
  validate({ params: questionParams, body: reviewSchema }),
  async (req, res) => {
    const { id, questionId } = req.validated.params;
    res.json({ question: await service.reviewQuestion(req.auth, id, questionId, req.body) });
  },
);
r.delete('/:id/questions/:questionId', validate({ params: questionParams }), async (req, res) => {
  await service.deleteQuestion(req.auth, req.validated.params.id, req.validated.params.questionId);
  res.status(204).end();
});

// Workflow: draft/returned -> submit -> awaiting_approval -> approve | return; approved -> retire
r.post('/:id/submit', validate({ params: idParams }), async (req, res) => {
  res.json({ assessment: await service.submit(req.auth, req.validated.params.id) });
});
// POST /org-assessments/:id/withdraw -> { assessment }  (the submitter: awaiting_approval -> draft)
r.post('/:id/withdraw', validate({ params: idParams }), async (req, res) => {
  res.json({ assessment: await service.withdraw(req.auth, req.validated.params.id) });
});
r.post('/:id/approve', validate({ params: idParams }), async (req, res) => {
  res.json({ assessment: await service.decide(req.auth, req.validated.params.id, true) });
});
r.post('/:id/return', validate({ params: idParams, body: returnSchema }), async (req, res) => {
  res.json({ assessment: await service.decide(req.auth, req.validated.params.id, false, req.body.note) });
});
// POST /org-assessments/:id/revise -> { assessment }  (approved -> draft; the approved version stays in use)
r.post('/:id/revise', validate({ params: idParams }), async (req, res) => {
  res.json({ assessment: await service.revise(req.auth, req.validated.params.id) });
});
// GET /org-assessments/:id/versions -> { versions: [{ version, current, name, passMark, questionCount, approvedBy, approvedAt }] }
r.get('/:id/versions', validate({ params: idParams }), async (req, res) => {
  res.json({ versions: await service.versions(req.auth, req.validated.params.id) });
});
// GET /org-assessments/:id/versions/:version -> { version: { ...the assessment as approved, questions } }
r.get('/:id/versions/:version', validate({ params: versionParams }), async (req, res) => {
  const { id, version } = req.validated.params;
  res.json({ version: await service.version(req.auth, id, version) });
});
// POST /org-assessments/:id/discard-revision -> { assessment }  (a revision in draft or returned goes
// back to its latest approved version; 409 NOT_A_REVISION, 409 IN_REVIEW: withdraw it first)
r.post('/:id/discard-revision', validate({ params: idParams }), async (req, res) => {
  res.json({ assessment: await service.discardRevision(req.auth, req.validated.params.id) });
});
r.post('/:id/retire', validate({ params: idParams }), async (req, res) => {
  res.json({ assessment: await service.retire(req.auth, req.validated.params.id) });
});
