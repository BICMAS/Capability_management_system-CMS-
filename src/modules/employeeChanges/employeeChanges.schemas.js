import { z } from 'zod';

import {
  createEmployeeSchema,
  removeEmployeeSchema,
  importSchema,
  MAPPING_VALUES,
} from '../employees/employees.schemas.js';

export const idParams = z.object({ id: z.uuid({ error: 'Invalid id' }) });

const employeeId = z.uuid({ error: 'Choose the employee' });

const mappingData = z
  .object({
    jobRoleId: z.uuid({ error: 'Invalid job role id' }).nullable().optional(),
    departmentId: z.uuid({ error: 'Invalid department id' }).nullable().optional(),
    mappingStatus: z.enum(Object.keys(MAPPING_VALUES)).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Give a job role, department or mapping status');

export const submitChangeSchema = z.discriminatedUnion(
  'kind',
  [
    z.object({ kind: z.literal('new_employee'), data: createEmployeeSchema }),
    z.object({ kind: z.literal('import'), data: importSchema.omit({ dryRun: true }) }),
    z.object({ kind: z.literal('mapping'), employeeId, data: mappingData }),
    z.object({ kind: z.literal('removal'), employeeId, data: removeEmployeeSchema }),
  ],
  { error: 'kind must be new_employee, import, mapping or removal' },
);

export const rejectSchema = z.object({
  note: z
    .string()
    .trim()
    .max(1000)
    .optional()
    .transform((v) => v || null),
});

export const listChangesQuery = z.object({
  status: z.enum(['pending', 'approved', 'rejected', 'cancelled', 'all']).default('pending'),
  kind: z.enum(['new_employee', 'import', 'mapping', 'removal']).optional(),
  mine: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  employeeId: z.uuid().optional(),
});

export const settingsSchema = z.object({ enabled: z.boolean({ error: 'enabled must be true or false' }) });
