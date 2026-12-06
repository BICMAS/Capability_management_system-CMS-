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
});

export const updateDepartmentSchema = z
  .object({
    name: nameField.optional(),
    shortName: shortNameField.optional(),
    isCore: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field to update');

export const listDepartmentsQuery = z.object({
  search: z.string().trim().max(80).optional(),
});
