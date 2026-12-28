import { prisma } from '../../lib/prisma.js';
import { notify } from '../../lib/notify.js';
import { AppError } from '../../utils/AppError.js';
import { aiEvent } from '../../lib/aiEvents.js';

/**
 * Capability assessments (stage 1: self-assessment, evidence and reviewer decisions; no interview).
 *
 * Who sees an assessment: its employee (Employee.userId), its reviewer, and anyone with
 * assessments.view or assessments.manage. Everyone else gets 404. Until results are released the
 * employee sees no decisions or levels, only "more evidence requested" with its feedback.
 */

const day = (d) => (d ? d.toISOString().slice(0, 10) : null);
const today = () => new Date().toISOString().slice(0, 10);
const name = (u) => (u ? `${u.firstName} ${u.lastName}` : null);
const lower = (v) => (v ? v.toLowerCase() : v);

export const DISAGREEMENT_WORKING_DAYS = 10;

/** The date n working days (Monday to Friday) after a date, as YYYY-MM-DD. */
export function addWorkingDays(date, n) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  let left = n;
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const weekday = d.getUTCDay();
    if (weekday !== 0 && weekday !== 6) left -= 1;
  }
  return day(d);
}

/** The self-assessment deadline: the cycle end, or the employee's own extension. */
export const deadlineOf = (a) => day(a.extensionUntil ?? a.cycle.endsOn);

function outcomeOf(item) {
  const d = item.current?.decision;
  if (d === 'VERIFIED') return { result: 'verified', level: item.current.level };
  if (d === 'NOT_VERIFIED') return { result: 'not_verified', level: item.current.level };
  return { result: 'not_verified', level: null, awaitingEvidence: true };
}

const canSeeAll = (auth) =>
  auth.permissions.includes('assessments.view') || auth.permissions.includes('assessments.manage');

const person = { select: { id: true, firstName: true, lastName: true } };
const verificationSelect = {
  id: true,
  decision: true,
  level: true,
  feedback: true,
  late: true,
  recommendationLevel: true,
  adjustmentReason: true,
  nextAction: true,
  secondReview: true,
  createdAt: true,
  by: person,
};

const fullInclude = {
  cycle: true,
  reviewer: person,
  employee: { select: { id: true, userId: true } },
  items: {
    orderBy: { sortOrder: 'asc' },
    include: {
      current: { select: verificationSelect },
      verifications: { select: verificationSelect, orderBy: { createdAt: 'asc' } },
      evidence: { select: { evidenceId: true } },
    },
  },
  evidence: {
    orderBy: { createdAt: 'asc' },
    include: {
      skills: { select: { itemId: true } },
      files: { select: { id: true, fileName: true, mimeType: true, sizeBytes: true, createdAt: true } },
    },
  },
  events: { orderBy: { createdAt: 'asc' } },
  adjustments: { orderBy: { createdAt: 'asc' } },
};

/** The viewer's relationship to the assessment; 404 when they have none. */
function accessTo(auth, assessment) {
  const isEmployee = Boolean(assessment.employee.userId) && assessment.employee.userId === auth.userId;
  const isReviewer = assessment.reviewerUserId === auth.userId;
  const all = canSeeAll(auth);
  const isSecondReviewer = assessment.items.some((i) => i.disagreementReviewerId === auth.userId);
  if (!isEmployee && !isReviewer && !all && !isSecondReviewer)
    throw AppError.notFound('Assessment not found');
  return { isEmployee, isReviewer, isSecondReviewer, canSeeAll: all };
}

async function load(auth, id) {
  const assessment = await prisma.assessment.findFirst({
    where: { id, organisationId: auth.organisationId },
    include: fullInclude,
  });
  if (!assessment) throw AppError.notFound('Assessment not found');
  return { assessment, access: accessTo(auth, assessment) };
}

function statusOf(a) {
  if (a.releasedAt) return 'released';
  if (a.submittedAt) return 'submitted';
  return a.items.some((i) => i.selfLevel !== null || i.written) || a.evidence.length
    ? 'in_progress'
    : 'not_started';
}

const presentVerification = (v) =>
  v && {
    decision: lower(v.decision),
    level: v.level,
    feedback: v.feedback,
    late: v.late,
    recommendationLevel: v.recommendationLevel,
    adjustmentReason: v.adjustmentReason,
    nextAction: v.nextAction,
    secondReview: v.secondReview,
    by: v.by && { id: v.by.id, name: name(v.by) },
    at: v.createdAt,
  };

