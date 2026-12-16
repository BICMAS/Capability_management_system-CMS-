import * as service from './questions.service.js';

export async function list(req, res) {
  res.json(await service.listQuestions(req.validated.params.id));
}

export async function get(req, res) {
  const { id, questionId } = req.validated.params;
  res.json({ question: await service.getQuestion(id, questionId) });
}

export async function create(req, res) {
  const question = await service.createQuestion(req.validated.params.id, req.body);
  req.log.info({ templateId: question.templateId, questionId: question.id }, 'Template question added');
  res.status(201).json({ question });
}

export async function update(req, res) {
  const { id, questionId } = req.validated.params;
  res.json({ question: await service.updateQuestion(id, questionId, req.body) });
}

export async function remove(req, res) {
  const { id, questionId } = req.validated.params;
  await service.deleteQuestion(id, questionId);
  req.log.info({ templateId: id, questionId }, 'Template question deleted');
  res.status(204).end();
}

export async function reorder(req, res) {
  res.json(await service.reorderQuestions(req.validated.params.id, req.body.questionIds));
}
