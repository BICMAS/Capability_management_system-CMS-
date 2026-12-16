import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../utils/AppError.js';
import { isUniqueViolation } from '../../utils/prismaErrors.js';
import {
  ASSESSMENT_TYPES,
  ROLE_FAMILIES,
  PROFICIENCY_LEVELS,
  RESPONSE_TYPES,
  DIFFICULTY_LEVELS,
} from '../../lib/assessmentOptions.js';

const templateSelect = {
  id: true,
  name: true,
  purpose: true,
  assessmentType: true,
  roleFamily: true,
  targetProficiency: true,
  durationMinutes: true,
  competencies: true,
  status: true,
  publishedAt: true,
  createdAt: true,
  updatedAt: true,
  createdBy: { select: { id: true, firstName: true, lastName: true } },
  _count: { select: { questions: true } },
};

const labelOf = (list, value) => list.find((o) => o.value === value)?.label ?? value;

/** Adds display labels next to the stored codes. */
function present(template) {
  const { createdBy, _count, ...rest } = template;
  return {
    ...rest,
    assessmentTypeLabel: labelOf(ASSESSMENT_TYPES, template.assessmentType),
    roleFamilyLabel: labelOf(ROLE_FAMILIES, template.roleFamily),
    targetProficiencyLabel: labelOf(PROFICIENCY_LEVELS, template.targetProficiency),
    questionCount: _count?.questions ?? 0,
    createdBy: createdBy && { id: createdBy.id, name: `${createdBy.firstName} ${createdBy.lastName}` },
  };
}

const nameTaken = (name) =>
  new AppError(409, 'TEMPLATE_NAME_TAKEN', `A master template named "${name}" already exists`);

export function getOptions() {
  return {
    assessmentTypes: ASSESSMENT_TYPES,
    roleFamilies: ROLE_FAMILIES,
    proficiencyLevels: PROFICIENCY_LEVELS,
    responseTypes: RESPONSE_TYPES,
    difficultyLevels: DIFFICULTY_LEVELS,
  };
}

export async function listTemplates({ search, status, assessmentType, roleFamily }) {
  const where = {
    ...(status && { status }),
    ...(assessmentType && { assessmentType }),
    ...(roleFamily && { roleFamily }),
    ...(search && {
      OR: [
        { name: { contains: search, mode: 'insensitive' } },
        { purpose: { contains: search, mode: 'insensitive' } },
      ],
    }),
  };
  const [templates, groups] = await Promise.all([
    prisma.assessmentTemplate.findMany({ where, select: templateSelect, orderBy: { updatedAt: 'desc' } }),
    prisma.assessmentTemplate.groupBy({ by: ['status'], _count: { _all: true } }),
  ]);
  const summary = { total: 0, draft: 0, published: 0, archived: 0 };
  for (const g of groups) {
    summary[g.status.toLowerCase()] = g._count._all;
    summary.total += g._count._all;
  }
  return { templates: templates.map(present), summary };
}

async function findTemplate(id) {
  const template = await prisma.assessmentTemplate.findUnique({ where: { id }, select: templateSelect });
  if (!template) throw AppError.notFound('Master template not found');
  return template;
}

export async function getTemplate(id) {
  return present(await findTemplate(id));
}

/** New templates always start as drafts. */
export async function createTemplate(createdById, data) {
  try {
    const template = await prisma.assessmentTemplate.create({
      data: { ...data, createdById },
      select: templateSelect,
    });
    return present(template);
  } catch (err) {
    if (isUniqueViolation(err)) throw nameTaken(data.name);
    throw err;
  }
}

/** Archived templates are read-only; restore one to a draft first. */
export async function updateTemplate(id, data) {
  const current = await findTemplate(id);
  if (current.status === 'ARCHIVED') {
    throw new AppError(409, 'TEMPLATE_ARCHIVED', 'Archived templates cannot be edited; restore it first');
  }
  try {
    return present(await prisma.assessmentTemplate.update({ where: { id }, data, select: templateSelect }));
  } catch (err) {
    if (isUniqueViolation(err)) throw nameTaken(data.name);
    throw err;
  }
}

const TRANSITIONS = {
  publish: { from: ['DRAFT'], to: 'PUBLISHED' },
  archive: { from: ['DRAFT', 'PUBLISHED'], to: 'ARCHIVED' },
  restore: { from: ['ARCHIVED'], to: 'DRAFT' },
};

/** publish: DRAFT -> PUBLISHED; archive: DRAFT/PUBLISHED -> ARCHIVED; restore: ARCHIVED -> DRAFT. */
export async function changeStatus(id, action) {
  const { from, to } = TRANSITIONS[action];
  const current = await findTemplate(id);
  if (!from.includes(current.status)) {
    throw new AppError(409, 'INVALID_STATUS', `Cannot ${action} a ${current.status.toLowerCase()} template`);
  }
  if (action === 'publish' && current.competencies.length === 0) {
    throw new AppError(422, 'NO_COMPETENCIES', 'Add at least one target competency before publishing');
  }
  if (action === 'publish' && (current._count?.questions ?? 0) === 0) {
    throw new AppError(422, 'NO_QUESTIONS', 'Add at least one question before publishing');
  }
  const data = { status: to, ...(action === 'publish' && { publishedAt: new Date() }) };
  return present(await prisma.assessmentTemplate.update({ where: { id }, data, select: templateSelect }));
}

/** Only drafts can be deleted; published templates may already be in use, so archive those. */
export async function deleteTemplate(id) {
  const current = await findTemplate(id);
  if (current.status !== 'DRAFT') {
    throw new AppError(409, 'TEMPLATE_NOT_DRAFT', 'Only draft templates can be deleted; archive it instead');
  }
  await prisma.assessmentTemplate.delete({ where: { id } });
}
