import { randomUUID } from 'node:crypto';
import { prisma } from '../../lib/prisma.js';
import { notify } from '../../lib/notify.js';
import { AppError } from '../../utils/AppError.js';
import {
  ASSESSMENT_TYPES,
  ROLE_FAMILIES,
  PROFICIENCY_LEVELS,
  RESPONSE_TYPES,
  DIFFICULTY_LEVELS,
  AI_ROLEPLAY,
  markedByPerson,
} from '../../lib/assessmentOptions.js';
import { questionCode } from '../assessmentTemplates/questions.service.js';
import { checkSavedQuestion } from '../assessmentTemplates/questions.schemas.js';
import { has, need, actorName, claim } from './common.js';
import { usable, saveVersion, pinBeforeRevising } from './assessmentVersions.js';
import { aiEvent } from '../../lib/aiEvents.js';

const labelOf = (list, value) =>
  value === AI_ROLEPLAY ? 'AI role-play' : (list.find((o) => o.value === value)?.label ?? value);
const EDITABLE = ['draft', 'returned'];

const questionInclude = {
  options: { select: { id: true, text: true, isCorrect: true }, orderBy: { position: 'asc' } },
};

export function presentQuestion(q, index) {
  return {
    id: q.id,
    code: questionCode(index),
    number: index + 1,
    title: q.title,
    text: q.text,
    responseType: q.responseType,
    responseTypeLabel: labelOf(RESPONSE_TYPES, q.responseType),
    competency: q.competency,
    difficulty: q.difficulty,
    difficultyLabel: labelOf(DIFFICULTY_LEVELS, q.difficulty),
    rubric: q.rubric,
    // For an AI role-play: the AI service's scenario (null for other questions).
    scenarioId: q.scenarioId ?? null,
    // Where it came from (AI draft or master template); null when written by a person here.
    origin: q.origin ?? null,
    options: q.options.map((o) => ({ ...o, label: o.isCorrect ? `(correct) ${o.text}` : o.text })),
    // The approver's decision on this question in the current review (null: not reviewed).
    review: q.reviewDecision
      ? {
          decision: q.reviewDecision,
          comment: q.reviewComment,
          reviewer: q.reviewedById ? { id: q.reviewedById, name: q.reviewedByName } : null,
          at: q.reviewedAt,
        }
      : null,
  };
}

const REVIEW_DECISIONS = ['approved', 'returned', 'rejected'];
const NO_REVIEW = {
  reviewDecision: null,
  reviewComment: null,
  reviewedById: null,
  reviewedByName: null,
  reviewedAt: null,
};

const reviewSummary = (questions) => ({
  ...Object.fromEntries(
    REVIEW_DECISIONS.map((d) => [d, questions.filter((q) => q.reviewDecision === d).length]),
  ),
  pending: questions.filter((q) => !q.reviewDecision).length,
});

function present(a, questions) {
  return {
    id: a.id,
    name: a.name,
    purpose: a.purpose,
    assessmentType: a.assessmentType,
    assessmentTypeLabel: labelOf(ASSESSMENT_TYPES, a.assessmentType),
    roleFamily: a.roleFamily,
    roleFamilyLabel: labelOf(ROLE_FAMILIES, a.roleFamily),
    targetProficiency: a.targetProficiency,
    targetProficiencyLabel: labelOf(PROFICIENCY_LEVELS, a.targetProficiency),
    durationMinutes: a.durationMinutes,
    competencies: a.competencies,
    passMark: a.passMark,
    status: a.status,
    // The latest approved version (0: never approved); while revising, that version stays in use.
    version: a.version,
    revising: a.version > 0 && a.status !== 'approved' && a.status !== 'retired',
    returnNote: a.returnNote,
    sourceTemplateId: a.sourceTemplateId,
    // The job roles this assessment is for.
    jobRoles: (a.roles ?? []).map((r) => r.jobRole),
    submittedAt: a.submittedAt,
    decidedAt: a.decidedAt,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    questionCount: a._count?.questions ?? questions?.length ?? 0,
    ...(questions && { questions: questions.map(presentQuestion), review: reviewSummary(questions) }),
  };
}

const rolesInclude = {
  roles: { select: { jobRole: { select: { id: true, title: true } } }, orderBy: { createdAt: 'asc' } },
};