/** The whole assessment, hidden for the employee as described above. */
export function present(a, access) {
  const hidden =
    access.isEmployee && !access.isReviewer && !access.canSeeAll && !access.isSecondReviewer && !a.releasedAt;
  const visible = (v) => {
    if (!v) return null;
    if (!hidden) return presentVerification(v);
    return v.decision === 'MORE_EVIDENCE'
      ? { decision: 'more_evidence', feedback: v.feedback, at: v.createdAt }
      : null;
  };
  const keyOf = new Map(a.items.map((i) => [i.id, i.skillKey]));
  return {
    id: a.id,
    status: statusOf(a),
    cycle: {
      id: a.cycle.id,
      name: a.cycle.name,
      period: a.cycle.period,
      status: lower(a.cycle.status),
      startsOn: day(a.cycle.startsOn),
      endsOn: day(a.cycle.endsOn),
      verifyBy: day(a.cycle.verifyBy),
      evidenceRequiredFrom: a.cycle.evidenceRequiredFrom,
      interviewMinutes: a.cycle.interviewMinutes,
    },
    employee: {
      id: a.employeeId,
      name: a.employeeName,
      department: a.departmentName,
      jobRoleId: a.jobRoleId,
      jobRoleTitle: a.jobRoleTitle,
    },
    profileVersion: a.profileVersion,
    reviewer: a.reviewer && { id: a.reviewer.id, name: name(a.reviewer) },
    deadline: deadlineOf(a),
    extension: a.extensionUntil
      ? { until: day(a.extensionUntil), reason: a.extensionReason, at: a.extensionAt }
      : null,
    submittedAt: a.submittedAt,
    releasedAt: a.releasedAt,
    // Last day the employee can disagree with a level (10 working days after release).
    disagreeUntil: a.releasedAt ? addWorkingDays(a.releasedAt, DISAGREEMENT_WORKING_DAYS) : null,
    viewer: access,
    items: a.items.map((i) => ({
      id: i.id,
      skillKey: i.skillKey,
      name: i.name,
      category: i.category,
      required: i.requiredLevel,
      essential: i.essential,
      self: i.selfLevel,
      written: i.written,
      recommendation: hidden ? null : i.recommendation,
      decision: visible(i.current),
      // After release: the result. A skill still waiting for evidence counts as not verified.
      outcome: a.releasedAt ? outcomeOf(i) : null,
      disagreement: i.disagreementAt
        ? {
            reason: i.disagreementReason,
            at: i.disagreementAt,
            reviewerUserId: i.disagreementReviewerId,
            outcome: i.disagreementOutcome,
            decidedAt: i.disagreementDecidedAt,
          }
        : null,
      history: i.verifications.map(visible).filter(Boolean),
      evidenceIds: i.evidence.map((e) => e.evidenceId),
    })),
    evidence: a.evidence.map((e) => ({
      id: e.id,
      title: e.title,
      kind: lower(e.kind),
      notes: e.notes,
      workDate: day(e.workDate),
      addedAt: e.createdAt,
      skillKeys: e.skills.map((s) => keyOf.get(s.itemId)),
      files: e.files,
    })),
    interview: null, // stage 4
    adjustments: (a.adjustments ?? []).map((r, index) => ({
      index,
      request: r.request,
      at: r.createdAt,
      response: r.respondedAt ? { text: r.responseText, by: r.responseBy, at: r.respondedAt } : null,
    })),
    events: a.events.map((e) => ({
      at: e.createdAt,
      actor: e.actorName,
      action: e.action,
      detail: e.detail,
    })),
  };
}

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------

const listInclude = {
  cycle: { select: { id: true, name: true, period: true, status: true, endsOn: true } },
  reviewer: person,
  items: { select: { selfLevel: true, written: true, currentVerificationId: true } },
  evidence: { select: { id: true } },
};

function summary(a) {
  return {
    id: a.id,
    status: statusOf(a),
    cycle: { ...a.cycle, status: lower(a.cycle.status), endsOn: day(a.cycle.endsOn) },
    employee: {
      id: a.employeeId,
      name: a.employeeName,
      department: a.departmentName,
      jobRoleTitle: a.jobRoleTitle,
    },
    reviewer: a.reviewer && { id: a.reviewer.id, name: name(a.reviewer) },
    submittedAt: a.submittedAt,
    releasedAt: a.releasedAt,
    counts: {
      skills: a.items.length,
      selfRated: a.items.filter((i) => i.selfLevel !== null).length,
      decided: a.items.filter((i) => i.currentVerificationId).length,
      evidence: a.evidence.length,
    },
  };
}

/** Assessments the caller may see: all of them with assessments.view, else their own and their reviews. */
export async function listVisibleAssessments(auth, where = {}) {
  const assessments = await prisma.assessment.findMany({
    where: {
      organisationId: auth.organisationId,
      ...where,
      ...(!canSeeAll(auth) && {
        OR: [{ reviewerUserId: auth.userId }, { employee: { userId: auth.userId } }],
      }),
    },
    include: listInclude,
    orderBy: { employeeName: 'asc' },
  });
  return { assessments: assessments.map(summary) };
}

