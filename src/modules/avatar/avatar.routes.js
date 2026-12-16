import { Router } from 'express';
import { z } from 'zod';

import { validate } from '../../middleware/validate.js';
import { authenticate } from '../../middleware/auth.js';
import { AppError } from '../../utils/AppError.js';
import * as service from './avatar.service.js';

const sessionSchema = z.object({
  purpose: z.enum(['coach', 'assessment_interview'], {
    error: 'purpose must be coach or assessment_interview',
  }),
  assessmentId: z.uuid().optional(),
});

// Video avatar sessions (HeyGen LiveAvatar). Organisation users only.
export const avatarRouter = Router();
avatarRouter.use(authenticate, (req, _res, next) =>
  next(req.auth.organisationId ? undefined : AppError.forbidden()),
);

// GET /api/v1/avatar/usage -> { month, usedMinutes, allowanceMinutes, remainingMinutes }
avatarRouter.get('/usage', async (req, res) => {
  res.json(await service.usage(req.auth));
});

// POST /api/v1/avatar/sessions  { purpose, assessmentId? } -> 201 { token, sessionId, maxMinutes, sandbox }
avatarRouter.post('/sessions', validate({ body: sessionSchema }), async (req, res) => {
  const session = await service.createSession(req.auth, req.body);
  req.log.info({ sessionId: session.sessionId, purpose: req.body.purpose }, 'Avatar session issued');
  res.status(201).json(session);
});
