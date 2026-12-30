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
  // The female or male coach the person chose; used when the provider has a face for each.
  coach: z.enum(['female', 'male']).optional(),
});

// Video avatar sessions (HeyGen LiveAvatar or Simli). Organisation users only.
export const avatarRouter = Router();
avatarRouter.use(authenticate, (req, _res, next) =>
  next(req.auth.organisationId ? undefined : AppError.forbidden()),
);

// GET /api/v1/avatar/usage -> { month, usedMinutes, allowanceMinutes, remainingMinutes }
avatarRouter.get('/usage', async (req, res) => {
  res.json(await service.usage(req.auth));
});

// POST /api/v1/avatar/sessions  { purpose, assessmentId?, coach? }
//   -> 201 { token, sessionId, maxMinutes, sandbox, provider }
avatarRouter.post('/sessions', validate({ body: sessionSchema }), async (req, res) => {
  const session = await service.createSession(req.auth, req.body);
  req.log.info(
    { sessionId: session.sessionId, purpose: req.body.purpose, provider: session.provider },
    'Avatar session issued',
  );
  res.status(201).json(session);
});

// POST /api/v1/avatar/sessions/:id/end -> { sessionId, endedAt, minutes }
// The app calls this when the video stops; from then the minutes it ran count instead of its length.
avatarRouter.post(
  '/sessions/:id/end',
  validate({ params: z.object({ id: z.uuid({ error: 'id must be a UUID' }) }) }),
  async (req, res) => {
    res.json(await service.endSession(req.auth, req.params.id));
  },
);
