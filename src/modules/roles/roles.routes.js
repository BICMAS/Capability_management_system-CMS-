import { Router } from 'express';

import { validate } from '../../middleware/validate.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { idParams, createRoleSchema, updateRoleSchema } from './roles.schemas.js';
import * as controller from './roles.controller.js';

// Organisation roles. Everything is scoped to the signed-in user's organisation.
export const roleRouter = Router();
roleRouter.use(authenticate);

const canView = requirePermission('roles.view');
const canManage = requirePermission('roles.manage');

// GET /api/v1/roles/permissions -> { permissions: [{ key, description }] }  (the checklist for the role form)
roleRouter.get('/permissions', canView, controller.listPermissions);

// GET /api/v1/roles -> { roles }
roleRouter.get('/', canView, controller.list);

// GET /api/v1/roles/:id -> { role }
roleRouter.get('/:id', canView, validate({ params: idParams }), controller.get);

// POST /api/v1/roles  { name, description?, permissions[] } -> 201 { role }
roleRouter.post('/', canManage, validate({ body: createRoleSchema }), controller.create);

// PATCH /api/v1/roles/:id  { name?, description?, permissions? } -> { role }
roleRouter.patch(
  '/:id',
  canManage,
  validate({ params: idParams, body: updateRoleSchema }),
  controller.update,
);

// DELETE /api/v1/roles/:id -> 204  (not allowed for the admin role or roles still assigned to users)
roleRouter.delete('/:id', canManage, validate({ params: idParams }), controller.remove);