async function find(auth, id) {
  const a = await prisma.orgAssessment.findFirst({
    where: { id, organisationId: auth.organisationId },
    include: { _count: { select: { questions: true } }, ...rolesInclude },
  });
  if (!a) throw AppError.notFound('Assessment not found');
  return a;
}

async function editable(auth, id) {
  const a = await find(auth, id);
  if (!EDITABLE.includes(a.status)) {
    throw new AppError(409, 'NOT_EDITABLE', 'Only draft or returned assessments can be changed');
  }
  return a;
}

const orderedQuestions = (assessmentId) =>
  prisma.orgAssessmentQuestion.findMany({
    where: { assessmentId },
    include: questionInclude,
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
  });

/** Published master templates the organisation can start from. */
export async function listTemplates({ search, assessmentType, roleFamily }) {
  const templates = await prisma.assessmentTemplate.findMany({
    where: {
      status: 'PUBLISHED',
      ...(assessmentType && { assessmentType }),
      ...(roleFamily && { roleFamily }),
      ...(search && { name: { contains: search, mode: 'insensitive' } }),
    },
    include: { _count: { select: { questions: true } } },
    orderBy: { name: 'asc' },
  });
  return { templates: templates.map((t) => presentTemplate(t, t._count.questions)) };
}

const presentTemplate = (t, questionCount) => ({
  id: t.id,
  name: t.name,
  purpose: t.purpose,
  assessmentType: t.assessmentType,
  assessmentTypeLabel: labelOf(ASSESSMENT_TYPES, t.assessmentType),
  roleFamily: t.roleFamily,
  roleFamilyLabel: labelOf(ROLE_FAMILIES, t.roleFamily),
  targetProficiency: t.targetProficiency,
  durationMinutes: t.durationMinutes,
  competencies: t.competencies,
  questionCount,
});

/**
 * A published master template with its questions, to look at before copying it. Copying brings the
 * answer keys and marking guides along, so they are shown too. Drafts and archived templates are
 * not found.
 */
export async function getTemplate(id) {
  const t = await prisma.assessmentTemplate.findUnique({
    where: { id },
    include: { questions: { include: { options: true }, orderBy: { position: 'asc' } } },
  });
  if (!t || t.status !== 'PUBLISHED') throw AppError.notFound('Template not found');
  return {
    ...presentTemplate(t, t.questions.length),
    questions: t.questions.map((q, index) => ({
      id: q.id,
      code: questionCode(index),
      number: index + 1,
      title: q.title,
      text: q.text,
      responseType: q.responseType,
      responseTypeLabel: labelOf(RESPONSE_TYPES, q.responseType),
      competency: q.competency,
      difficulty: q.difficulty,
      difficultyLabel: labelOf(DIFFICULTY_LEVELS, q.difficulty),
      rubric: q.rubric,
      options: [...q.options]
        .sort((x, y) => x.position - y.position)
        .map((o) => ({ id: o.id, text: o.text, isCorrect: o.isCorrect })),
    })),
  };
}

export async function list(auth, { status, search, assessmentType, jobRoleId }) {
  const rows = await prisma.orgAssessment.findMany({
    where: {
      organisationId: auth.organisationId,
      ...(status && { status }),
      ...(assessmentType && { assessmentType }),
      ...(jobRoleId && { roles: { some: { jobRoleId } } }),
      ...(search && { name: { contains: search, mode: 'insensitive' } }),
    },
    include: { _count: { select: { questions: true } }, ...rolesInclude },
    orderBy: { updatedAt: 'desc' },
  });
  const counts = Object.fromEntries(
    ['draft', 'awaiting_approval', 'returned', 'approved', 'retired'].map((s) => [s, 0]),
  );
  const all = await prisma.orgAssessment.groupBy({
    by: ['status'],
    where: { organisationId: auth.organisationId },
    _count: true,
  });
  for (const g of all) counts[g.status] = g._count;
  return { assessments: rows.map((a) => present(a)), counts };
}

export async function get(auth, id) {
  const a = await find(auth, id);
  return present(a, await orderedQuestions(a.id));
}

/** Creates an assessment, either blank or copied (with its questions) from a published master template. */
/** Checks the job roles are the organisation's; returns the link rows to create. */
async function roleLinks(auth, jobRoleIds) {
  const ids = [...new Set(jobRoleIds)];
  if (!ids.length) return [];
  const found = await prisma.jobRole.count({
    where: { id: { in: ids }, organisationId: auth.organisationId },
  });
  if (found !== ids.length)
    throw new AppError(422, 'UNKNOWN_JOB_ROLE', 'Choose job roles in your organisation');
  return ids.map((jobRoleId) => ({ jobRoleId }));
}