export async function getAssessment(auth, id) {
  const { assessment, access } = await load(auth, id);
  return present(assessment, access);
}

/** The caller's assessment in the active cycle, or null. */
export async function mine(auth) {
  const found = await prisma.assessment.findFirst({
    where: {
      organisationId: auth.organisationId,
      employee: { userId: auth.userId },
      cycle: { status: 'ACTIVE' },
    },
    select: { id: true },
    orderBy: { createdAt: 'desc' },
  });
  return found ? getAssessment(auth, found.id) : null;
}

/** The caller's latest released assessment, or null. */
export async function mineResults(auth) {
  const found = await prisma.assessment.findFirst({
    where: {
      organisationId: auth.organisationId,
      employee: { userId: auth.userId },
      releasedAt: { not: null },
    },
    select: { id: true },
    orderBy: { releasedAt: 'desc' },
  });
  return found ? getAssessment(auth, found.id) : null;
}

export async function reviewQueue(auth) {
  const assessments = await prisma.assessment.findMany({
    where: { organisationId: auth.organisationId, reviewerUserId: auth.userId, cycle: { status: 'ACTIVE' } },
    include: listInclude,
    orderBy: [{ submittedAt: { sort: 'asc', nulls: 'last' } }, { employeeName: 'asc' }],
  });
  return { assessments: assessments.map(summary) };
}

/** The latest released assessment per employee the caller may see. */
export async function results(auth) {
  const { assessments } = await listVisibleAssessments(auth, { releasedAt: { not: null } });
  const latest = new Map();
  for (const a of assessments) {
    const seen = latest.get(a.employee.id);
    if (!seen || a.releasedAt > seen.releasedAt) latest.set(a.employee.id, a);
  }
  return { assessments: [...latest.values()] };
}

// ---------------------------------------------------------------------------------------------
// Employee: self-assessment, evidence, submit
// ---------------------------------------------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** :skillId is the item id or its skillKey (e.g. "name:incident response", URL-encoded). */
function itemOf(assessment, skillId) {
  const item = assessment.items.find((i) => (UUID.test(skillId) ? i.id === skillId : i.skillKey === skillId));
  if (!item) throw AppError.notFound('That skill is not in this assessment');
  return item;
}

function asEmployee(access) {
  if (!access.isEmployee) throw new AppError(403, 'NOT_YOUR_ASSESSMENT', 'Only the employee can do this');
}

/** Self-ratings, written answers and evidence before submission: active cycle, not submitted, before the deadline. */
function selfWindow(a) {
  if (a.cycle.status !== 'ACTIVE')
    throw new AppError(409, 'CYCLE_NOT_ACTIVE', 'This assessment cycle is not open');
  if (a.submittedAt)
    throw new AppError(409, 'ALREADY_SUBMITTED', 'The self-assessment has already been submitted');
  if (today() > deadlineOf(a)) {
    throw new AppError(422, 'DEADLINE_PASSED', `The deadline was ${deadlineOf(a)}`);
  }
}

async function logEvent(assessmentId, auth, action, detail = null) {
  const user = await prisma.user.findUnique({
    where: { id: auth.userId },
    select: { firstName: true, lastName: true },
  });
  await prisma.assessmentEvent.create({
    data: { assessmentId, actorUserId: auth.userId, actorName: name(user) ?? 'Unknown', action, detail },
  });
}

export async function setSelfRating(auth, id, skillId, level) {
  const { assessment, access } = await load(auth, id);
  asEmployee(access);
  selfWindow(assessment);
  const item = itemOf(assessment, skillId);
  await prisma.assessmentItem.update({
    where: { id: item.id },
    data: { selfLevel: level, selfRatedAt: new Date() },
  });
  return getAssessment(auth, id);
}

export async function setWritten(auth, id, skillId, text) {
  const { assessment, access } = await load(auth, id);
  asEmployee(access);
  selfWindow(assessment);
  const item = itemOf(assessment, skillId);
  await prisma.assessmentItem.update({ where: { id: item.id }, data: { written: text || null } });
  return getAssessment(auth, id);
}

/**
 * Before submission, evidence can back any skill without a decision. After submission it can
 * only answer "more evidence requested"; adding it clears that decision, so the skill goes back
 * to the reviewer (the decision stays in the history).
 */
