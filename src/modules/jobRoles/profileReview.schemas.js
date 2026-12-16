import { z } from 'zod';

import { MIN_REQUIRED_LEVEL, MAX_REQUIRED_LEVEL, SKILL_CATEGORIES } from '../../lib/levels.js';

export const skillParams = z.object({
  id: z.uuid({ error: 'Invalid id' }),
  skillId: z.uuid({ error: 'Invalid skill id' }),
});

const fields = {
  name: z.string().trim().min(2, 'Skill name must be at least 2 characters').max(120),
  category: z.enum(SKILL_CATEGORIES, { error: 'Category must be technical, behavioural or knowledge' }),
  description: z
    .string()
    .trim()
    .max(1000)
    .nullable()
    .transform((v) => v || null),
  requiredLevel: z
    .number({ error: 'Required level must be a number' })
    .int()
    .min(MIN_REQUIRED_LEVEL, `Required level must be ${MIN_REQUIRED_LEVEL} to ${MAX_REQUIRED_LEVEL}`)
    .max(MAX_REQUIRED_LEVEL, `Required level must be ${MIN_REQUIRED_LEVEL} to ${MAX_REQUIRED_LEVEL}`),
  weight: z.number().min(0).max(1).nullable(),
  isApproved: z.boolean(),
};

export const addSkillSchema = z.object({
  name: fields.name,
  category: fields.category,
  description: fields.description.optional(),
  requiredLevel: fields.requiredLevel,
  weight: fields.weight.optional(),
  isApproved: fields.isApproved.default(true),
});

export const updateSkillSchema = z
  .object(Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, f.optional()])))
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field to update');

export const approveSkillsSchema = z.object({
  // Omit to set every skill in the profile.
  skillIds: z.array(z.uuid()).min(1).optional(),
  isApproved: z.boolean().default(true),
});

export const requestChangesSchema = z.object({
  note: z.string().trim().min(10, 'Tell the author what to change (at least 10 characters)').max(2000),
});
