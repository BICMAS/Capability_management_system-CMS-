import { Router } from 'express';
import { z } from 'zod';
import multer from 'multer';

import { validate } from '../../middleware/validate.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { MAX_DOCUMENT_BYTES } from '../../lib/documentText.js';
import { AppError } from '../../utils/AppError.js';
import {
  idParams,
  createJobRoleSchema,
  bulkCreateJobRolesSchema,
  updateJobRoleSchema,
  generateProfileSchema,
  listJobRolesQuery,
} from './jobRoles.schemas.js';
import {
  skillParams,
  addSkillSchema,
  updateSkillSchema,
  approveSkillsSchema,
  requestChangesSchema,
} from './profileReview.schemas.js';
import * as controller from './jobRoles.controller.js';
import * as reviewController from './profileReview.controller.js';

// Job roles (positions) in the organisation's departments. Not the access roles at /roles.
export const jobRoleRouter = Router();
jobRoleRouter.use(authenticate);

const canView = requirePermission('structure.view');
const canManage = requirePermission('structure.manage');

// One file in memory; it is read for its text and then discarded.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1 },
});
function singleDocument(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') {
      return next(new AppError(413, 'FILE_TOO_LARGE', 'The file must be 10 MB or smaller'));
    }
    return next(err instanceof multer.MulterError ? AppError.badRequest(err.message) : err);
  });
}

// GET /api/v1/job-roles?search=&departmentId=&status=&includeInactive=&sort=&order= -> { jobRoles, summary }
jobRoleRouter.get('/', canView, validate({ query: listJobRolesQuery }), controller.listJobRoles);

// POST /api/v1/job-roles/extract-text  multipart "file" (PDF, DOCX, TXT) -> { fileName, characters, text }
jobRoleRouter.post('/extract-text', canManage, singleDocument, controller.extractText);

// GET /api/v1/job-roles/levels -> { levels: [{ level, label, description }], categories }
jobRoleRouter.get('/levels', canView, reviewController.levels);

// GET /api/v1/job-roles/:id -> { jobRole }  (with job description, knowledge sources and skills)
jobRoleRouter.get('/:id', canView, validate({ params: idParams }), controller.getJobRole);

// POST /api/v1/job-roles  { title, departmentId, overview? } -> 201 { jobRole }  (starts as not_profiled)
jobRoleRouter.post('/', canManage, validate({ body: createJobRoleSchema }), controller.createJobRole);

// POST /api/v1/job-roles/bulk  { roles: [{ title, departmentId, overview?, skills?: [{ name, category,
//   requiredLevel? }] }] } (1-500) -> 201 { jobRoles, created }. All or nothing: any bad row
//   -> 422 ROLES_INVALID with details.rows [{ row, title, problems }] and nothing is created.
jobRoleRouter.post('/bulk', canManage, validate({ body: bulkCreateJobRolesSchema }), controller.bulkCreate);

// PATCH /api/v1/job-roles/:id  { title?, departmentId?, overview?, jobDescription?,
//   useInternalFramework?, useIndustryStandards?, isActive? } -> { jobRole }
jobRoleRouter.patch(
  '/:id',
  canManage,
  validate({ params: idParams, body: updateJobRoleSchema }),
  controller.updateJobRole,
);

// POST /api/v1/job-roles/:id/profile/generate  (same fields as PATCH, all optional) -> { jobRole }
jobRoleRouter.post(
  '/:id/profile/generate',
  canManage,
  validate({ params: idParams, body: generateProfileSchema }),
  controller.generateProfile,
);

// DELETE /api/v1/job-roles/:id -> 204  (409 JOB_ROLE_IN_USE if employees were ever mapped to it)
jobRoleRouter.delete('/:id', canManage, validate({ params: idParams }), controller.deleteJobRole);

// ---------------------------------------------------------------------------------------------
// Skills profile review. Editing needs structure.manage; approving needs profiles.approve.
// Editing is allowed while the profile is not profiled, a draft or sent back (else 409 PROFILE_LOCKED).
// Every response is { jobRole } with its skills.
// ---------------------------------------------------------------------------------------------
const canApprove = requirePermission('profiles.approve');

// POST /api/v1/job-roles/:id/skills  { name, category, requiredLevel, description?, weight?, isApproved? }
jobRoleRouter.post(
  '/:id/skills',
  canManage,
  validate({ params: idParams, body: addSkillSchema }),
  reviewController.addSkill,
);

// PUT /api/v1/job-roles/:id/skills/approval  { skillIds?, isApproved? }  (no skillIds = every skill)
jobRoleRouter.put(
  '/:id/skills/approval',
  canManage,
  validate({ params: idParams, body: approveSkillsSchema }),
  reviewController.approveSkills,
);

// PATCH /api/v1/job-roles/:id/skills/:skillId  { name?, category?, description?, requiredLevel?, weight?, isApproved? }
jobRoleRouter.patch(
  '/:id/skills/:skillId',
  canManage,
  validate({ params: skillParams, body: updateSkillSchema }),
  reviewController.updateSkill,
);

// DELETE /api/v1/job-roles/:id/skills/:skillId
jobRoleRouter.delete(
  '/:id/skills/:skillId',
  canManage,
  validate({ params: skillParams }),
  reviewController.deleteSkill,
);

// POST /api/v1/job-roles/:id/profile/submit  -> awaiting_review (every skill accepted, with a level)
jobRoleRouter.post('/:id/profile/submit', canManage, validate({ params: idParams }), reviewController.submit);

// POST /api/v1/job-roles/:id/profile/approve  -> published
jobRoleRouter.post(
  '/:id/profile/approve',
  canApprove,
  validate({ params: idParams }),
  reviewController.approve,
);

// POST /api/v1/job-roles/:id/profile/request-changes  { note }  -> changes_requested
jobRoleRouter.post(
  '/:id/profile/request-changes',
  canApprove,
  validate({ params: idParams, body: requestChangesSchema }),
  reviewController.requestChanges,
);

// POST /api/v1/job-roles/:id/profile/reopen  -> draft (to edit a submitted or published profile)
jobRoleRouter.post('/:id/profile/reopen', canManage, validate({ params: idParams }), reviewController.reopen);

const versionParams = z.object({
  id: z.uuid({ error: 'Invalid id' }),
  versionId: z.uuid({ error: 'Invalid version id' }),
});
// GET /api/v1/job-roles/:id/profile/versions -> { versions: [{ id, version, note, createdAt, createdBy, skillCount, snapshot }] }
jobRoleRouter.get(
  '/:id/profile/versions',
  canView,
  validate({ params: idParams }),
  reviewController.versions,
);
// POST /api/v1/job-roles/:id/profile/versions/:versionId/restore -> { jobRole }  (as a draft)
jobRoleRouter.post(
  '/:id/profile/versions/:versionId/restore',
  canManage,
  validate({ params: versionParams }),
  reviewController.restoreVersion,
);