export async function create(auth, { templateId, jobRoleIds = [], ...data }) {
  need(auth, 'recruitment.manage');
  const roles = await roleLinks(auth, jobRoleIds);
  let base = data;
  let questions = [];
  let templateName = null;
  if (templateId) {
    const t = await prisma.assessmentTemplate.findUnique({
      where: { id: templateId },
      include: { questions: { include: { options: true }, orderBy: { position: 'asc' } } },
    });
    if (!t || t.status !== 'PUBLISHED') {
      throw new AppError(422, 'UNKNOWN_TEMPLATE', 'Choose a published master template');
    }
    base = {
      name: data.name ?? t.name,
      purpose: data.purpose ?? t.purpose,
      assessmentType: data.assessmentType ?? t.assessmentType,
      roleFamily: data.roleFamily ?? t.roleFamily,
      targetProficiency: data.targetProficiency ?? t.targetProficiency,
      durationMinutes: data.durationMinutes ?? t.durationMinutes,
      competencies: data.competencies ?? t.competencies,
      passMark: data.passMark ?? null,
    };
    questions = t.questions;
    templateName = t.name;
  } else {
    for (const field of ['name', 'assessmentType', 'roleFamily', 'targetProficiency']) {
      if (!data[field]) throw AppError.badRequest(`${field} is required unless you start from a template`);
    }
  }
  const a = await prisma.orgAssessment.create({
    data: {
      organisationId: auth.organisationId,
      sourceTemplateId: templateId ?? null,
      name: base.name,
      purpose: base.purpose ?? '',
      assessmentType: base.assessmentType,
      roleFamily: base.roleFamily,
      targetProficiency: base.targetProficiency,
      durationMinutes: base.durationMinutes ?? 30,
      competencies: base.competencies ?? [],
      passMark: base.passMark ?? null,
      createdById: auth.userId,
      roles: { create: roles },
      questions: {
        create: questions.map((q, position) => ({
          position,
          title: q.title,
          text: q.text,
          responseType: q.responseType,
          competency: q.competency,
          difficulty: q.difficulty,
          rubric: q.rubric,
          origin: { kind: 'template', source: `${templateName} ${questionCode(position)}` },
          options: {
            create: [...q.options]
              .sort((x, y) => x.position - y.position)
              .map((o, i) => ({ position: i, text: o.text, isCorrect: o.isCorrect })),
          },
        })),
      },
    },
  });
  return get(auth, a.id);
}

/**
 * Changes a draft or returned assessment. Linked roles alone can change at any time before it is
 * retired, since they change nothing a candidate or employee answers.
 */
export async function update(auth, id, { jobRoleIds, ...data }) {
  need(auth, 'recruitment.manage');
  const a = Object.keys(data).length ? await editable(auth, id) : await find(auth, id);
  if (a.status === 'retired')
    throw new AppError(409, 'NOT_EDITABLE', 'Retired assessments cannot be changed');
  if (data.competencies) {
    const used = await prisma.orgAssessmentQuestion.findMany({
      where: { assessmentId: a.id },
      select: { competency: true },
    });
    const keep = new Set(data.competencies.map((c) => c.toLowerCase()));
    const orphan = [...new Set(used.map((q) => q.competency))].filter((c) => !keep.has(c.toLowerCase()));
    if (orphan.length) {
      throw new AppError(409, 'COMPETENCY_IN_USE', 'Questions still use these competencies', {
        competencies: orphan,
      });
    }
  }
  const roles = jobRoleIds && (await roleLinks(auth, jobRoleIds));
  await prisma.$transaction([
    ...(Object.keys(data).length ? [prisma.orgAssessment.update({ where: { id: a.id }, data })] : []),
    ...(roles
      ? [
          prisma.orgAssessmentRole.deleteMany({ where: { assessmentId: a.id } }),
          prisma.orgAssessmentRole.createMany({ data: roles.map((r) => ({ ...r, assessmentId: a.id })) }),
        ]
      : []),
  ]);
  return get(auth, a.id);
}

export async function remove(auth, id) {
  need(auth, 'recruitment.manage');
  const a = await find(auth, id);
  if (a.status !== 'draft') {
    throw new AppError(409, 'NOT_DRAFT', 'Only drafts can be deleted; retire an approved assessment instead');
  }
  if (a.version > 0) {
    throw new AppError(409, 'HAS_VERSIONS', 'This assessment has approved versions; retire it instead');
  }
  await prisma.orgAssessment.delete({ where: { id: a.id } });
}

