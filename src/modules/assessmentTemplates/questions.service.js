import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../utils/AppError.js';
import { RESPONSE_TYPES, DIFFICULTY_LEVELS, WRITTEN } from '../../lib/assessmentOptions.js';
import { checkSavedQuestion } from './questions.schemas.js';

const CORRECT_MARK = '(correct)';

const questionSelect = {
  id: true,
  templateId: true,
  position: true,
  title: true,
  text: true,
  responseType: true,
  competency: true,
  difficulty: true,
  rubric: true,
  createdAt: true,
  updatedAt: true,
  options: { select: { id: true, text: true, isCorrect: true }, orderBy: { position: 'asc' } },
};

const labelOf = (list, value) => list.find((o) => o.value === value)?.label ?? value;

/** Q01, Q02 ... from a question's place in the template (index from 0). */
export const questionCode = (index) => `Q${String(index + 1).padStart(2, '0')}`;

/** Adds the code, display labels, and "(correct)" in front of the keyed option. */
function present(question, index) {
  const { position: _position, ...rest } = question;
  return {
    ...rest,
    code: questionCode(index),
    number: index + 1,
    responseTypeLabel: labelOf(RESPONSE_TYPES, question.responseType),
    difficultyLabel: labelOf(DIFFICULTY_LEVELS, question.difficulty),
    options: question.options.map((o) => ({
      ...o,
      label: o.isCorrect ? `${CORRECT_MARK} ${o.text}` : o.text,
    })),
  };
}

const optionRows = (options) =>
  options.map((o, position) => ({ position, text: o.text, isCorrect: o.isCorrect }));

async function findTemplate(templateId) {
  const template = await prisma.assessmentTemplate.findUnique({
    where: { id: templateId },
    select: { id: true, status: true, competencies: true },
  });
  if (!template) throw AppError.notFound('Master template not found');
  return template;
}

/** Archived templates are read-only. */
async function editableTemplate(templateId) {
  const template = await findTemplate(templateId);
  if (template.status === 'ARCHIVED') {
    throw new AppError(409, 'TEMPLATE_ARCHIVED', 'Archived templates cannot be edited; restore it first');
  }
  return template;
}

/** The competency must be one of the template's target competencies (matched ignoring case). */
function competencyOf(template, competency) {
  const match = template.competencies.find((c) => c.toLowerCase() === competency.toLowerCase());
  if (!match) {
    throw new AppError(
      422,
      'UNKNOWN_COMPETENCY',
      `"${competency}" is not one of this template's target competencies`,
      { competencies: template.competencies },
    );
  }
  return match;
}

/** The template's questions in order, each with its index, for codes. */
async function orderedIds(templateId) {
  const rows = await prisma.assessmentQuestion.findMany({
    where: { templateId },
    select: { id: true },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
  });
  return rows.map((r) => r.id);
}

export async function listQuestions(templateId) {
  await findTemplate(templateId);
  const questions = await prisma.assessmentQuestion.findMany({
    where: { templateId },
    select: questionSelect,
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
  });
  return { questions: questions.map(present), nextCode: questionCode(questions.length) };
}

async function findQuestion(templateId, questionId) {
  const question = await prisma.assessmentQuestion.findFirst({
    where: { id: questionId, templateId },
    select: questionSelect,
  });
  if (!question) throw AppError.notFound('Question not found');
  return question;
}

async function presentInPlace(question) {
  const ids = await orderedIds(question.templateId);
  return present(question, ids.indexOf(question.id));
}

export async function getQuestion(templateId, questionId) {
  await findTemplate(templateId);
  return presentInPlace(await findQuestion(templateId, questionId));
}

/** Adds the question at the end of the template. */
export async function createQuestion(templateId, data) {
  const template = await editableTemplate(templateId);
  const competency = competencyOf(template, data.competency);
  const last = await prisma.assessmentQuestion.findFirst({
    where: { templateId },
    select: { position: true },
    orderBy: { position: 'desc' },
  });
  const question = await prisma.assessmentQuestion.create({
    data: {
      templateId,
      position: (last?.position ?? 0) + 1,
      title: data.title,
      text: data.text,
      responseType: data.responseType,
      competency,
      difficulty: data.difficulty,
      rubric: data.rubric,
      options: { create: optionRows(data.options) },
    },
    select: questionSelect,
  });
  return presentInPlace(question);
}

/** Sent options replace all the existing ones. */
export async function updateQuestion(templateId, questionId, data) {
  const template = await editableTemplate(templateId);
  const current = await findQuestion(templateId, questionId);
  const responseType = data.responseType ?? current.responseType;
  // A written question has no options, so changing a question to written removes them.
  const written = responseType === WRITTEN;
  checkSavedQuestion({
    responseType,
    rubric: data.rubric ?? current.rubric,
    optionCount: data.options?.length ?? current.options.length,
  });
  const { options, competency, ...rest } = data;
  const question = await prisma.assessmentQuestion.update({
    where: { id: questionId },
    data: {
      ...rest,
      ...(competency !== undefined && { competency: competencyOf(template, competency) }),
      ...(written
        ? { options: { deleteMany: {} } }
        : options && { options: { deleteMany: {}, create: optionRows(options) } }),
    },
    select: questionSelect,
  });
  return presentInPlace(question);
}

export async function deleteQuestion(templateId, questionId) {
  await editableTemplate(templateId);
  await findQuestion(templateId, questionId);
  await prisma.assessmentQuestion.delete({ where: { id: questionId } });
}

/** questionIds must list every question of the template exactly once, in the new order. */
export async function reorderQuestions(templateId, questionIds) {
  await editableTemplate(templateId);
  const current = await orderedIds(templateId);
  const same =
    questionIds.length === current.length &&
    new Set(questionIds).size === current.length &&
    questionIds.every((id) => current.includes(id));
  if (!same) {
    throw AppError.badRequest('questionIds must list every question of this template exactly once');
  }
  await prisma.$transaction(
    questionIds.map((id, index) =>
      prisma.assessmentQuestion.update({ where: { id }, data: { position: index + 1 } }),
    ),
  );
  return listQuestions(templateId);
}
