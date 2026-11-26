import { z } from 'zod';
import { PERMISSION_KEYS } from '../../lib/permissions.js';

export const idParams = z.object({ id: z.uuid({ error: 'Invalid id' }) });

const nameField = z.string().trim().min(1, 'Name is required').max(60);
const descriptionField = z.string().trim().max(300).nullable();
const permissionsField = z
  .array(z.enum(PERMISSION_KEYS, { error: `Permission must be one of: ${PERMISSION_KEYS.join(', ')}` }))
  .max(PERMISSION_KEYS.length)
  .transform((list) => [...new Set(list)]);

export const createRoleSchema = z.object({
  name: nameField,
  description: descriptionField.optional(),
  permissions: permissionsField.default([]),
});

export const updateRoleSchema = z
  .object({
    name: nameField.optional(),
    description: descriptionField.optional(),
    permissions: permissionsField.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field to update');