// --- Questions -------------------------------------------------------------------------------

function competencyOf(a, competency) {
  const match = a.competencies.find((c) => c.toLowerCase() === competency.toLowerCase());
  if (!match && a.competencies.length) {
    throw new AppError(
      422,
      'UNKNOWN_COMPETENCY',
      `"${competency}" is not one of this assessment's competencies`,
      {
        competencies: a.competencies,
      },
    );
  }
  return match ?? competency;
}

const optionRows = (options) =>
  options.map((o, position) => ({ position, text: o.text, isCorrect: o.isCorrect }));

export async function addQuestion(auth, id, q) {
  need(auth, 'recruitment.manage');
  const a = await editable(auth, id);
  const last = await prisma.orgAssessmentQuestion.findFirst({
    where: { assessmentId: a.id },
    orderBy: { position: 'desc' },
    select: { position: true },
  });
  const created = await prisma.orgAssessmentQuestion.create({
    data: {
      assessmentId: a.id,
      position: (last?.position ?? -1) + 1,
      title: q.title,
      text: q.text,
      responseType: q.responseType,
      competency: competencyOf(a, q.competency),
      difficulty: q.difficulty,
      rubric: q.rubric ?? '',
      scenarioId: q.responseType === AI_ROLEPLAY ? q.scenarioId : null,
      // Set when it is added (an AI draft, for example); editing the question keeps it.
      ...(q.origin && { origin: q.origin }),
      options: { create: optionRows(q.options) },
    },
  });
  const all = await orderedQuestions(a.id);
  const index = all.findIndex((x) => x.id === created.id);
  return presentQuestion(all[index], index);
}

async function question(a, questionId) {
  const q = await prisma.orgAssessmentQuestion.findFirst({ where: { id: questionId, assessmentId: a.id } });
  if (!q) throw AppError.notFound('Question not found');
  return q;
}

export async function updateQuestion(auth, id, questionId, { options, ...data }) {
  need(auth, 'recruitment.manage');
  const a = await editable(auth, id);
  const q = await question(a, questionId);
  const responseType = data.responseType ?? q.responseType;
  // A written question or role-play has no options, so changing a question to one removes them.
  const written = markedByPerson(responseType);
  // Only a role-play keeps a scenario.
  const scenarioId =
    responseType === AI_ROLEPLAY ? (data.scenarioId !== undefined ? data.scenarioId : q.scenarioId) : null;
  if (data.scenarioId !== undefined || scenarioId !== q.scenarioId) data.scenarioId = scenarioId;
  checkSavedQuestion({
    responseType,
    scenarioId,
    rubric: data.rubric ?? q.rubric,
    optionCount: options?.length ?? (await prisma.orgAssessmentOption.count({ where: { questionId } })),
  });
  await prisma.$transaction([
    prisma.orgAssessmentQuestion.update({
      where: { id: q.id },
      // A changed question needs a fresh review.
      data: {
        ...data,
        ...(data.competency && { competency: competencyOf(a, data.competency) }),
        ...NO_REVIEW,
      },
    }),
    ...(written
      ? [prisma.orgAssessmentOption.deleteMany({ where: { questionId: q.id } })]
      : options
        ? [
            prisma.orgAssessmentOption.deleteMany({ where: { questionId: q.id } }),
            prisma.orgAssessmentOption.createMany({
              data: optionRows(options).map((o) => ({ ...o, questionId: q.id })),
            }),
          ]
        : []),
  ]);
  const all = await orderedQuestions(a.id);
  const index = all.findIndex((x) => x.id === q.id);
  return presentQuestion(all[index], index);
}

export async function deleteQuestion(auth, id, questionId) {
  need(auth, 'recruitment.manage');
  const a = await editable(auth, id);
  const q = await question(a, questionId);
  await prisma.orgAssessmentQuestion.delete({ where: { id: q.id } });
}

