import { z } from 'zod';

import { MIN_REQUIRED_LEVEL, MAX_REQUIRED_LEVEL } from '../../lib/levels.js';

export const idParams = z.object({ id: z.uuid({ error: 'Invalid id' }) });
export const itemParams = z.object({
  id: z.uuid({ error: 'Invalid id' }),
  skillId: z.string().min(1).max(300),
});
export const fileParams = z.object({
  id: z.uuid({ error: 'Invalid id' }),
  evidenceId: z.uuid({ error: 'Invalid evidence id' }),
  fileId: z.uuid({ error: 'Invalid file id' }),
});

const level = z
  .number({ error: 'Level must be a number' })
  .int()
  .min(MIN_REQUIRED_LEVEL, `Level must be ${MIN_REQUIRED_LEVEL} to ${MAX_REQUIRED_LEVEL}`)
  .max(MAX_REQUIRED_LEVEL, `Level must be ${MIN_REQUIRED_LEVEL} to ${MAX_REQUIRED_LEVEL}`);

export const selfRatingSchema = z.object({ level });

export const writtenSchema = z.object({
  text: z.string().trim().max(1500, 'Write at most 1,500 characters'),
});

// Multipart text fields. skillIds may be sent as skillIds, skillIds[] or one comma-separated value.
export const evidenceSchema = z.object({
  title: z.string().trim().min(1, 'Give the evidence a title').max(160),
  kind: z.enum(['work', 'certificate', 'explanation'], {
    error: 'kind must be work, certificate or explanation',
  }),
  notes: z.string().trim().max(3000).optional(),
  workDate: z.iso
    .date({ error: 'Use a date like 2026-11-30' })
    .optional()
    .or(z.literal('').transform(() => undefined)),
  skillIds: z
    .union([z.string(), z.array(z.string())])
    .transform((v) => (Array.isArray(v) ? v : v.split(',')).map((s) => s.trim()).filter(Boolean))
    .pipe(z.array(z.string().max(300)).min(1, 'Choose at least one skill this evidence supports')),
});

export const decisionSchema = z.object({
  decision: z.enum(['verified', 'more_evidence', 'not_verified'], {
    error: 'decision must be verified, more_evidence or not_verified',
  }),
  level: z.number().int().min(0).max(MAX_REQUIRED_LEVEL).nullable().optional(),
  feedback: z.string().trim().min(1, 'Feedback is required').max(3000),
  adjustmentReason: z.string().trim().max(1000).optional(),
  nextAction: z.string().trim().max(1000).optional(),
});

export const extensionSchema = z.object({
  until: z.iso.date({ error: 'Use a date like 2027-02-20' }),
  reason: z.string().trim().min(3, 'Give a reason').max(500),
});

export const reviewerSchema = z.object({
  reviewerUserId: z.uuid({ error: 'Choose the new reviewer' }),
  reason: z.string().trim().min(3, 'Give a reason').max(500),
});

export const adjustmentSchema = z.object({
  request: z.string().trim().min(3, 'Describe the adjustment').max(500, 'Write at most 500 characters'),
});

export const adjustmentParams = z.object({
  id: z.uuid({ error: 'Invalid id' }),
  index: z.coerce.number().int().min(0),
});

export const responseSchema = z.object({ text: z.string().trim().min(3, 'Write a response').max(2000) });

export const disagreementSchema = z.object({
  reason: z.string().trim().min(15, 'Explain your disagreement (at least 15 characters)').max(2000),
});

export const secondReviewerSchema = z.object({
  reviewerUserId: z.uuid({ error: 'Choose the second reviewer' }),
});
