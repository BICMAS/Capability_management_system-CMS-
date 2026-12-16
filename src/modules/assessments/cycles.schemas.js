import { z } from 'zod';

import { MIN_REQUIRED_LEVEL, MAX_REQUIRED_LEVEL } from '../../lib/levels.js';

export const idParams = z.object({ id: z.uuid({ error: 'Invalid id' }) });

// "all" for the entire organisation, or a department id.
const scope = z.union([z.literal('all'), z.uuid({ error: 'scope must be "all" or a department id' })]);
const year = z.number().int().min(2020).max(2100);
const cyclesPerYear = z
  .number()
  .int()
  .min(1, 'Between 1 and 4 cycles a year')
  .max(4, 'Between 1 and 4 cycles a year');

export const createCycleSchema = z
  .object({
    name: z.string().trim().min(3, 'Name must be at least 3 characters').max(120),
    scope,
    year,
    cyclesPerYear,
    number: z.number().int().min(1),
  })
  .refine((v) => v.number <= v.cyclesPerYear, {
    path: ['number'],
    message: 'number must be between 1 and cyclesPerYear',
  });

export const scheduleSchema = z.object({ scope, year, cyclesPerYear });

const date = z.iso.date({ error: 'Use a date like 2027-01-31' });

export const activateSchema = z
  .object({
    startsOn: date,
    endsOn: date,
    verifyBy: date,
    interviewMinutes: z.number().int().min(10).max(20).default(15),
    evidenceRequiredFrom: z
      .number()
      .int()
      .min(MIN_REQUIRED_LEVEL)
      .max(MAX_REQUIRED_LEVEL)
      .nullable()
      .default(null),
  })
  .refine((v) => v.startsOn <= v.endsOn && v.endsOn <= v.verifyBy, {
    message: 'Dates must run in order: startsOn, endsOn, verifyBy',
  });

export const listCyclesQuery = z.object({
  status: z.enum(['scheduled', 'active', 'completed']).optional(),
  year: z.coerce.number().int().optional(),
});

export const calibrationSchema = z.object({
  note: z.string().trim().min(15, 'Write at least 15 characters').max(5000),
});
