import { z } from 'zod';

import { MAX_REQUIRED_LEVEL } from '../../lib/levels.js';

export const idParams = z.object({ id: z.uuid({ error: 'Invalid id' }) });
export const fileParams = idParams.extend({ fileId: z.uuid({ error: 'Invalid file id' }) });

const date = z.iso.date({ error: 'Use a date like 2027-03-31' });
const skillKey = z.string().trim().min(1).max(300);

export const createGoalSchema = z.object({
  title: z.string().trim().min(3, 'Give the goal a title').max(160),
  description: z.string().trim().max(3000).default(''),
  // A skill from the employee's job role profile or the skills library.
  skillKey: skillKey.optional(),
  targetLevel: z.number().int().min(1).max(MAX_REQUIRED_LEVEL).optional(),
  dueDate: date.optional(),
});

export const updateGoalSchema = z
  .object({
    title: z.string().trim().min(3).max(160).optional(),
    description: z.string().trim().max(3000).optional(),
    skillKey: skillKey.nullable().optional(),
    targetLevel: z.number().int().min(1).max(MAX_REQUIRED_LEVEL).nullable().optional(),
    dueDate: date.nullable().optional(),
    progress: z.number().int().min(0).max(100).optional(),
    progressNote: z.string().trim().max(1000).nullable().optional(),
    status: z.enum(['active', 'completed', 'cancelled']).optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Provide at least one field to update');

export const listGoalsQuery = z.object({ status: z.enum(['active', 'completed', 'cancelled']).optional() });

// Multipart fields, so everything arrives as text.
export const evidenceSchema = z.object({
  title: z.string().trim().min(1, 'Give the evidence a title').max(160),
  kind: z.enum(['work', 'certificate', 'explanation'], {
    error: 'kind must be work, certificate or explanation',
  }),
  notes: z.string().trim().max(3000).optional(),
  workDate: date.optional().or(z.literal('').transform(() => undefined)),
  goalId: z
    .uuid({ error: 'Invalid goal id' })
    .optional()
    .or(z.literal('').transform(() => undefined)),
  skillKey: skillKey.optional().or(z.literal('').transform(() => undefined)),
});

export const listEvidenceQuery = z.object({
  goalId: z.uuid().optional(),
  skillKey: skillKey.optional(),
});

export const timelineQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) });
