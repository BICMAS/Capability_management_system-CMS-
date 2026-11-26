import { z } from 'zod';
import { emailField } from '../auth/auth.schemas.js';

export const idParams = z.object({ id: z.uuid({ error: 'Invalid id' }) });

const nameField = (label) => z.string().trim().min(1, `${label} is required`).max(100);
const roleIdField = z.uuid({ error: 'Invalid role id' });

export const inviteUserSchema = z.object({
  email: emailField,
  firstName: nameField('First name'),
  lastName: nameField('Last name'),
  roleId: roleIdField,
});

export const updateUserSchema = z
  .object({
    firstName: nameField('First name').optional(),
    lastName: nameField('Last name').optional(),
    roleId: roleIdField.optional(),
    isActive: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field to update');
