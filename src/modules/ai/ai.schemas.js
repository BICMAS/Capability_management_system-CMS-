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