export async function addEvidence(auth, id, { title, kind, notes, workDate, skillIds }, files) {
  const { assessment, access } = await load(auth, id);
  asEmployee(access);
  const items = [...new Set(skillIds)].map((s) => itemOf(assessment, s));
  const disputed = (i) => Boolean(assessment.releasedAt && i.disagreementAt && !i.disagreementOutcome);
  // Evidence for an open disagreement can be added after release, even once the cycle is closed.
  if (assessment.cycle.status !== 'ACTIVE' && !items.every(disputed)) {
    throw new AppError(409, 'CYCLE_NOT_ACTIVE', 'This assessment cycle is not open');
  }
  if (!assessment.submittedAt) selfWindow(assessment);
  if (kind === 'explanation') {
    if ((notes ?? '').length < 20)
      throw new AppError(422, 'EXPLANATION_TOO_SHORT', 'Write at least 20 characters of explanation');
    if (files.length) throw new AppError(422, 'EXPLANATION_HAS_FILES', 'An explanation has no files');
  } else if (files.length === 0) {
    throw new AppError(422, 'FILE_REQUIRED', 'Attach at least one file');
  }
  if (workDate && workDate > today())
    throw new AppError(422, 'FUTURE_WORK_DATE', 'The work date cannot be in the future');

  for (const item of items) {
    const decision = item.current?.decision;
    if (disputed(item)) continue;
    if (assessment.submittedAt ? decision !== 'MORE_EVIDENCE' : decision && decision !== 'MORE_EVIDENCE') {
      throw new AppError(
        422,
        'SKILL_DECIDED',
        assessment.submittedAt
          ? `Evidence can only be added to "${item.name}" if the reviewer asks for more, or while you disagree with its level`
          : `"${item.name}" already has a decision`,
      );
    }
  }

  const reopened = items.filter((i) => i.current?.decision === 'MORE_EVIDENCE');
  const evidence = await prisma.$transaction(async (tx) => {
    const created = await tx.evidence.create({
      data: {
        assessmentId: id,
        title,
        kind: kind.toUpperCase(),
        notes: notes || null,
        workDate: workDate ? new Date(`${workDate}T00:00:00Z`) : null,
        addedById: auth.userId,
        skills: { create: items.map((i) => ({ itemId: i.id })) },
        files: {
          create: files.map((f) => ({
            fileName: f.originalname,
            mimeType: f.mimetype,
            sizeBytes: f.size,
            data: f.buffer,
          })),
        },
      },
      select: { id: true },
    });
    if (reopened.length) {
      await tx.assessmentItem.updateMany({
        where: { id: { in: reopened.map((i) => i.id) } },
        data: { currentVerificationId: null },
      });
    }
    return created;
  });
  await logEvent(id, auth, 'Evidence added', `${title} (${items.map((i) => i.name).join(', ')})`);
  await aiEvent(
    auth.organisationId,
    'evidence.submitted',
    { type: 'employee', id: assessment.employeeId },
    {
      employee_id: assessment.employeeId,
      evidence_id: evidence.id,
      assessment_id: id,
    },
  );
  return { evidenceId: evidence.id, assessment: await getAssessment(auth, id) };
}

export async function evidenceFile(auth, id, evidenceId, fileId) {
  await load(auth, id); // visibility
  const file = await prisma.evidenceFile.findFirst({
    where: { id: fileId, evidenceId, evidence: { assessmentId: id } },
    select: { fileName: true, mimeType: true, data: true },
  });
  if (!file) throw AppError.notFound('File not found');
  return file;
}

/** Every skill self-rated; ratings at or above evidenceRequiredFrom need evidence. */
export async function submit(auth, id) {
  const { assessment, access } = await load(auth, id);
  asEmployee(access);
  selfWindow(assessment);
  const from = assessment.cycle.evidenceRequiredFrom;
  const problems = [
    ...assessment.items.filter((i) => i.selfLevel === null).map((i) => `Rate yourself on "${i.name}"`),
    ...(from
      ? assessment.items
          .filter((i) => i.selfLevel !== null && i.selfLevel >= from && i.evidence.length === 0)
          .map((i) => `Add evidence for "${i.name}" (rated ${i.selfLevel})`)
      : []),
  ];
  if (problems.length) {
    throw new AppError(422, 'NOT_READY', 'The self-assessment is not complete', { problems });
  }
  const done = await prisma.assessment.updateMany({
    where: { id, submittedAt: null },
    data: { submittedAt: new Date() },
  });
  if (done.count === 0)
    throw new AppError(409, 'ALREADY_SUBMITTED', 'The self-assessment has already been submitted');
  await logEvent(id, auth, 'Self-assessment submitted');
  await notify(assessment.organisationId, [assessment.reviewerUserId], {
    kind: 'assessment_submitted',
    title: `${assessment.employeeName} submitted their self-assessment`,
    body: 'It is ready for your review.',
    link: `/assessments/${id}`,
  });
  return getAssessment(auth, id);
}

// ---------------------------------------------------------------------------------------------
// Reviewer decisions
// ---------------------------------------------------------------------------------------------

