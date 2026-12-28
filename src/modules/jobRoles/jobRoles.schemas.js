import { z } from 'zod';

import { MIN_REQUIRED_LEVEL, MAX_REQUIRED_LEVEL, SKILL_CATEGORIES } from '../../lib/levels.js';

export const idParams = z.object({ id: z.uuid({ error: 'Invalid id' }) });

// Job role statuses as the API shows them (lowercase), mapped to the database values.
export const STATUS_VALUES = Object.freeze({
  not_profiled: 'NOT_PROFILED',
  draft: 'DRAFT',
  awaiting_review: 'AWAITING_REVIEW',
  changes_requested: 'CHANGES_REQUESTED',
  approved: 'APPROVED',
  published: 'PUBLISHED',
});

export const MAX_JOB_DESCRIPTION = 50000;

const titleField = z.string().trim().min(2, 'Title must be at least 2 characters').max(120);
const departmentField = z.uuid({ error: 'Select a department' });
// The role objective: the purpose of the role. Optional at creation.
const overviewField = z.string().trim().max(4000, 'Overview must be at most 4000 characters');
const jobDescriptionField = z
  .string()
  .trim()
  .max(MAX_JOB_DESCRIPTION, `Job description must be at most ${MAX_JOB_DESCRIPTION} characters`);

export const MAX_BULK_ROLES = 500;
export const MAX_BULK_SKILLS = 50;

// A skill on an uploaded role. The level can be left out (behavioural skills in the upload
// template have none); the profile can't be submitted until every skill has one.
const bulkSkill = z.object({
  name: z.string().trim().min(2, 'Skill name must be at least 2 characters').max(120),
  category: z.enum(SKILL_CATEGORIES, { error: 'Category must be technical, behavioural or knowledge' }),
  requiredLevel: z
    .number({ error: 'Required level must be a number' })
    .int()
    .min(MIN_REQUIRED_LEVEL, `Required level must be ${MIN_REQUIRED_LEVEL} to ${MAX_REQUIRED_LEVEL}`)
    .max(MAX_REQUIRED_LEVEL, `Required level must be ${MIN_REQUIRED_LEVEL} to ${MAX_REQUIRED_LEVEL}`)
    .nullable()
    .default(null),
});

export const bulkCreateJobRolesSchema = z.object({
  roles: z
    .array(
      z.object({
        title: titleField,
        departmentId: departmentField,
        overview: overviewField.default(''),
        skills: z
          .array(bulkSkill)
          .max(MAX_BULK_SKILLS, `At most ${MAX_BULK_SKILLS} skills per role`)
          .default([]),
      }),
    )
    .min(1, 'Add at least one role')
    .max(MAX_BULK_ROLES, `Upload at most ${MAX_BULK_ROLES} roles at a time`),
});

export const createJobRoleSchema = z.object({
  title: titleField,
  departmentId: departmentField,
  overview: overviewField.default(''),
});

// The edit screen's fields (Build Role Skills Profile, sections 1-3). All optional.
const profileInputs = {
  title: titleField.optional(),
  departmentId: departmentField.optional(),
  overview: overviewField.optional(),
  jobDescription: jobDescriptionField.optional(),
  useInternalFramework: z.boolean().optional(),
  useIndustryStandards: z.boolean().optional(),
};

export const updateJobRoleSchema = z
  .object({ ...profileInputs, isActive: z.boolean().optional() })
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field to update');

// "Generate & Review": saves whatever the screen sends, then generates. The body may be empty.
export const generateProfileSchema = z.object(profileInputs).default({});

const booleanQuery = z
  .enum(['true', 'false'])
  .transform((v) => v === 'true')
  .optional();

export const SORT_FIELDS = Object.freeze(['title', 'department', 'employeeCount', 'updatedAt']);

export const listJobRolesQuery = z.object({
  search: z.string().trim().max(120).optional(),
  departmentId: z.uuid({ error: 'Invalid department id' }).optional(),
  status: z.enum(Object.keys(STATUS_VALUES)).optional(),
  includeInactive: booleanQuery,
  sort: z.enum(SORT_FIELDS).default('title'),
  order: z.enum(['asc', 'desc']).default('asc'),
});
