import { Router } from 'express';
import multer from 'multer';

import { validate } from '../../middleware/validate.js';
import { authenticate, requirePermission, requireFeature } from '../../middleware/auth.js';
import { AppError } from '../../utils/AppError.js';
import {
  idParams,
  createCycleSchema,
  scheduleSchema,
  activateSchema,
  listCyclesQuery,
  calibrationSchema,
} from './cycles.schemas.js';
import {
  idParams as assessmentParams,
  itemParams,
  fileParams,
  selfRatingSchema,
  writtenSchema,
  evidenceSchema,
  decisionSchema,
  extensionSchema,
  reviewerSchema,
  adjustmentSchema,
  adjustmentParams,
  responseSchema,
  disagreementSchema,
  secondReviewerSchema,
} from './assessments.schemas.js';
import * as controller from './assessments.controller.js';

const orgUser = (req, _res, next) => next(req.auth.organisationId ? undefined : AppError.forbidden());
const canManage = requirePermission('assessments.manage');

// ---------------------------------------------------------------------------------------------
// Cycles: /api/v1/assessment-cycles. Reading is open to the organisation; the rest needs
// assessments.manage. Everything needs the assessments feature.
// ---------------------------------------------------------------------------------------------
export const cycleRouter = Router();
cycleRouter.use(authenticate, orgUser, requireFeature('assessments'));

// GET /assessment-cycles?status=&year= -> { cycles }
cycleRouter.get('/', validate({ query: listCyclesQuery }), controller.listCycles);
// POST /assessment-cycles  { name, scope, year, cyclesPerYear, number } -> 201 { cycle }
cycleRouter.post('/', canManage, validate({ body: createCycleSchema }), controller.createCycle);
// POST /assessment-cycles/schedule  { scope, year, cyclesPerYear } -> 201 { created }
cycleRouter.post('/schedule', canManage, validate({ body: scheduleSchema }), controller.scheduleYear);
// GET /assessment-cycles/:id -> { cycle }
cycleRouter.get('/:id', validate({ params: idParams }), controller.getCycle);
// POST /assessment-cycles/:id/activate  { startsOn, endsOn, verifyBy, interviewMinutes?, evidenceRequiredFrom? }
//   -> { assessed, excluded }
cycleRouter.post(
  '/:id/activate',
  canManage,
  validate({ params: idParams, body: activateSchema }),
  controller.activateCycle,
);
// POST /assessment-cycles/:id/close -> { cycle }
cycleRouter.post('/:id/close', canManage, validate({ params: idParams }), controller.closeCycle);
// POST /assessment-cycles/:id/calibration  { note } -> { cycle }
cycleRouter.post(
  '/:id/calibration',
  canManage,
  validate({ params: idParams, body: calibrationSchema }),
  controller.calibrate,
);
// POST /assessment-cycles/:id/release -> { released, skipped: [{ assessmentId, name, reason }] }
cycleRouter.post('/:id/release', canManage, validate({ params: idParams }), controller.release);
// GET /assessment-cycles/:id/assessments -> { assessments }  (those the caller may see)
cycleRouter.get('/:id/assessments', validate({ params: idParams }), controller.cycleAssessments);

// ---------------------------------------------------------------------------------------------
// Assessments: /api/v1/assessments. Access depends on the caller's link to each assessment.
// :skillId is the item id or its skillKey (URL-encoded).
// ---------------------------------------------------------------------------------------------
export const assessmentRouter = Router();
assessmentRouter.use(authenticate, orgUser, requireFeature('assessments'));

const EVIDENCE_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);
export const MAX_EVIDENCE_BYTES = 10 * 1024 * 1024;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_EVIDENCE_BYTES, files: 10 },
  fileFilter: (_req, file, cb) =>
    EVIDENCE_TYPES.has(file.mimetype)
      ? cb(null, true)
      : cb(
          new AppError(
            415,
            'UNSUPPORTED_FILE',
            `${file.originalname}: use PDF, an image, Word, PowerPoint or Excel`,
          ),
        ),
});
export function evidenceFiles(req, res, next) {
  upload.array('files', 10)(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE')
      return next(new AppError(413, 'FILE_TOO_LARGE', 'Each file must be 10 MB or smaller'));
    if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') {
      return next(AppError.badRequest('Attach up to 10 files, in the "files" field'));
    }
    return next(err instanceof multer.MulterError ? AppError.badRequest(err.message) : err);
  });
}

