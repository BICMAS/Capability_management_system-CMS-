import { Router } from 'express';

import { validate } from '../../middleware/validate.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { idParams, inviteUserSchema, updateUserSchema } from './users.schemas.js';
import * as controller from './users.controller.js';

// People in the signed-in user's organisation.
export const userRouter = Router();
userRouter.use(authenticate);

const canView = requirePermission('users.view');
const canManage = requirePermission('users.manage');

// GET /api/v1/users -> { users }
userRouter.get('/', canView, controller.list);

// GET /api/v1/users/:id -> { user }
userRouter.get('/:id', canView, validate({ params: idParams }), controller.get);

// POST /api/v1/users  { email, firstName, lastName, roleId } -> 201 { user, inviteSent: false, inviteUrl }
userRouter.post('/', canManage, validate({ body: inviteUserSchema }), controller.invite);

// PATCH /api/v1/users/:id  { firstName?, lastName?, roleId?, isActive? } -> { user }
userRouter.patch(
  '/:id',
  canManage,
  validate({ params: idParams, body: updateUserSchema }),
  controller.update,
);

// POST /api/v1/users/:id/resend-invite -> { inviteSent: false, inviteUrl }  (a new link; earlier ones stop working)
userRouter.post('/:id/resend-invite', canManage, validate({ params: idParams }), controller.resendInvite);
