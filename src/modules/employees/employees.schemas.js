import { z } from 'zod';

export const idParams = z.object({ id: z.uuid({ error: 'Invalid id' }) });

export const MAPPING_VALUES = Object.freeze({
  aligned: 'ALIGNED',
  pending: 'PENDING',
  unmapped: 'UNMAPPED',
  exception: 'EXCEPTION',
});

export const MAX_IMPORT_ROWS = 2000;

const optionalText = (max) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((v) => v || null);

const fields = {
  employeeCode: z.string().trim().min(1, 'Employee ID is required').max(40),
  fullName: z.string().trim().min(2, 'Full name must be at least 2 characters').max(120),
  email: z
    .email({ error: 'Enter a valid email address' })
    .max(254)
    .transform((v) => v.trim().toLowerCase()),
  departmentId: z.uuid({ error: 'Invalid department id' }).nullable(),
  jobRoleId: z.uuid({ error: 'Invalid job role id' }).nullable(),
  managerId: z.uuid({ error: 'Invalid manager id' }).nullable(),
  mappingStatus: z.enum(Object.keys(MAPPING_VALUES)),
  location: optionalText(120),
  startDate: z.iso.date({ error: 'Use a date like 2026-01-31' }).nullable(),
};

export const createEmployeeSchema = z.object({
  employeeCode: fields.employeeCode,
  fullName: fields.fullName,
  email: fields.email,
  departmentId: fields.departmentId.optional(),
  jobRoleId: fields.jobRoleId.optional(),
  managerId: fields.managerId.optional(),
  mappingStatus: fields.mappingStatus.optional(),
  location: fields.location.optional(),
  startDate: fields.startDate.optional(),
});

export const updateEmployeeSchema = z
  .object(Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, f.optional()])))
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field to update');

export const removeEmployeeSchema = z.object({
  reason: z.string().trim().min(3, 'Give a reason of at least 3 characters').max(500),
  lastWorkingDay: z.iso.date({ error: 'Use a date like 2026-01-31' }),
});

// One row of the upload template. Department and job role are names; manager is an employee ID
// or email, of someone already employed or in another row.
const importRow = z.object({
  employeeCode: z.coerce.string().trim().max(40).default(''),
  fullName: z.string().trim().max(120).default(''),
  email: z.string().trim().max(254).default(''),
  department: z.string().trim().max(120).nullish(),
  jobRole: z.string().trim().max(160).nullish(),
  manager: z.string().trim().max(254).nullish(),
  location: z.string().trim().max(120).nullish(),
  startDate: z.string().trim().max(20).nullish(),
});

export const importSchema = z.object({
  rows: z
    .array(importRow)
    .min(1, 'The file has no rows')
    .max(MAX_IMPORT_ROWS, `Import at most ${MAX_IMPORT_ROWS} rows at a time`),
  dryRun: z.boolean().default(false),
});

export const listEmployeesQuery = z.object({
  search: z.string().trim().max(120).optional(),
  departmentId: z.uuid().optional(),
  jobRoleId: z.uuid().optional(),
  managerId: z.uuid().optional(),
  mappingStatus: z.enum(Object.keys(MAPPING_VALUES)).optional(),
  status: z.enum(['current', 'removed', 'all']).default('current'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