export async function reorderQuestions(auth, id, questionIds) {
  need(auth, 'recruitment.manage');
  const a = await editable(auth, id);
  const current = await prisma.orgAssessmentQuestion.findMany({
    where: { assessmentId: a.id },
    select: { id: true },
  });
  const ids = new Set(current.map((q) => q.id));
  if (
    questionIds.length !== ids.size ||
    new Set(questionIds).size !== ids.size ||
    questionIds.some((q) => !ids.has(q))
  ) {
    throw AppError.badRequest('List every question of the assessment exactly once');
  }
  await prisma.$transaction(
    questionIds.map((qid, position) =>
      prisma.orgAssessmentQuestion.update({ where: { id: qid }, data: { position } }),
    ),
  );
  return get(auth, a.id);
}

// --- Workflow --------------------------------------------------------------------------------

/** Who can approve: recruitment.approve, but not their own submission (organisation admins can). */
export function checkApprover(auth, submittedById) {
  need(auth, 'recruitment.approve');
  if (submittedById === auth.userId && !auth.isOrgAdmin) {
    throw new AppError(403, 'OWN_SUBMISSION', 'Someone else must approve what you submitted');
  }
}

export async function approvers(organisationId, exceptUserId) {
  const users = await prisma.user.findMany({
    where: {
      organisationId,
      isActive: true,
      id: { not: exceptUserId },
      role: { is: { OR: [{ isSystem: true }, { permissions: { has: 'recruitment.approve' } }] } },
    },
    select: { id: true },
  });
  return users.map((u) => u.id);
}

export async function submit(auth, id) {
  need(auth, 'recruitment.manage');
  const a = await editable(auth, id);
  const n = await prisma.orgAssessmentQuestion.count({ where: { assessmentId: a.id } });
  if (n === 0) throw new AppError(422, 'NO_QUESTIONS', 'Add at least one question before submitting');
  await claim(
    'orgAssessment',
    a.id,
    EDITABLE,
    {
      status: 'awaiting_approval',
      submittedAt: new Date(),
      submittedById: auth.userId,
      returnNote: null,
    },
    'The assessment has already been submitted',
  );
  await notify(auth.organisationId, await approvers(auth.organisationId, auth.userId), {
    kind: 'recruitment_assessment_submitted',
    title: `${await actorName(auth.userId)} submitted "${a.name}" for approval`,
    link: `/recruitment/assessments/${a.id}`,
  });
  return get(auth, a.id);
}

/**
 * An approver's decision on one question while the assessment awaits approval. Returning or
 * rejecting a question needs a comment, and the assessment cannot then be approved until the
 * question is changed (which clears the decision) after being returned.
 */
export async function reviewQuestion(auth, id, questionId, { decision, comment }) {
  const a = await find(auth, id);
  if (a.status !== 'awaiting_approval') {
    throw new AppError(
      409,
      'NOT_AWAITING_APPROVAL',
      'Questions are reviewed while the assessment awaits approval',
    );
  }
  checkApprover(auth, a.submittedById);
  const q = await question(a, questionId);
  await prisma.orgAssessmentQuestion.update({
    where: { id: q.id },
    data: {
      reviewDecision: decision,
      reviewComment: comment || null,
      reviewedById: auth.userId,
      reviewedByName: await actorName(auth.userId),
      reviewedAt: new Date(),
    },
  });
  const all = await orderedQuestions(a.id);
  const index = all.findIndex((x) => x.id === q.id);
  return presentQuestion(all[index], index);
}

/** The person who submitted it (or the organisation admin) takes it back to draft before a decision. */
export async function withdraw(auth, id) {
  need(auth, 'recruitment.manage');
  const a = await find(auth, id);
  if (a.status !== 'awaiting_approval') {
    throw new AppError(409, 'NOT_AWAITING_APPROVAL', 'This assessment is not awaiting approval');
  }
  if (a.submittedById !== auth.userId && !auth.isOrgAdmin) {
    throw new AppError(403, 'NOT_SUBMITTER', 'Only the person who submitted it can withdraw it');
  }
  await claim(
    'orgAssessment',
    a.id,
    ['awaiting_approval'],
    { status: 'draft', submittedAt: null, submittedById: null },
    'Someone has already decided on this assessment',
  );
  await notify(auth.organisationId, await approvers(auth.organisationId, auth.userId), {
    kind: 'recruitment_assessment_withdrawn',
    title: `${await actorName(auth.userId)} withdrew "${a.name}" from approval`,
    link: `/recruitment/assessments/${a.id}`,
  });
  return get(auth, a.id);
}