// GET /assessments/mine -> { assessment | null }  (the caller's, in the active cycle)
assessmentRouter.get('/mine', controller.mine);
// GET /assessments/mine/results -> { assessment | null }  (the caller's latest released one)
assessmentRouter.get('/mine/results', controller.mineResults);
// GET /assessments/review-queue -> { assessments }  (the caller reviews, in active cycles)
assessmentRouter.get('/review-queue', controller.reviewQueue);
// GET /assessments/results -> { assessments }  (latest released per employee the caller may see)
assessmentRouter.get('/results', controller.results);
// GET /assessments/:id -> { assessment }
assessmentRouter.get('/:id', validate({ params: assessmentParams }), controller.get);
// PUT /assessments/:id/items/:skillId/self-rating  { level } -> { assessment }
assessmentRouter.put(
  '/:id/items/:skillId/self-rating',
  validate({ params: itemParams, body: selfRatingSchema }),
  controller.selfRating,
);
// PUT /assessments/:id/items/:skillId/written  { text } -> { assessment }
assessmentRouter.put(
  '/:id/items/:skillId/written',
  validate({ params: itemParams, body: writtenSchema }),
  controller.written,
);
// POST /assessments/:id/evidence  multipart: title, kind, notes?, workDate?, skillIds[], files[] -> 201 { evidenceId, assessment }
assessmentRouter.post(
  '/:id/evidence',
  evidenceFiles,
  validate({ params: assessmentParams, body: evidenceSchema }),
  controller.addEvidence,
);
// GET /assessments/:id/evidence/:evidenceId/files/:fileId -> the file
assessmentRouter.get(
  '/:id/evidence/:evidenceId/files/:fileId',
  validate({ params: fileParams }),
  controller.downloadFile,
);
// POST /assessments/:id/submit -> { assessment }
assessmentRouter.post('/:id/submit', validate({ params: assessmentParams }), controller.submit);
// POST /assessments/:id/items/:skillId/decision  { decision, level?, feedback, adjustmentReason?, nextAction? }
assessmentRouter.post(
  '/:id/items/:skillId/decision',
  validate({ params: itemParams, body: decisionSchema }),
  controller.decide,
);

// POST /assessments/:id/extension  { until, reason } -> { assessment }  (reviewer or assessments.manage)
assessmentRouter.post(
  '/:id/extension',
  validate({ params: assessmentParams, body: extensionSchema }),
  controller.extension,
);
// GET /assessments/:id/reviewer-options -> { options: [{ id, name, email, kinds }] }
assessmentRouter.get(
  '/:id/reviewer-options',
  validate({ params: assessmentParams }),
  controller.reviewerOptions,
);
// POST /assessments/:id/reviewer  { reviewerUserId, reason } -> { assessment }
assessmentRouter.post(
  '/:id/reviewer',
  validate({ params: assessmentParams, body: reviewerSchema }),
  controller.changeReviewer,
);
// POST /assessments/:id/adjustments  { request } -> 201 { assessment }  (the employee)
assessmentRouter.post(
  '/:id/adjustments',
  validate({ params: assessmentParams, body: adjustmentSchema }),
  controller.requestAdjustment,
);
// POST /assessments/:id/adjustments/:index/response  { text } -> { assessment }  (once per request)
assessmentRouter.post(
  '/:id/adjustments/:index/response',
  validate({ params: adjustmentParams, body: responseSchema }),
  controller.respondAdjustment,
);

// Second reviews
// POST /assessments/:id/items/:skillId/disagreement  { reason } -> 201 { assessment }  (the employee)
assessmentRouter.post(
  '/:id/items/:skillId/disagreement',
  validate({ params: itemParams, body: disagreementSchema }),
  controller.disagree,
);
// POST /assessments/:id/items/:skillId/disagreement/reviewer  { reviewerUserId } -> { assessment }  (assessments.manage)
assessmentRouter.post(
  '/:id/items/:skillId/disagreement/reviewer',
  validate({ params: itemParams, body: secondReviewerSchema }),
  controller.assignSecondReviewer,
);
// POST /assessments/:id/items/:skillId/disagreement/decision  { decision, level?, feedback, ... } -> { assessment }
assessmentRouter.post(
  '/:id/items/:skillId/disagreement/decision',
  validate({ params: itemParams, body: decisionSchema }),
  controller.secondReviewDecision,
);

// GET /api/v1/disagreements -> { disagreements }  (open ones: all for assessments.manage, else assigned to the caller)
export const disagreementRouter = Router();
disagreementRouter.use(authenticate, orgUser, requireFeature('assessments'));
disagreementRouter.get('/', controller.listDisagreements);
