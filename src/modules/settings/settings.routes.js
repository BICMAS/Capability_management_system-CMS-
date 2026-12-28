import { Router } from 'express';
import multer from 'multer';

import { validate } from '../../middleware/validate.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { AppError } from '../../utils/AppError.js';
import {
  idParams,
  createSkillSchema,
  updateSkillSchema,
  listSkillsQuery,
  frameworkSchema,
  settingsSchema,
} from './settings.schemas.js';
import * as controller from './settings.controller.js';

const orgUser = (req, _res, next) => next(req.auth.organisationId ? undefined : AppError.forbidden());
const orgAdmin = (req, _res, next) =>
  next(req.auth.organisationId && req.auth.isOrgAdmin ? undefined : AppError.forbidden());
const canManage = requirePermission('structure.manage');

// ---------------------------------------------------------------------------------------------
// Skills library and level framework: /api/v1/skills. Anyone in the organisation can read;
// changes need structure.manage.
// ---------------------------------------------------------------------------------------------
export const skillRouter = Router();
skillRouter.use(authenticate, orgUser);

// GET /skills/framework -> { levels: [{ level, label, description, isDefault }] }
skillRouter.get('/framework', controller.getFramework);
// PUT /skills/framework  { levels: [{ level, label, description }] } -> { levels }  (only the levels given change)
skillRouter.put('/framework', canManage, validate({ body: frameworkSchema }), controller.updateFramework);
// GET /skills?search=&category=&includeInactive= -> { skills, categories }
skillRouter.get('/', validate({ query: listSkillsQuery }), controller.listSkills);
// POST /skills  { name, category, description?, ref? } -> 201 { skill }
skillRouter.post('/', canManage, validate({ body: createSkillSchema }), controller.createSkill);
// GET /skills/duplicates -> { pairs: [{ skills: [{ id, name, status }, …], reason, score }] }
skillRouter.get('/duplicates', controller.listDuplicates);
// GET /skills/:id -> { skill }
skillRouter.get('/:id', validate({ params: idParams }), controller.getSkill);
// PATCH /skills/:id  { name?, category?, description?, ref?, levels?, status?, isActive? } -> { skill }
skillRouter.patch(
  '/:id',
  canManage,
  validate({ params: idParams, body: updateSkillSchema }),
  controller.updateSkill,
);

// ---------------------------------------------------------------------------------------------
// Organisation settings: /api/v1/org/settings. Organisation admins only.
// ---------------------------------------------------------------------------------------------
export const settingsRouter = Router();
settingsRouter.use(authenticate, orgAdmin);

const logoUpload = (req, res, next) =>
  multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } }).single('file')(
    req,
    res,
    (err) => {
      if (err?.code === 'LIMIT_FILE_SIZE')
        return next(new AppError(413, 'FILE_TOO_LARGE', 'The logo must be 2 MB or smaller'));
      return next(err instanceof multer.MulterError ? AppError.badRequest(err.message) : err);
    },
  );

// GET /org/settings -> { settings }
settingsRouter.get('/', controller.getSettings);
// PUT /org/settings  { legalName?, adminEmail?, primaryColour?, accentColour?, profileVerification?, skillAddition? }
settingsRouter.put('/', validate({ body: settingsSchema }), controller.updateSettings);
// PUT /org/settings/logo  multipart "file" (PNG, JPEG, SVG, WebP; 2 MB) -> { settings }
settingsRouter.put('/logo', logoUpload, controller.setLogo);
// DELETE /org/settings/logo -> { settings }
settingsRouter.delete('/logo', controller.removeLogo);