/** Applies the decision rules to one skill and returns the level to record. */
function checkDecision(item, input) {
  const recommendationLevel =
    typeof item.recommendation?.level === 'number' ? item.recommendation.level : null;

  let level = null;
  if (input.decision === 'verified') {
    level =
      input.level ??
      (recommendationLevel !== null && recommendationLevel >= item.requiredLevel
        ? recommendationLevel
        : item.requiredLevel);
    if (level < item.requiredLevel) {
      throw new AppError(
        422,
        'LEVEL_BELOW_REQUIRED',
        `A verified level must be at least ${item.requiredLevel}`,
      );
    }
  } else if (input.decision === 'not_verified') {
    level = input.level;
    if (level === undefined || level === null)
      throw new AppError(422, 'LEVEL_REQUIRED', 'Give the level you saw');
    if (level >= item.requiredLevel) {
      throw new AppError(
        422,
        'LEVEL_NOT_BELOW_REQUIRED',
        `A not verified level must be below ${item.requiredLevel}`,
      );
    }
    if ((input.nextAction ?? '').length < 5) {
      throw new AppError(422, 'NEXT_ACTION_REQUIRED', 'Describe the next action (at least 5 characters)');
    }
  } else if (input.level !== undefined && input.level !== null) {
    throw new AppError(422, 'NO_LEVEL_FOR_MORE_EVIDENCE', 'Asking for more evidence takes no level');
  }
  if (level !== null && recommendationLevel !== null && level !== recommendationLevel) {
    if ((input.adjustmentReason ?? '').length < 10) {
      throw new AppError(
        422,
        'ADJUSTMENT_REASON_REQUIRED',
        'Explain why the level differs from the BCMS recommendation (at least 10 characters)',
      );
    }
  }

  return { level, recommendationLevel };
}

export async function decide(auth, id, skillId, input) {
  const { assessment, access } = await load(auth, id);
  if (!access.isReviewer) throw new AppError(403, 'NOT_REVIEWER', 'Only the assigned reviewer can decide');
  if (access.isEmployee) throw new AppError(403, 'OWN_ASSESSMENT', 'Nobody may review their own assessment');
  if (assessment.cycle.status !== 'ACTIVE')
    throw new AppError(409, 'CYCLE_NOT_ACTIVE', 'This assessment cycle is not open');
  if (!assessment.submittedAt) {
    throw new AppError(422, 'NOT_SUBMITTED', 'The employee has not submitted their self-assessment yet');
  }
  const item = itemOf(assessment, skillId);
  // After release, only a skill whose requested evidence has arrived can be decided again.
  if (assessment.releasedAt) {
    const last = item.verifications.at(-1);
    if (item.current || last?.decision !== 'MORE_EVIDENCE') {
      throw new AppError(
        409,
        'RELEASED',
        'Results have been released; only skills with new evidence can be decided',
      );
    }
  }
  const { level, recommendationLevel } = checkDecision(item, input);

  const late = Boolean(assessment.cycle.verifyBy) && today() > day(assessment.cycle.verifyBy);
  await prisma.$transaction(async (tx) => {
    const v = await tx.verification.create({
      data: {
        itemId: item.id,
        decision: input.decision.toUpperCase(),
        level,
        feedback: input.feedback,
        late,
        byUserId: auth.userId,
        recommendationLevel,
        adjustmentReason: input.adjustmentReason || null,
        nextAction: input.decision === 'not_verified' ? input.nextAction : null,
      },
      select: { id: true },
    });
    await tx.assessmentItem.update({ where: { id: item.id }, data: { currentVerificationId: v.id } });
    if (assessment.releasedAt && level !== null) {
      await syncCapabilities(
        tx,
        assessment,
        [{ ...item, current: { level, createdAt: new Date() } }],
        auth.userId,
      );
    }
  });
  const label = {
    verified: 'Verified',
    not_verified: 'Not verified',
    more_evidence: 'More evidence requested',
  }[input.decision];
  await logEvent(
    id,
    auth,
    `${label}: ${item.name}`,
    level !== null ? `Level ${level}${late ? ' (late)' : ''}` : null,
  );
  if (input.decision === 'more_evidence') {
    await notify(assessment.organisationId, [assessment.employee.userId], {
      kind: 'more_evidence_requested',
      title: `More evidence requested: ${item.name}`,
      body: input.feedback,
      link: `/assessments/${id}`,
    });
  }
  return getAssessment(auth, id);
}

/**
 * Copies released results into the employee's capability record (the Manager Hub reads it):
 * self-ratings, and the verified or observed level of each decided skill.
 */
