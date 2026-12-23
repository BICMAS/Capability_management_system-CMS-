import { z } from 'zod';

/**
 * Bodies the app sends when someone accepts an AI development plan (BE-052) or an adjustment to
 * one (BE-053). They follow the AI service's field names (snake_case). Unknown fields are ignored.
 */

const date = z.iso.date({ error: 'Use a date like 2026-01-31' });
const text = (max) => z.string().trim().min(1).max(max);
const skillId = z
  .string()
  .trim()
  .max(300)
  .regex(/^(ref|name):\s*\S/, 'Use a skill key such as ref:SCTY or name:customer focus');
const level = z.number().int().min(1).max(7);
const ids = z.array(z.string().max(200)).max(50).optional();

export const source = z.object({
  type: z.enum(['manual', 'ai', 'ai_edited']),
  draft_id: z.string().max(200).nullish(),
  model: z.string().max(200).nullish(),
  prompt_version: z.string().max(200).nullish(),
});

/** An action in a saved plan (dated) or in an adjustment (due in N days from when it is accepted). */
const action = z.object({
  type: text(40),
  title: text(200),
  description: z.string().max(2000).nullish(),
  catalogue_item_id: z.uuid({ error: 'Invalid catalogue item id' }).nullish(),
  scenario_id: z.string().max(200).nullish(),
  success_indicator_ids: ids,
  due_date: date.nullish(),
  due_in_days: z.number().int().min(1).max(365).nullish(),
});

const goal = z.object({
  skill_id: skillId,
  skill_name: z.string().max(300).nullish(),
  from_level: z.number().int().min(0).max(7),
  to_level: level,
  priority: z.string().max(40).nullish(),
  objective: text(1000),
  due_date: date.nullish(),
  expected_outcomes: z.array(z.string().max(1000)).max(20).optional(),
  evidence_expectations: z.array(z.string().max(1000)).max(20).optional(),
  success_indicator_ids: ids,
  milestones: z
    .array(z.object({ title: text(200), due_date: date.nullish(), measure: z.string().max(1000).nullish() }))
    .max(20)
    .optional(),
  actions: z.array(action).max(10),
});

// POST /development-plans  (BE-052)
export const createPlanSchema = z
  .object({
    employee_id: z.uuid({ error: 'Invalid employee id' }),
    owner_id: z.uuid({ error: 'Invalid owner id' }).nullish(),
    role_id: z.uuid({ error: 'Invalid role id' }).nullish(),
    role_profile_version: z.string().max(200).nullish(),
    start_date: date,
    end_date: date,
    objectives: z.array(z.string().max(1000)).max(20).optional(),
    goals: z.array(goal).min(1, 'Add at least one goal').max(20),
    source: source.optional(),
  })
  .refine((b) => b.start_date <= b.end_date, {
    message: 'start_date must be on or before end_date',
    path: ['end_date'],
  });

// PATCH /development-plans/:id  (BE-053)
const change = z
  .object({
    op: z.enum([
      'add_goal',
      'remove_goal',
      'update_goal',
      'add_action',
      'remove_action',
      'update_action',
      'mark_goal_complete',
    ]),
    goal_ref: text(200),
    action_ref: z.string().max(200).nullish(),
    goal: goal.nullish(),
    action: action.nullish(),
    reason: z.string().max(1000).default(''),
  })
  .superRefine((c, ctx) => {
    const needs = (field, ops) => {
      if (ops.includes(c.op) && !c[field])
        ctx.addIssue({ code: 'custom', path: [field], message: `${c.op} needs ${field}` });
    };
    needs('goal', ['add_goal', 'update_goal']);
    needs('action', ['add_action', 'update_action']);
    needs('action_ref', ['remove_action', 'update_action']);
  });

export const adjustPlanSchema = z.object({
  changes: z.array(change).min(1, 'Add at least one change').max(50),
  source: source.optional(),
});

// GET /api/ai/v1/development-plans?employee_id=&status=  (BE-050)
export const plansQuery = z.object({
  employee_id: z.uuid({ error: 'Invalid employee id' }),
  status: z.enum(['draft', 'active', 'completed', 'archived']).optional(),
});
