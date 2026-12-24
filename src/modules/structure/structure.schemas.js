import { z } from 'zod';

export const idParams = z.object({ id: z.uuid({ error: 'Invalid id' }) });

const nameField = z.string().trim().min(2, 'Name must be at least 2 characters').max(80);
// Short label for charts ("Finance" for "Finance & Accounting"). Empty clears it.
const shortNameField = z
  .string()
  .trim()
  .max(20)
  .nullable()
  .transform((v) => v || null);

export const createDepartmentSchema = z.object({
  name: nameField,
  shortName: shortNameField.optional(),
  isCore: z.boolean().default(false),
  // The department it sits under; omit or null for a top-level department.
  parentId: z.uuid({ error: 'Invalid parent department id' }).nullable().optional(),
});

export const updateDepartmentSchema = z
  .object({
    name: nameField.optional(),
    shortName: shortNameField.optional(),
    isCore: z.boolean().optional(),
    parentId: z.uuid({ error: 'Invalid parent department id' }).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field to update');

export const listDepartmentsQuery = z.object({
  search: z.string().trim().max(80).optional(),
  // A department's id for its direct sub-departments, or "root" for top-level departments.
  parentId: z.union([z.literal('root'), z.uuid({ error: 'Invalid parent department id' })]).optional(),
  // tree: top-level departments, each with nested children (ignored with search or parentId).
  view: z.enum(['flat', 'tree']).default('flat'),
});