export async function syncCapabilities(tx, assessment, items, verifiedById, { announce = true } = {}) {
  const verifiedKeys = items.filter((i) => typeof i.current?.level === 'number').map((i) => i.skillKey);
  // Releasing a cycle's results tells the AI service once, as assessment.cycle.completed.
  if (announce && verifiedKeys.length) {
    // Outside the transaction: if it rolls back, the AI service only re-reads unchanged data.
    await aiEvent(
      assessment.organisationId,
      'capability.verified',
      { type: 'employee', id: assessment.employeeId },
      {
        employee_id: assessment.employeeId,
        assessment_id: assessment.id,
        skill_ids: verifiedKeys,
      },
    );
  }
  for (const item of items) {
    const level = item.current?.level;
    const verified = typeof level === 'number';
    const data = {
      skillName: item.name,
      ...(item.selfLevel !== null &&
        item.selfLevel !== undefined && {
          selfAssessedLevel: item.selfLevel,
          selfAssessedAt: item.selfRatedAt ?? new Date(),
        }),
      ...(verified && { verifiedLevel: level, verifiedAt: new Date(), verifiedById }),
    };
    await tx.employeeCapability.upsert({
      where: { employeeId_skillKey: { employeeId: assessment.employeeId, skillKey: item.skillKey } },
      create: {
        organisationId: assessment.organisationId,
        employeeId: assessment.employeeId,
        skillKey: item.skillKey,
        ...data,
      },
      update: data,
    });
  }
}

// ---------------------------------------------------------------------------------------------
// Stage 2: extensions, reviewer changes, reasonable adjustments
// ---------------------------------------------------------------------------------------------

const asReviewerOrManager = (auth, access) => {
  if (!access.isReviewer && !auth.permissions.includes('assessments.manage')) {
    throw new AppError(403, 'NOT_REVIEWER', 'Only the reviewer or an assessment manager can do this');
  }
};

/** A later deadline for one employee: only before submission, after endsOn, no later than verifyBy. */
export async function grantExtension(auth, id, { until, reason }) {
  const { assessment, access } = await load(auth, id);
  asReviewerOrManager(auth, access);
  if (assessment.cycle.status !== 'ACTIVE')
    throw new AppError(409, 'CYCLE_NOT_ACTIVE', 'This assessment cycle is not open');
  if (assessment.submittedAt)
    throw new AppError(409, 'ALREADY_SUBMITTED', 'The self-assessment has already been submitted');
  const endsOn = day(assessment.cycle.endsOn);
  const verifyBy = day(assessment.cycle.verifyBy);
  if (until <= endsOn || until > verifyBy) {
    throw new AppError(
      422,
      'EXTENSION_OUT_OF_RANGE',
      `The new deadline must fall after ${endsOn} and no later than ${verifyBy}`,
    );
  }
  await prisma.assessment.update({
    where: { id },
    data: {
      extensionUntil: new Date(`${until}T00:00:00Z`),
      extensionReason: reason,
      extensionById: auth.userId,
      extensionAt: new Date(),
    },
  });
  await logEvent(id, auth, 'Deadline extended', `To ${until}: ${reason}`);
  await notify(assessment.organisationId, [assessment.employee.userId], {
    kind: 'deadline_extended',
    title: `Your self-assessment deadline is now ${until}`,
    link: `/assessments/${id}`,
  });
  return getAssessment(auth, id);
}

/**
 * Who can take over as reviewer: line managers (current employees with direct reports and an
 * active account) and assessment managers, except the employee and the current reviewer.
 */
