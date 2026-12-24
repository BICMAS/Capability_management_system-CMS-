import { z } from 'zod';

export const idParams = z.object({ id: z.uuid({ error: 'Invalid id' }) });

export const profileQuery = z.object({ version: z.string().max(64).optional() });

export const orgUnitsQuery = z.object({
  parent_id: z.uuid({ error: 'Invalid parent_id' }).optional(),
  updated_since: z.iso.datetime({ offset: true }).optional(),
});

/** A skillKey, as in role profiles and capabilities: "ref:<code>" or "name:<name>". */
export const skillParams = z.object({
  skillId: z
    .string()
    .trim()
    .max(300)
    .regex(/^(ref|name):\s*\S/i, { error: 'Skill id must be "ref:<code>" or "name:<name>"' }),
});

/** BE-040. skill_id is a comma-separated list of skillKeys. */
export const catalogueQuery = z.object({
  skill_id: z.string().trim().max(4000).optional(),
  status: z.enum(['active', 'retired'], { error: 'status must be active or retired' }).optional(),
  updated_since: z.iso.datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  cursor: z.uuid({ error: 'Invalid cursor' }).optional(),
});
