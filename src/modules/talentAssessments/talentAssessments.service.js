import { randomUUID } from 'node:crypto';

import { prisma } from '../../lib/prisma.js';
import { skillKeyOf } from '../../lib/skillKey.js';
import { AppError } from '../../utils/AppError.js';
import { AI_ROLEPLAY, markedByPerson } from '../../lib/assessmentOptions.js';
import { transcriptText } from '../../lib/roleplay.js';
import { usable, versionToGive, asGiven } from '../recruitment/assessmentVersions.js';
import { isAgreed, profileVersion } from '../ai/ai.mappers.js';
import { aiEvent } from '../../lib/aiEvents.js';

/**
 * AI Talent Assessment: an approved assessment from the organisation's library (OrgAssessment),
 * given to an employee to take. The rubric is the employee's job role skills when it is given.
 *
 *   HR (assessments.manage)   assign, list, cancel, confirm scores (BE-063), attach reports (BE-067)
 *   the employee              their list (BE-072), the questions without answers (BE-069),
 *                             their responses (BE-073)
 *   the AI service            the record and rubric (BE-060), responses (BE-061), the questions
 *                             with answer keys (BE-068), read with an assessor's token
 *
 * The BE-xxx numbers are the AI service's names (ai-service/src/cfp_ai/config/backend-endpoints.registry.yaml).
 */

const OPEN = ['assigned', 'in_progress'];
const SCORABLE = ['submitted', 'reviewed'];

const can = (auth, permission) => auth.permissions.includes(permission);
export const canView = (auth) => can(auth, 'assessments.view') || can(auth, 'assessments.manage');

function need(auth, permission) {
  if (!can(auth, permission)) throw AppError.forbidden();
}

const iso = (d) => (d ? d.toISOString() : null);
const notFound = () => AppError.notFound('Assessment not found');

const summarySelect = {
  id: true,
  title: true,
  type: true,
  status: true,
  dueAt: true,
  rubric: true,
  startedAt: true,
  submittedAt: true,
  createdAt: true,
  employee: { select: { id: true, fullName: true } },
  orgAssessment: { select: { id: true, name: true, _count: { select: { questions: true } } } },
  _count: { select: { reports: true } },
};

/** What HR sees in the list. */
function toSummary(a) {
  return {
    id: a.id,
    title: a.title,
    type: a.type,
    status: a.status,
    dueAt: iso(a.dueAt),
    employee: { id: a.employee.id, name: a.employee.fullName },
    assessment: { id: a.orgAssessment.id, name: a.orgAssessment.name },
    questionCount: a.orgAssessment._count.questions,
    rubric: a.rubric.map((r) => ({
      rowId: r.rowId,
      skillKey: r.skillKey,
      name: r.name,
      requiredLevel: r.requiredLevel,
      score: r.score,
      scoreSource: r.scoreSource,
    })),
    reportCount: a._count.reports,
    startedAt: iso(a.startedAt),
    submittedAt: iso(a.submittedAt),
    createdAt: iso(a.createdAt),
  };
}

/* ── HR ─────────────────────────────────────────────────────────────────── */

export async function list(auth, { status, employeeId }) {
  if (!canView(auth)) throw AppError.forbidden();
  const assessments = await prisma.talentAssessment.findMany({
    where: {
      organisationId: auth.organisationId,
      ...(status && { status }),
      ...(employeeId && { employeeId }),
    },
    select: summarySelect,
    orderBy: { createdAt: 'desc' },
  });
  return { assessments: assessments.map(toSummary) };
}

/** The role's approved skills with a required level, as rubric rows (unreviewed AI suggestions never measure anyone). */
function rubricOf(jobRole) {
  return jobRole.skills
    .filter((s) => s.isApproved && s.requiredLevel >= 1 && s.requiredLevel <= 10)
    .map((s) => ({
      rowId: randomUUID(),
      skillKey: skillKeyOf(s),
      name: s.name,
      requiredLevel: s.requiredLevel,
      score: null,
      scoreSource: null,
      comment: null,
      scoredById: null,
      scoredAt: null,
    }));
}

