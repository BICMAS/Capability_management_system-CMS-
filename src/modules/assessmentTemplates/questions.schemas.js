import { z } from 'zod';

import {
  RESPONSE_TYPES,
  DIFFICULTY_LEVELS,
  AI_ROLEPLAY,
  markedByPerson,
  values,
} from '../../lib/assessmentOptions.js';
import { AppError } from '../../utils/AppError.js';

export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 10;
const MIN_RUBRIC = 10;
const WRITTEN_RUBRIC_MESSAGE =
  'Add a marking guide (at least 10 characters): written answers are marked against it';
const SCENARIO_MESSAGE = "Give the AI service's role-play scenario (scenarioId)";

export const questionParams = z.object({
  id: z.uuid({ error: 'Invalid id' }),
  questionId: z.uuid({ error: 'Invalid question id' }),
});

const optionSchema = z.object({
  text: z
    .string()
    .trim()
    .min(1, 'Option text is required')
    .max(500, 'Option text must be 500 characters or fewer'),
  isCorrect: z.boolean().default(false),
});

/**
 * Answer options, in display order: 2-10, none blank, no two the same (ignoring case and extra
 * spaces), exactly one marked correct. True / false questions have exactly two. Written questions
 * have none.
 */
const optionsField = z
  .array(optionSchema, { error: 'Add the answer options' })
  .max(MAX_OPTIONS, `Add at most ${MAX_OPTIONS} answer options`);

function checkOptions(options, ctx) {
  if (options.length < MIN_OPTIONS) {
    ctx.addIssue({
      code: 'custom',
      path: ['options'],
      message: `Add at least ${MIN_OPTIONS} answer options`,
    });
    return;
  }
  const seen = new Map();
  options.forEach((option, index) => {
    const key = option.text.replace(/\s+/g, ' ').toLowerCase();
    if (seen.has(key)) {
      ctx.addIssue({
        code: 'custom',
        path: ['options', index, 'text'],
        message: `Option ${index + 1} repeats option ${seen.get(key) + 1}`,
      });
    } else seen.set(key, index);
  });
  const correct = options.filter((o) => o.isCorrect).length;
  if (correct !== 1) {
    ctx.addIssue({
      code: 'custom',
      path: ['options'],
      message: correct === 0 ? 'Select the correct answer' : 'Only one option can be the correct answer',
    });
  }
}

const fields = {
  title: z.string().trim().min(3, 'Short title must be at least 3 characters').max(120),
  text: z.string().trim().min(10, 'Question text must be at least 10 characters').max(4000),
  responseType: z.enum(values(RESPONSE_TYPES), { error: 'Choose a response type' }),
  competency: z.string().trim().min(1, 'Choose a competency').max(60),
  difficulty: z.enum(values(DIFFICULTY_LEVELS), { error: 'Choose a difficulty' }),
  rubric: z.string().trim().max(4000),
  options: optionsField,
};

/** The options and rubric each response type needs. Checks only what was sent. */
const optionsFitType = (v, ctx) => {
  if (markedByPerson(v.responseType)) {
    if (v.options?.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['options'],
        message:
          v.responseType === AI_ROLEPLAY
            ? 'Role-play questions have no answer options'
            : 'Written questions have no answer options',
      });
    }
    if (v.rubric !== undefined && v.rubric.length < MIN_RUBRIC) {
      ctx.addIssue({ code: 'custom', path: ['rubric'], message: WRITTEN_RUBRIC_MESSAGE });
    }
    return;
  }
  if (!v.options) return;
  checkOptions(v.options, ctx);
  if (v.responseType === 'TRUE_FALSE' && v.options.length !== 2) {
    ctx.addIssue({
      code: 'custom',
      path: ['options'],
      message: 'True / false questions have exactly 2 options',
    });
  }
};

// Organisation assessments also take AI role-plays (BE-082), which name the AI service's scenario.
const orgFields = {
  ...fields,
  responseType: z.enum([...values(RESPONSE_TYPES), AI_ROLEPLAY], { error: 'Choose a response type' }),
  scenarioId: z.string().trim().min(1, SCENARIO_MESSAGE).max(200).nullable(),
};

const createSchema = (f) =>
  z
    .object({
      ...f,
      rubric: f.rubric.default(''),
      options: optionsField.default([]),
      ...(f.scenarioId && { scenarioId: f.scenarioId.default(null) }),
    })
    .superRefine(optionsFitType)
    .superRefine((v, ctx) => {
      if (!markedByPerson(v.responseType) && v.options.length === 0) {
        ctx.addIssue({ code: 'custom', path: ['options'], message: 'Add the answer options' });
      }
      if (f.scenarioId && v.responseType === AI_ROLEPLAY && !v.scenarioId) {
        ctx.addIssue({ code: 'custom', path: ['scenarioId'], message: SCENARIO_MESSAGE });
      }
    });

const updateSchema = (f) =>
  z
    .object(Object.fromEntries(Object.entries(f).map(([k, x]) => [k, x.optional()])))
    .refine((v) => Object.values(v).some((x) => x !== undefined), 'Provide at least one field to update')
    .superRefine((v, ctx) => {
      // Without the type, options sent must still be a valid set; the service checks the rest.
      if (v.responseType === undefined && v.options?.length) checkOptions(v.options, ctx);
      else optionsFitType(v, ctx);
    });

export const createQuestionSchema = createSchema(fields);
export const updateQuestionSchema = updateSchema(fields);
export const createOrgQuestionSchema = createSchema(orgFields);
export const updateOrgQuestionSchema = updateSchema(orgFields);

/**
 * Checks a question as it will be saved (current values with the changes applied), for the rules the
 * request alone cannot show: a written question needs a marking guide; others need their options.
 */
export function checkSavedQuestion({ responseType, rubric, optionCount, scenarioId }) {
  if (markedByPerson(responseType)) {
    if ((rubric ?? '').trim().length < MIN_RUBRIC) throw AppError.badRequest(WRITTEN_RUBRIC_MESSAGE);
    if (responseType === AI_ROLEPLAY && !scenarioId) throw AppError.badRequest(SCENARIO_MESSAGE);
    return;
  }
  if (optionCount < MIN_OPTIONS) throw AppError.badRequest('Add the answer options');
  if (responseType === 'TRUE_FALSE' && optionCount !== 2) {
    throw AppError.badRequest('True / false questions have exactly 2 options');
  }
}

export const reorderQuestionsSchema = z.object({
  questionIds: z.array(z.uuid({ error: 'Invalid question id' })).min(1),
});
