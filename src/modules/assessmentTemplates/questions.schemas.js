import { z } from 'zod';

import { RESPONSE_TYPES, DIFFICULTY_LEVELS, values } from '../../lib/assessmentOptions.js';

export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 10;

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
 * spaces), exactly one marked correct. True / false questions have exactly two.
 */
const optionsField = z
  .array(optionSchema, { error: 'Add the answer options' })
  .min(MIN_OPTIONS, `Add at least ${MIN_OPTIONS} answer options`)
  .max(MAX_OPTIONS, `Add at most ${MAX_OPTIONS} answer options`)
  .superRefine((options, ctx) => {
    const seen = new Map();
    options.forEach((option, index) => {
      const key = option.text.replace(/\s+/g, ' ').toLowerCase();
      if (seen.has(key)) {
        ctx.addIssue({
          code: 'custom',
          path: [index, 'text'],
          message: `Option ${index + 1} repeats option ${seen.get(key) + 1}`,
        });
      } else seen.set(key, index);
    });
    const correct = options.filter((o) => o.isCorrect).length;
    if (correct !== 1) {
      ctx.addIssue({
        code: 'custom',
        message: correct === 0 ? 'Select the correct answer' : 'Only one option can be the correct answer',
      });
    }
  });

const fields = {
  title: z.string().trim().min(3, 'Short title must be at least 3 characters').max(120),
  text: z.string().trim().min(10, 'Question text must be at least 10 characters').max(4000),
  responseType: z.enum(values(RESPONSE_TYPES), { error: 'Choose a response type' }),
  competency: z.string().trim().min(1, 'Choose a competency').max(60),
  difficulty: z.enum(values(DIFFICULTY_LEVELS), { error: 'Choose a difficulty' }),
  rubric: z.string().trim().max(4000),
  options: optionsField,
};

const trueFalseHasTwo = (v, ctx) => {
  if (v.responseType === 'TRUE_FALSE' && v.options && v.options.length !== 2) {
    ctx.addIssue({
      code: 'custom',
      path: ['options'],
      message: 'True / false questions have exactly 2 options',
    });
  }
};

export const createQuestionSchema = z
  .object({ ...fields, rubric: fields.rubric.default('') })
  .superRefine(trueFalseHasTwo);

export const updateQuestionSchema = z
  .object(Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, f.optional()])))
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Provide at least one field to update')
  .superRefine(trueFalseHasTwo);

export const reorderQuestionsSchema = z.object({
  questionIds: z.array(z.uuid({ error: 'Invalid question id' })).min(1),
});