/**
 * Gives an approved library assessment to employees. Anyone who cannot take it is skipped with the
 * reason: no job role, no agreed skills profile, or the same assessment still open.
 */
export async function assign(auth, { orgAssessmentId, employeeIds, type, dueAt, title }) {
  need(auth, 'assessments.manage');
  const organisationId = auth.organisationId;
  const instrument = await prisma.orgAssessment.findFirst({
    where: { id: orgAssessmentId, organisationId },
    select: { id: true, name: true, status: true, version: true, _count: { select: { questions: true } } },
  });
  if (!instrument) throw notFound();
  if (!usable(instrument)) {
    throw new AppError(
      422,
      'ASSESSMENT_NOT_APPROVED',
      'Only an approved assessment can be given to employees',
    );
  }
  if (instrument._count.questions === 0) {
    throw new AppError(422, 'ASSESSMENT_EMPTY', 'The assessment has no questions');
  }

  const ids = [...new Set(employeeIds)];
  const [employees, open] = await Promise.all([
    prisma.employee.findMany({
      where: { id: { in: ids }, organisationId, removedAt: null },
      select: {
        id: true,
        fullName: true,
        jobRole: {
          select: {
            id: true,
            status: true,
            profileGeneratedAt: true,
            updatedAt: true,
            skills: {
              select: { id: true, skillRef: true, name: true, requiredLevel: true, isApproved: true },
              orderBy: { sortOrder: 'asc' },
            },
          },
        },
      },
    }),
    prisma.talentAssessment.findMany({
      where: { orgAssessmentId, employeeId: { in: ids }, status: { in: OPEN } },
      select: { employeeId: true },
    }),
  ]);
  const byId = new Map(employees.map((e) => [e.id, e]));
  const busy = new Set(open.map((o) => o.employeeId));

  const skipped = [];
  const creates = [];
  for (const id of ids) {
    const employee = byId.get(id);
    const skip = (reason) => skipped.push({ employeeId: id, name: employee?.fullName ?? null, reason });
    if (!employee) skip('Not a current employee');
    else if (busy.has(id)) skip('Already has this assessment open');
    else if (!employee.jobRole) skip('Has no job role');
    else if (!isAgreed(employee.jobRole)) skip('Their job role has no agreed skills profile');
    else {
      const rubric = rubricOf(employee.jobRole);
      if (rubric.length === 0) skip('Their job role has no approved skills with a required level');
      else {
        creates.push(
          prisma.talentAssessment.create({
            data: {
              organisationId,
              orgAssessmentId,
              // The employee keeps this version even if the assessment is revised later.
              orgAssessmentVersion: versionToGive(instrument),
              employeeId: id,
              jobRoleId: employee.jobRole.id,
              roleProfileVersion: profileVersion(employee.jobRole),
              type,
              title: title?.trim() || instrument.name,
              dueAt: dueAt ? new Date(`${dueAt}T23:59:59Z`) : null,
              rubric,
              assignedById: auth.userId,
            },
            select: summarySelect,
          }),
        );
      }
    }
  }
  const created = creates.length ? await prisma.$transaction(creates) : [];
  return { assessments: created.map(toSummary), skipped };
}

/** Takes back an assessment nobody has submitted yet. */
export async function cancel(auth, id) {
  need(auth, 'assessments.manage');
  const assessment = await prisma.talentAssessment.findFirst({
    where: { id, organisationId: auth.organisationId },
    select: { id: true, status: true },
  });
  if (!assessment) throw notFound();
  if (!OPEN.includes(assessment.status)) {
    throw new AppError(409, 'ALREADY_SUBMITTED', 'A submitted assessment cannot be cancelled');
  }
  await prisma.talentAssessment.delete({ where: { id } });
}

/** An assessment the assessor may read or score, with its instrument. */
async function forAssessor(auth, id, select) {
  if (!canView(auth)) throw notFound();
  const assessment = await prisma.talentAssessment.findFirst({
    where: { id, organisationId: auth.organisationId },
    select: select.orgAssessment ? { ...select, orgAssessmentId: true, orgAssessmentVersion: true } : select,
  });
  if (!assessment) throw notFound();
  return asTaken(assessment);
}

