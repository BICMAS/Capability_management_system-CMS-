import { Router } from 'express';
import multer from 'multer';

import { validate } from '../../middleware/validate.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { MAX_DOCUMENT_BYTES } from '../../lib/documentText.js';
import { AppError } from '../../utils/AppError.js';
import {
  idParams,
  createJobRoleSchema,
  updateJobRoleSchema,
  generateProfileSchema,
  listJobRolesQuery,
} from './jobRoles.schemas.js';
import * as controller from './jobRoles.controller.js';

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

// GET /api/v1/job-roles/:id -> { jobRole }  (with job description, knowledge sources and skills)
jobRoleRouter.get('/:id', canView, validate({ params: idParams }), controller.getJobRole);

// POST /api/v1/job-roles  { title, departmentId, overview? } -> 201 { jobRole }  (starts as not_profiled)
jobRoleRouter.post('/', canManage, validate({ body: createJobRoleSchema }), controller.createJobRole);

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
