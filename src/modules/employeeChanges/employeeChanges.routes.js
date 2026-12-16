import { Router } from 'express';

import { validate } from '../../middleware/validate.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { AppError } from '../../utils/AppError.js';
import {
  idParams,
  submitChangeSchema,
  rejectSchema,
  listChangesQuery,
  settingsSchema,
} from './employeeChanges.schemas.js';
import * as controller from './employeeChanges.controller.js';

// Two-person approval of employee changes. Nobody can approve their own change.
export const employeeChangeRouter = Router();
employeeChangeRouter.use(authenticate);

const canView = requirePermission('employees.view');
const canSubmit = requirePermission('employees.manage');
const canApprove = requirePermission('employees.approve');
const orgAdminOnly = (req, _res, next) =>
  next(req.auth.isOrgAdmin ? undefined : AppError.forbidden('Only Organisation Admins can change this'));

// GET /api/v1/employee-changes/settings -> { enabled }
employeeChangeRouter.get('/settings', canView, controller.getSettings);

// PUT /api/v1/employee-changes/settings  { enabled } -> { enabled }  (Organisation Admin)
employeeChangeRouter.put(
  '/settings',
  orgAdminOnly,
  validate({ body: settingsSchema }),
  controller.setSettings,
);

// GET /api/v1/employee-changes?status=&kind=&mine=&employeeId= -> { changes, pendingCount }
employeeChangeRouter.get('/', canView, validate({ query: listChangesQuery }), controller.list);

// GET /api/v1/employee-changes/:id -> { change }
employeeChangeRouter.get('/:id', canView, validate({ params: idParams }), controller.get);

// POST /api/v1/employee-changes  { kind, employeeId?, data } -> 201 { change }
employeeChangeRouter.post('/', canSubmit, validate({ body: submitChangeSchema }), controller.submit);

// POST /api/v1/employee-changes/:id/approve -> { change }
employeeChangeRouter.post('/:id/approve', canApprove, validate({ params: idParams }), controller.approve);

// POST /api/v1/employee-changes/:id/reject  { note? } -> { change }
employeeChangeRouter.post(
  '/:id/reject',
  canApprove,
  validate({ params: idParams, body: rejectSchema }),
  controller.reject,
);

// POST /api/v1/employee-changes/:id/cancel -> { change }  (the submitter)
employeeChangeRouter.post('/:id/cancel', canSubmit, validate({ params: idParams }), controller.cancel);