/** The library assessment as the employee was given it: its saved version's questions, purpose and time. */
async function asTaken(a) {
  if (!a.orgAssessmentVersion || !a.orgAssessment) return a;
  const given = await asGiven(a.orgAssessmentId, a.orgAssessmentVersion);
  return {
    ...a,
    orgAssessment: {
      ...a.orgAssessment,
      purpose: given.purpose,
      durationMinutes: given.durationMinutes,
      questions: given.questions,
    },
  };
}

/** BE-063: an assessor confirms a score for one rubric row. Every row scored makes it "reviewed". */
export async function scoreRow(auth, id, rowId, { score, score_source: scoreSource, comment }) {
  need(auth, 'assessments.manage');
  const assessment = await forAssessor(auth, id, { id: true, status: true, rubric: true });
  if (!SCORABLE.includes(assessment.status)) {
    throw new AppError(409, 'NOT_SUBMITTED', 'The employee has not submitted this assessment yet');
  }
  const row = assessment.rubric.find((r) => r.rowId === rowId);
  if (!row) throw AppError.notFound('Rubric row not found');

  const rubric = assessment.rubric.map((r) =>
    r.rowId === rowId
      ? {
          ...r,
          score,
          scoreSource,
          comment: comment?.trim() || null,
          scoredById: auth.userId,
          scoredAt: new Date().toISOString(),
        }
      : r,
  );
  const status = rubric.every((r) => r.score !== null) ? 'reviewed' : assessment.status;
  const updated = await prisma.talentAssessment.update({
    where: { id },
    data: { rubric, status },
    select: summarySelect,
  });
  return { assessment: toSummary(updated) };
}

/** BE-067: attaches an AI-assisted report the assessor accepted. */
export async function addReport(auth, id, { report, source }) {
  need(auth, 'assessments.manage');
  const assessment = await forAssessor(auth, id, { id: true, status: true });
  if (!SCORABLE.includes(assessment.status)) {
    throw new AppError(409, 'NOT_SUBMITTED', 'The employee has not submitted this assessment yet');
  }
  const saved = await prisma.talentAssessmentReport.create({
    data: { talentAssessmentId: id, report, source: source ?? {}, createdById: auth.userId },
    select: { id: true, createdAt: true },
  });
  return { report: { id: saved.id, created_at: iso(saved.createdAt) } };
}

/* ── the employee ───────────────────────────────────────────────────────── */

// The AI service's names; "reviewed" is still "submitted" to the person who took it.
const PARTICIPANT_STATUS = {
  assigned: 'assigned',
  in_progress: 'in_progress',
  submitted: 'submitted',
  reviewed: 'submitted',
};

const objectivesOf = (purpose) => (purpose?.trim() ? [purpose.trim()] : []);

/** BE-072: the signed-in employee's assessments. */
export async function mine(auth) {
  const assessments = await prisma.talentAssessment.findMany({
    where: { organisationId: auth.organisationId, employee: { userId: auth.userId, removedAt: null } },
    select: {
      id: true,
      title: true,
      type: true,
      status: true,
      dueAt: true,
      orgAssessment: { select: { _count: { select: { questions: true } } } },
    },
    orderBy: { createdAt: 'desc' },
  });
  return {
    assessments: assessments.map((a) => ({
      assessment_id: a.id,
      title: a.title,
      type: a.type,
      status: PARTICIPANT_STATUS[a.status],
      due_at: iso(a.dueAt),
      item_count: a.orgAssessment._count.questions,
    })),
  };
}

const questionsSelect = {
  orderBy: { position: 'asc' },
  select: {
    id: true,
    title: true,
    text: true,
    responseType: true,
    competency: true,
    rubric: true,
    scenarioId: true,
    options: { orderBy: { position: 'asc' }, select: { id: true, text: true, isCorrect: true } },
  },
};

