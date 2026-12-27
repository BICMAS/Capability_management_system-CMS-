import { z } from 'zod';

export const idParams = z.object({ id: z.uuid({ error: 'Invalid id' }) });

export const RESOURCE_TYPES = Object.freeze(['course', 'article', 'video', 'book', 'workshop', 'mentoring']);
export const TRAINING_STATUSES = Object.freeze(['assigned', 'in_progress', 'completed', 'cancelled']);

const date = z.iso.date({ error: 'Use a date like 2027-03-31' });
const skillKeys = z.array(z.string().trim().min(1).max(300)).max(20);

const resourceFields = {
  title: z.string().trim().min(3, 'Give the resource a title').max(200),
  provider: z.string().trim().max(120),
  type: z.enum(RESOURCE_TYPES, { error: `type must be one of: ${RESOURCE_TYPES.join(', ')}` }),
  url: z.url({ error: 'Use a full web address' }).max(1000).nullable(),
  description: z.string().trim().max(4000),
  durationMinutes: z.number().int().min(1).max(100000).nullable(),
  skillKeys,
  level: z.number().int().min(1).max(7).nullable(),
  // An AI coaching scenario id from the AI service (BE-082); null to unlink.
  scenarioId: z.string().trim().min(1).max(200).nullable(),
  isActive: z.boolean(),
};

export const createResourceSchema = z.object({
  title: resourceFields.title,
  provider: resourceFields.provider.default(''),
  type: resourceFields.type,
  url: resourceFields.url.optional(),
  description: resourceFields.description.default(''),
  durationMinutes: resourceFields.durationMinutes.optional(),
  skillKeys: skillKeys.default([]),
  level: resourceFields.level.optional(),
  scenarioId: resourceFields.scenarioId.optional(),
});

export const updateResourceSchema = z
  .object(Object.fromEntries(Object.entries(resourceFields).map(([k, f]) => [k, f.optional()])))
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Provide at least one field to update');

export const listResourcesQuery = z.object({
  search: z.string().trim().max(120).optional(),
  type: z.enum(RESOURCE_TYPES).optional(),
  skillKey: z.string().trim().max(300).optional(),
  includeInactive: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});

export const allocateSchema = z
  .object({
    employeeId: z.uuid({ error: 'Choose the employee' }),
    resourceId: z.uuid().optional(),
    title: z.string().trim().min(3).max(200).optional(),
    skillKey: z.string().trim().min(1).max(300).optional(),
    dueDate: date.optional(),
    notes: z.string().trim().max(2000).optional(),
  })
  .refine((v) => v.resourceId || v.title, 'Choose a resource or give the training a title');

export const updateTrainingSchema = z
  .object({
    status: z.enum(TRAINING_STATUSES).optional(),
    dueDate: date.nullable().optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Provide at least one field to update');

export const listTrainingQuery = z.object({
  employeeId: z.uuid().optional(),
  status: z.enum(TRAINING_STATUSES).optional(),
  // Only the caller's own training.
  mine: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});

export const listPlansQuery = z.object({
  search: z.string().trim().max(120).optional(),
  departmentId: z.uuid().optional(),
});