export async function decide(auth, id, approve, note) {
  const a = await find(auth, id);
  if (a.status !== 'awaiting_approval') {
    throw new AppError(409, 'NOT_AWAITING_APPROVAL', 'This assessment is not awaiting approval');
  }
  checkApprover(auth, a.submittedById);
  if (approve) {
    const blocked = await prisma.orgAssessmentQuestion.count({
      where: { assessmentId: a.id, reviewDecision: { in: ['returned', 'rejected'] } },
    });
    if (blocked) {
      throw new AppError(
        409,
        'QUESTIONS_NOT_APPROVED',
        `${blocked} question${blocked === 1 ? ' is' : 's are'} returned or rejected; return the assessment instead`,
      );
    }
  }
  await claim(
    'orgAssessment',
    a.id,
    ['awaiting_approval'],
    {
      status: approve ? 'approved' : 'returned',
      returnNote: approve ? null : note,
      decidedAt: new Date(),
      decidedById: auth.userId,
    },
    'Someone else has already decided',
  );
  if (approve) {
    await saveVersion(auth, a.id, a.version + 1);
    await prisma.orgAssessment.update({
      where: { id: a.id },
      data: { version: a.version + 1, approvedPassMark: a.passMark },
      select: { id: true },
    });
    await libraryChanged(auth, a.id);
  }
  if (a.submittedById) {
    await notify(auth.organisationId, [a.submittedById], {
      kind: approve ? 'recruitment_assessment_approved' : 'recruitment_assessment_returned',
      title: approve ? `"${a.name}" was approved` : `"${a.name}" was returned: ${note}`,
      link: `/recruitment/assessments/${a.id}`,
    });
  }
  return get(auth, a.id);
}

/** Tells the AI service the library it indexes (BE-064) changed: approved, retired or restored. */
const libraryChanged = (auth, id) =>
  aiEvent(auth.organisationId, 'talent.library.updated', { type: 'assessment', id }, { assessment_id: id });

/** Approved assessments, including one being revised: nobody can be given it after this. */
export async function retire(auth, id) {
  need(auth, 'recruitment.manage');
  const a = await find(auth, id);
  if (!usable(a)) throw new AppError(409, 'NOT_APPROVED', 'Only approved assessments can be retired');
  await claim('orgAssessment', a.id, [a.status], { status: 'retired' }, 'Already retired');
  await libraryChanged(auth, a.id);
  return get(auth, a.id);
}

/**
 * Takes an approved assessment back to draft to change it. The latest approved version stays in use
 * for vacancies, invitations and employees until the revision is approved as the next version.
 */
export async function revise(auth, id) {
  need(auth, 'recruitment.manage');
  const a = await find(auth, id);
  if (a.status !== 'approved') {
    throw new AppError(409, 'NOT_APPROVED', 'Only an approved assessment can be revised');
  }
  await pinBeforeRevising(auth, a);
  // A revision is reviewed afresh.
  await prisma.orgAssessmentQuestion.updateMany({ where: { assessmentId: a.id }, data: NO_REVIEW });
  await claim(
    'orgAssessment',
    a.id,
    ['approved'],
    { status: 'draft', returnNote: null, submittedAt: null, submittedById: null },
    'Someone else has already changed this assessment',
  );
  return get(auth, a.id);
}

/**
 * Drops a revision: the assessment goes back to its latest approved version, with that version's
 * settings and questions (same ids, so nothing given already changes), as if it had not been
 * revised. Linked roles stay as they are. Only for a revision in draft or returned; one in review
 * must be withdrawn first.
 */
