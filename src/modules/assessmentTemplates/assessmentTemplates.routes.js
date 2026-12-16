import { Router } from 'express';

import { validate } from '../../middleware/validate.js';
import { authenticate, requireSuperAdmin } from '../../middleware/auth.js';
import {
  idParams,
  createTemplateSchema,
  updateTemplateSchema,
  listTemplatesQuery,
} from './assessmentTemplates.schemas.js';
import {
  questionParams,
  createQuestionSchema,
  updateQuestionSchema,
  reorderQuestionsSchema,
} from './questions.schemas.js';
import * as controller from './assessmentTemplates.controller.js';
import * as questions from './questions.controller.js';

// Assessment management: master templates, shared by every organisation. Super admin only.
export const assessmentTemplateRouter = Router();
assessmentTemplateRouter.use(authenticate, requireSuperAdmin);

// GET /api/v1/assessment-templates/options
//   -> { assessmentTypes, roleFamilies, proficiencyLevels, responseTypes, difficultyLevels }
assessmentTemplateRouter.get('/options', controller.options);

// GET /api/v1/assessment-templates?search=&status=&assessmentType=&roleFamily= -> { templates, summary }
assessmentTemplateRouter.get('/', validate({ query: listTemplatesQuery }), controller.list);

// GET /api/v1/assessment-templates/:id -> { template }
assessmentTemplateRouter.get('/:id', validate({ params: idParams }), controller.get);

// POST /api/v1/assessment-templates -> 201 { template }  (always a draft)
assessmentTemplateRouter.post('/', validate({ body: createTemplateSchema }), controller.create);

// PATCH /api/v1/assessment-templates/:id -> { template }  (409 TEMPLATE_ARCHIVED when archived)
assessmentTemplateRouter.patch(
  '/:id',
  validate({ params: idParams, body: updateTemplateSchema }),
  controller.update,
);

// POST /api/v1/assessment-templates/:id/publish | archive | restore -> { template }
for (const action of ['publish', 'archive', 'restore']) {
  assessmentTemplateRouter.post(
    `/:id/${action}`,
    validate({ params: idParams }),
    controller.changeStatus(action),
  );
}

// DELETE /api/v1/assessment-templates/:id -> 204  (drafts only; 409 TEMPLATE_NOT_DRAFT otherwise)
assessmentTemplateRouter.delete('/:id', validate({ params: idParams }), controller.remove);

// Questions. Codes (Q01, Q02 ...) follow the order. Archived templates answer 409 TEMPLATE_ARCHIVED.
// GET /api/v1/assessment-templates/:id/questions -> { questions, nextCode }
assessmentTemplateRouter.get('/:id/questions', validate({ params: idParams }), questions.list);

// POST /api/v1/assessment-templates/:id/questions
//   { title, text, responseType, competency, difficulty, rubric?, options: [{ text, isCorrect }] } -> 201 { question }
assessmentTemplateRouter.post(
  '/:id/questions',
  validate({ params: idParams, body: createQuestionSchema }),
  questions.create,
);

// PUT /api/v1/assessment-templates/:id/questions/order  { questionIds } -> { questions, nextCode }
assessmentTemplateRouter.put(
  '/:id/questions/order',
  validate({ params: idParams, body: reorderQuestionsSchema }),
  questions.reorder,
);

// GET /api/v1/assessment-templates/:id/questions/:questionId -> { question }
assessmentTemplateRouter.get(
  '/:id/questions/:questionId',
  validate({ params: questionParams }),
  questions.get,
);

// PATCH /api/v1/assessment-templates/:id/questions/:questionId -> { question }  (options replace all)
assessmentTemplateRouter.patch(
  '/:id/questions/:questionId',
  validate({ params: questionParams, body: updateQuestionSchema }),
  questions.update,
);

// DELETE /api/v1/assessment-templates/:id/questions/:questionId -> 204
assessmentTemplateRouter.delete(
  '/:id/questions/:questionId',
  validate({ params: questionParams }),
  questions.remove,
);
