import { z } from 'zod';

export const idParams = z.object({ id: z.uuid({ error: 'Invalid id' }) });
// A candidate's assessment link token (BE-006).
export const inviteParams = z.object({ invite_token: z.string().min(20).max(200) });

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

const since = z.iso.datetime({ offset: true }).optional();
const page = {
  limit: z.coerce.number().int().min(1).max(200).default(100),
  cursor: z.uuid({ error: 'Invalid cursor' }).optional(),
};

/** BE-021, BE-026. Library skills are published (active) or archived; none are drafts. */
export const skillsQuery = z.object({
  status: z
    .enum(['draft', 'awaiting_review', 'published', 'archived'], {
      error: 'status must be draft, awaiting_review, published or archived',
    })
    .optional(),
  q: z.string().trim().max(200).optional(),
  category: z.string().trim().max(60).optional(),
  updated_since: since,
  ...page,
});

/** BE-064. */
export const libraryQuery = z.object({ updated_since: since, ...page });

/** BE-066: the period (default the last 90 days) and what to narrow it to. */
export const insightsQuery = z.object({
  from: since,
  to: since,
  vacancy_id: z.uuid({ error: 'Invalid vacancy id' }).optional(),
  role_id: z.uuid({ error: 'Invalid role id' }).optional(),
});

/** BE-025. The AI service's names for job role statuses. */
export const rolesQuery = z.object({
  status: z
    .enum(['draft', 'awaiting_review', 'changes_requested', 'approved', 'published'], {
      error: 'status must be draft, awaiting_review, changes_requested, approved or published',
    })
    .optional(),
  updated_since: since,
  ...page,
});