async function reviewerCandidates(auth, assessment) {
  const [managers, admins] = await Promise.all([
    prisma.user.findMany({
      where: {
        organisationId: auth.organisationId,
        isActive: true,
        employee: { removedAt: null, directReports: { some: { removedAt: null } } },
      },
      select: { id: true, firstName: true, lastName: true, email: true },
    }),
    prisma.user.findMany({
      where: {
        organisationId: auth.organisationId,
        isActive: true,
        role: { is: { OR: [{ isSystem: true }, { permissions: { has: 'assessments.manage' } }] } },
      },
      select: { id: true, firstName: true, lastName: true, email: true },
    }),
  ]);
  const options = new Map();
  for (const [list, kind] of [
    [managers, 'line_manager'],
    [admins, 'hr_admin'],
  ]) {
    for (const u of list) {
      if (u.id === assessment.employee.userId || u.id === assessment.reviewerUserId) continue;
      const seen = options.get(u.id);
      options.set(u.id, { id: u.id, name: name(u), email: u.email, kinds: [...(seen?.kinds ?? []), kind] });
    }
  }
  return [...options.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function reviewerOptions(auth, id) {
  const { assessment, access } = await load(auth, id);
  asReviewerOrManager(auth, access);
  return { options: await reviewerCandidates(auth, assessment) };
}

export async function changeReviewer(auth, id, { reviewerUserId, reason }) {
  const { assessment, access } = await load(auth, id);
  asReviewerOrManager(auth, access);
  if (assessment.releasedAt) throw new AppError(409, 'RELEASED', 'Results have been released');
  const options = await reviewerCandidates(auth, assessment);
  const next = options.find((o) => o.id === reviewerUserId);
  if (!next) throw new AppError(422, 'NOT_A_REVIEWER_OPTION', 'Choose someone from the reviewer options');
  await prisma.assessment.update({ where: { id }, data: { reviewerUserId } });
  await logEvent(id, auth, 'Reviewer changed', `To ${next.name}: ${reason}`);
  await notify(assessment.organisationId, [reviewerUserId], {
    kind: 'reviewer_assigned',
    title: `You are now reviewing ${assessment.employeeName}'s assessment`,
    body: reason,
    link: `/assessments/${id}`,
  });
  return getAssessment(auth, id);
}

export async function requestAdjustment(auth, id, request) {
  const { assessment, access } = await load(auth, id);
  asEmployee(access);
  if (assessment.cycle.status !== 'ACTIVE')
    throw new AppError(409, 'CYCLE_NOT_ACTIVE', 'This assessment cycle is not open');
  await prisma.adjustmentRequest.create({ data: { assessmentId: id, request } });
  await logEvent(id, auth, 'Reasonable adjustment requested');
  await notify(assessment.organisationId, [assessment.reviewerUserId], {
    kind: 'adjustment_requested',
    title: `${assessment.employeeName} asked for a reasonable adjustment`,
    body: request,
    link: `/assessments/${id}`,
  });
  return getAssessment(auth, id);
}

export async function respondAdjustment(auth, id, index, text) {
  const { assessment, access } = await load(auth, id);
  asReviewerOrManager(auth, access);
  const target = assessment.adjustments[index];
  if (!target) throw AppError.notFound('Adjustment request not found');
  const user = await prisma.user.findUnique({
    where: { id: auth.userId },
    select: { firstName: true, lastName: true },
  });
  const done = await prisma.adjustmentRequest.updateMany({
    where: { id: target.id, respondedAt: null },
    data: { responseText: text, responseById: auth.userId, responseBy: name(user), respondedAt: new Date() },
  });
  if (done.count === 0) throw new AppError(409, 'ALREADY_ANSWERED', 'This request has already been answered');
  await logEvent(id, auth, 'Reasonable adjustment answered');
  await notify(assessment.organisationId, [assessment.employee.userId], {
    kind: 'adjustment_answered',
    title: 'Your adjustment request has been answered',
    body: text,
    link: `/assessments/${id}`,
  });
  return getAssessment(auth, id);
}

// ---------------------------------------------------------------------------------------------
// Stage 3: disagreements and second reviews
// ---------------------------------------------------------------------------------------------

/** One disagreement per skill, with a reason, within 10 working days of release; the skill must have a level. */
export async function disagree(auth, id, skillId, reason) {
  const { assessment, access } = await load(auth, id);
  asEmployee(access);
  if (!assessment.releasedAt) throw new AppError(409, 'NOT_RELEASED', 'Results have not been released yet');
  const until = addWorkingDays(assessment.releasedAt, DISAGREEMENT_WORKING_DAYS);
  if (today() > until) {
    throw new AppError(422, 'DISAGREEMENT_WINDOW_CLOSED', `Disagreements had to be raised by ${until}`);
  }
  const item = itemOf(assessment, skillId);
  if (item.disagreementAt)
    throw new AppError(409, 'ALREADY_DISAGREED', 'You have already disagreed with this skill');
  if (typeof item.current?.level !== 'number') {
    throw new AppError(422, 'NO_LEVEL', 'Only a skill with a level can be disputed');
  }
  await prisma.assessmentItem.update({
    where: { id: item.id },
    data: { disagreementReason: reason, disagreementAt: new Date() },
  });
  await logEvent(id, auth, `Disagreement raised: ${item.name}`, reason);
  return getAssessment(auth, id);
}

/** Open disagreements: all of them for assessments.manage, else those assigned to the caller. */
export async function listDisagreements(auth) {
  const manager = auth.permissions.includes('assessments.manage');
  const items = await prisma.assessmentItem.findMany({
    where: {
      disagreementAt: { not: null },
      disagreementOutcome: null,
      assessment: { organisationId: auth.organisationId },
      ...(!manager && { disagreementReviewerId: auth.userId }),
    },
    select: {
      id: true,
      skillKey: true,
      name: true,
      requiredLevel: true,
      disagreementReason: true,
      disagreementAt: true,
      disagreementReviewerId: true,
      current: { select: { decision: true, level: true, by: person } },
      assessment: {
        select: {
          id: true,
          employeeName: true,
          jobRoleTitle: true,
          cycle: { select: { id: true, name: true } },
        },
      },
    },
    orderBy: { disagreementAt: 'asc' },
  });
  const reviewerIds = [...new Set(items.map((i) => i.disagreementReviewerId).filter(Boolean))];
  const reviewers = new Map(
    (await prisma.user.findMany({ where: { id: { in: reviewerIds } }, select: person.select })).map((u) => [
      u.id,
      name(u),
    ]),
  );
  return {
    disagreements: items.map((i) => ({
      assessmentId: i.assessment.id,
      employee: i.assessment.employeeName,
      jobRoleTitle: i.assessment.jobRoleTitle,
      cycle: i.assessment.cycle,
      skill: { id: i.id, skillKey: i.skillKey, name: i.name, required: i.requiredLevel },
      originalDecision: i.current && {
        decision: lower(i.current.decision),
        level: i.current.level,
        by: i.current.by && { id: i.current.by.id, name: name(i.current.by) },
      },
      reason: i.disagreementReason,
      at: i.disagreementAt,
      secondReviewer: i.disagreementReviewerId
        ? { id: i.disagreementReviewerId, name: reviewers.get(i.disagreementReviewerId) ?? null }
        : null,
    })),
  };
}

/** assessments.manage assigns a second reviewer: not the employee, and not whoever made the original decision. */
export async function assignSecondReviewer(auth, id, skillId, reviewerUserId) {
  if (!auth.permissions.includes('assessments.manage')) throw AppError.forbidden();
  const { assessment } = await load(auth, id);
  const item = itemOf(assessment, skillId);
  if (!item.disagreementAt || item.disagreementOutcome) {
    throw new AppError(409, 'NO_OPEN_DISAGREEMENT', 'This skill has no open disagreement');
  }
  if (item.current?.by?.id === reviewerUserId) {
    throw new AppError(
      422,
      'ORIGINAL_REVIEWER',
      'The second reviewer must not be the person who made the original decision',
    );
  }
  if (assessment.employee.userId === reviewerUserId) {
    throw new AppError(422, 'OWN_ASSESSMENT', 'Nobody may review their own assessment');
  }
  const user = await prisma.user.findFirst({
    where: { id: reviewerUserId, organisationId: auth.organisationId, isActive: true },
    select: person.select,
  });
  if (!user)
    throw new AppError(422, 'UNKNOWN_USER', 'That person has no active account in this organisation');
  await prisma.assessmentItem.update({
    where: { id: item.id },
    data: { disagreementReviewerId: reviewerUserId },
  });
  await logEvent(id, auth, `Second reviewer assigned: ${item.name}`, name(user));
  await notify(assessment.organisationId, [reviewerUserId], {
    kind: 'second_review_assigned',
    title: `Second review: ${assessment.employeeName}, ${item.name}`,
    body: item.disagreementReason,
    link: `/assessments/${id}`,
  });
  return getAssessment(auth, id);
}

/**
 * The second reviewer's decision. It must end with a level (no "more evidence"), follows the
 * normal decision rules, and records whether the level changed. The capability record follows it.
 */
export async function secondReviewDecision(auth, id, skillId, input) {
  const { assessment } = await load(auth, id);
  const item = itemOf(assessment, skillId);
  if (!item.disagreementAt || item.disagreementOutcome) {
    throw new AppError(409, 'NO_OPEN_DISAGREEMENT', 'This skill has no open disagreement');
  }
  if (item.disagreementReviewerId !== auth.userId) {
    throw new AppError(403, 'NOT_SECOND_REVIEWER', 'Only the assigned second reviewer can decide');
  }
  if (input.decision === 'more_evidence') {
    throw new AppError(422, 'LEVEL_REQUIRED', 'A second review must end with a level');
  }
  const { level, recommendationLevel } = checkDecision(item, input);
  const outcome = level === item.current?.level ? 'upheld' : 'changed';
  await prisma.$transaction(async (tx) => {
    const v = await tx.verification.create({
      data: {
        itemId: item.id,
        decision: input.decision.toUpperCase(),
        level,
        feedback: input.feedback,
        byUserId: auth.userId,
        recommendationLevel,
        adjustmentReason: input.adjustmentReason || null,
        nextAction: input.decision === 'not_verified' ? input.nextAction : null,
        secondReview: true,
      },
      select: { id: true },
    });
    await tx.assessmentItem.update({
      where: { id: item.id },
      data: { currentVerificationId: v.id, disagreementOutcome: outcome, disagreementDecidedAt: new Date() },
    });
    await syncCapabilities(tx, assessment, [{ ...item, current: { level } }], auth.userId);
  });
  await logEvent(id, auth, `Second review: ${item.name}`, `Level ${level} (${outcome})`);
  await notify(assessment.organisationId, [assessment.employee.userId], {
    kind: 'second_review_decided',
    title: `Second review of ${item.name}: level ${level} (${outcome})`,
    body: input.feedback,
    link: `/assessments/${id}`,
  });
  return getAssessment(auth, id);
}
