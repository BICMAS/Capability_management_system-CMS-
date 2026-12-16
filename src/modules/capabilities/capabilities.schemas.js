import { z } from 'zod';
import { MAX_LEVEL, MIN_LEVEL } from '../../lib/skillKey.js';

export const memberParams = z.object({ employeeId: z.uuid({ error: 'Invalid employee id' }) });

const skillKeyField = z.string().trim().min(1).max(300);
const levelField = z
  .number({ error: 'Level must be a number' })
  .int()
  .min(MIN_LEVEL, `Level must be ${MIN_LEVEL}-${MAX_LEVEL}`)
  .max(MAX_LEVEL, `Level must be ${MIN_LEVEL}-${MAX_LEVEL}`);

/** One entry per skill; the last entry wins if a skill is sent twice. */
const uniqueBySkill = (list) => [...new Map(list.map((e) => [e.skillKey, e])).values()];

export const verifySchema = z.object({
  decisions: z
    .array(z.object({ skillKey: skillKeyField, verifiedLevel: levelField }))
    .min(1, 'Provide at least one decision')
    .max(200)
    .transform(uniqueBySkill),
});

export const selfAssessmentSchema = z.object({
  skills: z
    .array(z.object({ skillKey: skillKeyField, level: levelField }))
    .min(1, 'Provide at least one skill')
    .max(200)
    .transform(uniqueBySkill),
});

export const overviewQuery = z.object({
  // Rows in "Critical Team Skill Gaps"; "all" for the full list.
  gapLimit: z.union([z.literal('all'), z.coerce.number().int().min(1).max(100)]).default(5),
});