export async function discardRevision(auth, id) {
  need(auth, 'recruitment.manage');
  const a = await find(auth, id);
  if (!(a.version > 0) || !['draft', 'returned', 'awaiting_approval'].includes(a.status)) {
    throw new AppError(
      409,
      'NOT_A_REVISION',
      a.version > 0
        ? 'Only a revision can be discarded'
        : 'This assessment has never been approved; delete the draft instead',
    );
  }
  if (a.status === 'awaiting_approval') {
    throw new AppError(409, 'IN_REVIEW', 'Withdraw the revision from review before discarding it');
  }
  const saved = await prisma.orgAssessmentVersion.findUnique({
    where: { assessmentId_version: { assessmentId: a.id, version: a.version } },
    select: { snapshot: true },
  });
  if (!saved) throw AppError.notFound('The approved version was not found');
  const { questions: kept = [], ...settings } = saved.snapshot;
  // Snapshots keep every question's id; one without gets a new id so its options stay attached.
  const questions = kept.map((q) => ({ ...q, id: q.id ?? randomUUID() }));
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.orgAssessment.updateMany({
      where: { id: a.id, status: a.status, version: a.version },
      data: {
        name: settings.name,
        purpose: settings.purpose,
        assessmentType: settings.assessmentType,
        roleFamily: settings.roleFamily,
        targetProficiency: settings.targetProficiency,
        durationMinutes: settings.durationMinutes,
        competencies: settings.competencies,
        passMark: settings.passMark,
        status: 'approved',
        returnNote: null,
        submittedAt: null,
        submittedById: null,
      },
    });
    if (!count) throw new AppError(409, 'CHANGED', 'Someone else has already changed this assessment');
    await tx.orgAssessmentQuestion.deleteMany({ where: { assessmentId: a.id } });
    await tx.orgAssessmentQuestion.createMany({
      data: questions.map((q, position) => ({
        id: q.id,
        assessmentId: a.id,
        position,
        title: q.title,
        text: q.text,
        responseType: q.responseType,
        competency: q.competency,
        difficulty: q.difficulty,
        rubric: q.rubric ?? '',
        scenarioId: q.scenarioId ?? null,
        ...(q.origin && { origin: q.origin }),
      })),
    });
    const options = questions.flatMap((q) =>
      (q.options ?? []).map((o, position) => ({
        ...(o.id && { id: o.id }),
        questionId: q.id,
        position,
        text: o.text,
        isCorrect: o.isCorrect,
      })),
    );
    if (options.length) await tx.orgAssessmentOption.createMany({ data: options });
  });
  await libraryChanged(auth, a.id);
  return get(auth, a.id);
}

/** The approved versions, newest first. */
export async function versions(auth, id) {
  const a = await find(auth, id);
  const rows = await prisma.orgAssessmentVersion.findMany({
    where: { assessmentId: a.id },
    orderBy: { version: 'desc' },
  });
  return rows.map((v) => ({
    version: v.version,
    current: v.version === a.version && a.status !== 'retired',
    name: v.snapshot.name,
    passMark: v.snapshot.passMark,
    questionCount: v.snapshot.questions.length,
    approvedBy: v.approvedById ? { id: v.approvedById, name: v.approvedByName } : null,
    approvedAt: v.approvedAt,
  }));
}

/** One approved version in full, with its questions and answer key. */
export async function version(auth, id, number) {
  const a = await find(auth, id);
  const v = await prisma.orgAssessmentVersion.findUnique({
    where: { assessmentId_version: { assessmentId: a.id, version: number } },
  });
  if (!v) throw AppError.notFound('Version not found');
  const { questions, ...fields } = v.snapshot;
  return {
    version: v.version,
    current: v.version === a.version && a.status !== 'retired',
    ...fields,
    questions: questions.map(presentQuestion),
    approvedBy: v.approvedById ? { id: v.approvedById, name: v.approvedByName } : null,
    approvedAt: v.approvedAt,
  };
}

export const canView = (auth) => has(auth, 'recruitment.view') || has(auth, 'recruitment.manage');

/** A new draft copied from an existing assessment (to change an approved or retired one). */
export async function copy(auth, id) {
  need(auth, 'recruitment.manage');
  const a = await find(auth, id);
  const questions = await orderedQuestions(a.id);
  const created = await prisma.orgAssessment.create({
    data: {
      organisationId: auth.organisationId,
      sourceTemplateId: a.sourceTemplateId,
      name: `${a.name} (copy)`.slice(0, 120),
      purpose: a.purpose,
      assessmentType: a.assessmentType,
      roleFamily: a.roleFamily,
      targetProficiency: a.targetProficiency,
      durationMinutes: a.durationMinutes,
      competencies: a.competencies,
      passMark: a.passMark,
      createdById: auth.userId,
      roles: { create: a.roles.map((r) => ({ jobRoleId: r.jobRole.id })) },
      questions: {
        create: questions.map((q, position) => ({
          position,
          title: q.title,
          text: q.text,
          responseType: q.responseType,
          competency: q.competency,
          difficulty: q.difficulty,
          rubric: q.rubric,
          scenarioId: q.scenarioId ?? null,
          // Keeps where each question came from.
          ...(q.origin && { origin: q.origin }),
          options: {
            create: q.options.map((o, i) => ({ position: i, text: o.text, isCorrect: o.isCorrect })),
          },
        })),
      },
    },
  });
  return get(auth, created.id);
}