/** Only the person it was given to; anyone else gets 404, so ids cannot be probed. */
async function forSubject(auth, id) {
  const assessment = await prisma.talentAssessment.findFirst({
    where: { id, organisationId: auth.organisationId, employee: { userId: auth.userId, removedAt: null } },
    select: {
      id: true,
      employeeId: true,
      title: true,
      type: true,
      status: true,
      dueAt: true,
      startedAt: true,
      roleplays: true,
      orgAssessmentId: true,
      orgAssessmentVersion: true,
      orgAssessment: { select: { purpose: true, durationMinutes: true, questions: questionsSelect } },
    },
  });
  if (!assessment) throw notFound();
  return asTaken(assessment);
}

// A question answered by picking an option is a situational-judgement item; a written question is
// answered in the person's own words, as a scenario item with no options; an AI role-play is answered
// by its transcript (BE-062).
const itemType = (q) =>
  q.responseType === AI_ROLEPLAY
    ? 'ai_roleplay'
    : markedByPerson(q.responseType)
      ? 'scenario'
      : 'situational_judgement';
const roleplayScenario = (q) => q.responseType === AI_ROLEPLAY && { scenario_id: q.scenarioId ?? null };

/**
 * BE-069: the questions without the answer key. Opening it the first time starts it.
 */
export async function delivery(auth, id) {
  const assessment = await forSubject(auth, id);
  let { status } = assessment;
  if (status === 'assigned') {
    await prisma.talentAssessment.update({
      where: { id },
      data: { status: 'in_progress', startedAt: new Date() },
      select: { id: true },
    });
    status = 'in_progress';
  }
  const { questions, durationMinutes, purpose } = assessment.orgAssessment;
  const minutes = Math.max(1, Math.round(durationMinutes / Math.max(1, questions.length)));
  return {
    assessment: {
      assessment_id: assessment.id,
      title: assessment.title,
      type: assessment.type,
      objectives: objectivesOf(purpose),
      status: PARTICIPANT_STATUS[status],
      due_at: iso(assessment.dueAt),
      items: questions.map((q) => ({
        item_id: q.id,
        type: itemType(q),
        title: q.title,
        stem: q.text,
        competency: q.competency,
        options: markedByPerson(q.responseType)
          ? null
          : q.options.map((o) => ({ option_key: o.id, text: o.text })),
        rating_scale: null,
        estimated_minutes: minutes,
        ...roleplayScenario(q),
      })),
    },
  };
}

/** BE-073: the employee's answers, all at once. Every question needs one of its options, or written text. */
export async function submit(auth, id, { responses }) {
  const assessment = await forSubject(auth, id);
  if (!OPEN.includes(assessment.status)) {
    throw new AppError(409, 'ALREADY_SUBMITTED', 'This assessment has already been submitted');
  }
  const questions = new Map(assessment.orgAssessment.questions.map((q) => [q.id, q]));
  const answers = {};
  for (const r of responses) {
    const question = questions.get(r.item_id);
    if (!question)
      throw new AppError(422, 'UNKNOWN_ITEM', 'A response is for a question not in this assessment');
    // A role-play is answered by the transcript the AI service sent, below.
    if (question.responseType === AI_ROLEPLAY) continue;
    if (r.selected_option_key && !question.options.some((o) => o.id === r.selected_option_key)) {
      throw new AppError(422, 'UNKNOWN_OPTION', `"${question.title}" has no such option`);
    }
    answers[r.item_id] = {
      optionId: r.selected_option_key ?? null,
      text: r.response_text?.trim() || null,
      rating: r.rating ?? null,
    };
  }
  for (const q of questions.values()) {
    const roleplay = q.responseType === AI_ROLEPLAY && assessment.roleplays?.[q.id];
    if (roleplay) answers[q.id] = { optionId: null, text: transcriptText(roleplay.transcript), rating: null };
  }
  const missing = [...questions.values()]
    .filter((q) => (markedByPerson(q.responseType) ? !answers[q.id]?.text : !answers[q.id]?.optionId))
    .map((q) => q.title);
  if (missing.length) {
    throw new AppError(422, 'RESPONSES_INCOMPLETE', 'Answer every question before submitting', { missing });
  }
  const now = new Date();
  await prisma.talentAssessment.update({
    where: { id },
    data: {
      responses: answers,
      status: 'submitted',
      submittedAt: now,
      startedAt: assessment.startedAt ?? now,
    },
    select: { id: true },
  });
  await aiEvent(
    auth.organisationId,
    'talent.assessment.submitted',
    { type: 'talent_assessment', id },
    {
      assessment_id: id,
      employee_id: assessment.employeeId,
    },
  );
  return { status: 'submitted', submitted_at: now.toISOString() };
}

