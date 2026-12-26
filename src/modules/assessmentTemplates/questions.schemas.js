import { z } from 'zod';

import { RESPONSE_TYPES, DIFFICULTY_LEVELS, WRITTEN, values } from '../../lib/assessmentOptions.js';
import { AppError } from '../../utils/AppError.js';

export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 10;
const MIN_RUBRIC = 10;
const WRITTEN_RUBRIC_MESSAGE =
  'Add a marking guide (at least 10 characters): written answers are marked against it';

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
  if (v.responseType === WRITTEN) {
    if (v.options?.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['options'],
        message: 'Written questions have no answer options',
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

export const createQuestionSchema = z
  .object({ ...fields, rubric: fields.rubric.default(''), options: optionsField.default([]) })
  .superRefine(optionsFitType)
  .superRefine((v, ctx) => {
    if (v.responseType !== WRITTEN && v.options.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['options'], message: 'Add the answer options' });
    }
  });

export const updateQuestionSchema = z
  .object(Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, f.optional()])))
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Provide at least one field to update')
  .superRefine((v, ctx) => {
    // Without the type, options sent must still be a valid set; the service checks the rest.
    if (v.responseType === undefined && v.options?.length) checkOptions(v.options, ctx);
    else optionsFitType(v, ctx);
  });

/**
 * Checks a question as it will be saved (current values with the changes applied), for the rules the
 * request alone cannot show: a written question needs a marking guide; others need their options.
 */
export function checkSavedQuestion({ responseType, rubric, optionCount }) {
  if (responseType === WRITTEN) {
    if ((rubric ?? '').trim().length < MIN_RUBRIC) throw AppError.badRequest(WRITTEN_RUBRIC_MESSAGE);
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
