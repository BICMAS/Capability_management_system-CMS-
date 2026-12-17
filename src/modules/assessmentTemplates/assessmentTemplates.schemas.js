import { z } from 'zod';

import { ASSESSMENT_TYPES, ROLE_FAMILIES, PROFICIENCY_LEVELS, values } from '../../lib/assessmentOptions.js';

export const idParams = z.object({ id: z.uuid({ error: 'Invalid id' }) });

const MAX_COMPETENCIES = 20;

/**
 * "Planning, Customer focus, Problem solving" or ["Planning", ...]: trimmed, blanks dropped,
 * repeats (ignoring case) dropped, order kept.
 */
const competenciesField = z
  .union([z.string().max(2000), z.array(z.string().max(200)).max(100)])
  .transform((input) => {
    const parts = (Array.isArray(input) ? input : input.split(','))
      .map((c) => c.trim().replace(/\s+/g, ' '))
      .filter(Boolean);
    const seen = new Set();
    return parts.filter((c) => !seen.has(c.toLowerCase()) && seen.add(c.toLowerCase()));
  })
  .pipe(
    z
      .array(z.string().max(60, 'Each competency must be 60 characters or fewer'))
      .max(MAX_COMPETENCIES, `Add at most ${MAX_COMPETENCIES} competencies`),
  );

const fields = {
  name: z.string().trim().min(3, 'Template name must be at least 3 characters').max(120),
  purpose: z.string().trim().max(2000),
  assessmentType: z.enum(values(ASSESSMENT_TYPES), { error: 'Choose an assessment type' }),
  roleFamily: z.enum(values(ROLE_FAMILIES), { error: 'Choose a role family' }),
  targetProficiency: z.enum(values(PROFICIENCY_LEVELS), { error: 'Choose a target proficiency' }),
  durationMinutes: z.coerce
    .number()
    .int('Duration must be whole minutes')
    .min(5, 'Duration must be at least 5 minutes')
    .max(480, 'Duration must be 480 minutes or fewer'),
  competencies: competenciesField,
};

/** The template fields without defaults, for organisation assessments. */
export const templateFields = fields;

export const createTemplateSchema = z.object({
  name: fields.name,
  purpose: fields.purpose.default(''),
  assessmentType: fields.assessmentType,
  roleFamily: fields.roleFamily,
  targetProficiency: fields.targetProficiency,
  durationMinutes: fields.durationMinutes.default(30),
  competencies: fields.competencies.default([]),
});

export const updateTemplateSchema = z
  .object(Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, f.optional()])))
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Provide at least one field to update');

export const listTemplatesQuery = z.object({
  search: z.string().trim().max(120).optional(),
  status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']).optional(),
  assessmentType: z.enum(values(ASSESSMENT_TYPES)).optional(),
  roleFamily: z.enum(values(ROLE_FAMILIES)).optional(),
});