/* ── the AI service ─────────────────────────────────────────────────────── */

/** BE-060: the record and its rubric. */
export async function forAi(auth, id) {
  const a = await forAssessor(auth, id, {
    id: true,
    type: true,
    title: true,
    status: true,
    employeeId: true,
    jobRoleId: true,
    roleProfileVersion: true,
    rubric: true,
    assignedById: true,
    createdAt: true,
    orgAssessment: {
      select: { purpose: true, questions: { orderBy: { position: 'asc' }, select: { id: true } } },
    },
  });
  return {
    id: a.id,
    type: a.type,
    subject: { type: 'employee', id: a.employeeId },
    role_id: a.jobRoleId,
    role_profile_version: a.roleProfileVersion,
    status: a.status,
    // The rubric is fixed when the assessment is given.
    rubric_version: iso(a.createdAt),
    rubric: a.rubric.map((r) => ({
      row_id: r.rowId,
      skill_id: r.skillKey,
      required_level: r.requiredLevel,
      score: r.score,
      score_source: r.scoreSource,
    })),
    library_item_ids: a.orgAssessment.questions.map((q) => q.id),
    created_by: a.assignedById,
    title: a.title,
    objectives: objectivesOf(a.orgAssessment.purpose),
  };
}

/** BE-061: the submitted responses (none until the employee submits). */
export async function responsesForAi(auth, id) {
  const a = await forAssessor(auth, id, {
    responses: true,
    submittedAt: true,
    orgAssessment: { select: { questions: { select: { id: true, responseType: true } } } },
  });
  if (!a.submittedAt) return { items: [], next_cursor: null };
  const types = new Map(a.orgAssessment.questions.map((q) => [q.id, itemType(q)]));
  return {
    items: Object.entries(a.responses).map(([questionId, r]) => ({
      item_id: questionId,
      library_item_id: questionId,
      item_type: types.get(questionId) ?? 'situational_judgement',
      response_text: r.text,
      file_ids: [],
      submitted_at: iso(a.submittedAt),
      respondent: 'subject',
      selected_option_key: r.optionId,
      rating: r.rating,
    })),
    next_cursor: null,
  };
}

/**
 * BE-068: the questions with the answer key. A correct option scores 5 and the others 1; a written
 * question has no options and its rubric is the marking guide. A question's competency is matched to
 * a rubric skill by name, for its skill and target level.
 */
export async function itemsForAi(auth, id) {
  const a = await forAssessor(auth, id, {
    rubric: true,
    orgAssessment: { select: { questions: questionsSelect } },
  });
  const skills = new Map(a.rubric.map((r) => [r.name.trim().toLowerCase(), r]));
  return {
    items: a.orgAssessment.questions.map((q) => {
      const skill = skills.get(q.competency.trim().toLowerCase());
      return {
        library_item_id: q.id,
        type: itemType(q),
        title: q.title,
        stem: q.text,
        skill_ids: skill ? [skill.skillKey] : [],
        target_level: skill?.requiredLevel ?? null,
        expected_indicator_ids: [],
        options: markedByPerson(q.responseType)
          ? null
          : q.options.map((o) => ({
              option_key: o.id,
              text: o.text,
              score: o.isCorrect ? 5 : 1,
              indicator_ids: [],
            })),
        // Marking bands need a level each; a written question's rubric is free text.
        marking_guide: [],
        ...(markedByPerson(q.responseType) && { rubric: q.rubric }),
        ...roleplayScenario(q),
        respondent: 'subject',
      };
    }),
    next_cursor: null,
  };
}
