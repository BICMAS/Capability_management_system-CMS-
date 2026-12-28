import { frameworkOf } from '../../lib/levels.js';
import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../utils/AppError.js';
import { skillKeyOf } from '../../lib/skillKey.js';
import { AI_ROLEPLAY, markedByPerson } from '../../lib/assessmentOptions.js';
import {
  isAgreed,
  profileVersion,
  toAssessmentHistory,
  toDepartmentUnit,
  toCapability,
  toCatalogueItem,
  toDirectReport,
  toEmployee,
  toEvidence,
  toFrameworkLevel,
  toLearningRecord,
  toOrganisationUnit,
  toPerformanceSummary,
  toRole,
  toRoleProfile,
  toSkill,
} from './ai.mappers.js';
import { nameKeyOf } from '../settings/settings.service.js';
import { planById, plansOf } from '../developmentPlans/developmentPlans.service.js';

/**
 * Read-only data for the AI service. It calls with the signed-in user's own token, so every query
 * is limited to req.auth.organisationId and to what that person may see:
 *   - their own employee record, and their direct reports;
 *   - their own job role, and their direct reports' job roles;
 *   - anyone's record with users.view, and any job role with structure.view;
 *   - the organisation's learning library (everyone, as in the app).
 * Records they may not see answer 404, so ids cannot be probed.
 */

const can = (auth, permission) => auth.permissions.includes(permission);

/** The caller's own current employee record, or null when their account is not linked to one. */
async function callerEmployee(auth) {
  return prisma.employee.findFirst({
    where: { userId: auth.userId, organisationId: auth.organisationId, removedAt: null },
    select: { id: true, jobRoleId: true },
  });
}

/**
 * BE-064: the organisation's recruitment assessment library, one item per question, for the AI
 * service to index and to avoid drafting duplicates. Retired assessments are left out. Answer keys
 * are not included. updated_since matches a question or its assessment (its linked roles) changing.
 * Pages are ordered by question id.
 */
export async function getLibrary(auth, query) {
  const since = query.updated_since ? new Date(query.updated_since) : null;
  const rows = await prisma.orgAssessmentQuestion.findMany({
    where: {
      assessment: { organisationId: auth.organisationId, status: { not: 'retired' } },
      ...(since && { OR: [{ updatedAt: { gte: since } }, { assessment: { updatedAt: { gte: since } } }] }),
      ...(query.cursor && { id: { gt: query.cursor } }),
    },
    select: {
      id: true,
      title: true,
      text: true,
      responseType: true,
      competency: true,
      rubric: true,
      scenarioId: true,
      updatedAt: true,
      options: { orderBy: { position: 'asc' }, select: { id: true, text: true } },
      assessment: {
        select: { id: true, status: true, updatedAt: true, roles: { select: { jobRoleId: true } } },
      },
    },
    orderBy: { id: 'asc' },
    take: query.limit + 1,
  });
  return paged(rows, query.limit, (q) => {
    const written = markedByPerson(q.responseType);
    const roleplay = q.responseType === AI_ROLEPLAY;
    const updated = q.updatedAt > q.assessment.updatedAt ? q.updatedAt : q.assessment.updatedAt;
    return {
      id: q.id,
      title: q.title,
      type: roleplay ? 'ai_roleplay' : written ? 'scenario' : 'situational_judgement',
      // Questions name a competency, not a library skill: its name key, as in role profiles.
      skill_id: skillKeyOf({ name: q.competency }),
      skill_name: q.competency,
      // Recruitment assessments set a target proficiency for the whole assessment, not a level.
      target_level: null,
      content: written
        ? { stem: q.text, rubric: q.rubric || null }
        : { stem: q.text, options: q.options.map((o) => ({ option_key: o.id, text: o.text })) },
      reusable_role_ids: q.assessment.roles.map((r) => r.jobRoleId),
      // An AI role-play's scenario in the AI service (BE-082).
      scenario_id: roleplay ? (q.scenarioId ?? null) : null,
      assessment_id: q.assessment.id,
      assessment_status: q.assessment.status,
      updated_at: updated.toISOString(),
    };
  });
}

/**
 * BE-005: which AI features the organisation's plan includes. BCMS keeps no AI token budget, so
 * ai_monthly_token_budget is null. Only for the caller's own organisation.
 */
export async function getEntitlements(auth, tenantId) {
  if (tenantId !== auth.organisationId) {
    throw new AppError(403, 'TENANT_MISMATCH', 'Entitlements can only be read for your own organisation');
  }
  const organisation = await prisma.organisation.findUnique({
    where: { id: tenantId },
    select: { features: true },
  });
  const has = (feature) => Boolean(organisation?.features?.includes(feature));
  return {
    ai_coaching: has('ai_coaching'),
    // AI development plans are part of the L&D Library feature, as plans are.
    ai_dev_plans: has('ld_library'),
    ai_talent_assessment: has('talent_assessment'),
    ai_monthly_token_budget: null,
  };
}

export async function getMe(auth) {
  const [user, employee] = await Promise.all([
    prisma.user.findUnique({ where: { id: auth.userId }, select: { role: { select: { name: true } } } }),
    callerEmployee(auth),
  ]);
  return {
    user_id: auth.userId,
    employee_id: employee?.id ?? null,
    tenant_id: auth.organisationId,
    roles: user?.role ? [user.role.name] : [],
  };
}

/**
 * An employee the caller may see: themself, a direct report, or anyone with users.view.
 * Anyone else answers 404, so ids cannot be probed.
 */
async function visibleEmployee(auth, id, select) {
  const employee = await prisma.employee.findFirst({
    where: { id, organisationId: auth.organisationId, removedAt: null },
    select: { ...select, userId: true, managerId: true },
  });
  if (!employee) throw AppError.notFound('Employee not found');

  if (employee.userId !== auth.userId && !can(auth, 'users.view')) {
    const caller = await callerEmployee(auth);
    if (!caller || employee.managerId !== caller.id) throw AppError.notFound('Employee not found');
  }
  return employee;
}

export async function getEmployee(auth, id) {
  const employee = await visibleEmployee(auth, id, {
    id: true,
    organisationId: true,
    fullName: true,
    jobRoleId: true,
    startDate: true,
    department: { select: { id: true, name: true } },
    jobRole: { select: { title: true, status: true, profileGeneratedAt: true, updatedAt: true } },
  });
  return toEmployee(employee);
}

/** BE-030: the employee's self-assessed and verified level in each skill. */
export async function getEmployeeCapabilities(auth, id) {
  await visibleEmployee(auth, id, { id: true });
  const capabilities = await prisma.employeeCapability.findMany({
    where: { employeeId: id, organisationId: auth.organisationId },
    orderBy: { skillName: 'asc' },
  });
  return { items: capabilities.map(toCapability), next_cursor: null };
}

export async function getDirectReports(auth, managerId) {
  if (!can(auth, 'users.view')) {
    const caller = await callerEmployee(auth);
    if (caller?.id !== managerId) throw AppError.forbidden();
  }
  const reports = await prisma.employee.findMany({
    where: { managerId, organisationId: auth.organisationId, removedAt: null },
    select: { id: true, fullName: true, jobRoleId: true },
    orderBy: { fullName: 'asc' },
  });
  return { items: reports.map(toDirectReport), next_cursor: null };
}

/** The organisation itself, then its departments (there are no divisions or teams yet). */
export async function getOrgUnits(auth, { parent_id: parentId, updated_since: updatedSince }) {
  const { organisationId } = auth;
  const [organisation, headcount, departments] = await Promise.all([
    prisma.organisation.findUnique({
      where: { id: organisationId },
      select: { id: true, name: true, updatedAt: true },
    }),
    prisma.employee.count({ where: { organisationId, removedAt: null } }),
    prisma.department.findMany({
      where: { organisationId },
      select: {
        id: true,
        name: true,
        updatedAt: true,
        _count: { select: { employees: { where: { removedAt: null } } } },
      },
      orderBy: { name: 'asc' },
    }),
  ]);
  const since = updatedSince ? new Date(updatedSince) : null;
  const items = [
    toOrganisationUnit(organisation, headcount),
    ...departments.map((d) => toDepartmentUnit(d, organisationId)),
  ].filter(
    (unit) => (!parentId || unit.parent_id === parentId) && (!since || new Date(unit.updated_at) >= since),
  );
  return { items, next_cursor: null };
}

async function assertMaySeeJobRole(auth, jobRoleId) {
  if (can(auth, 'structure.view')) return;
  const caller = await callerEmployee(auth);
  if (!caller) throw AppError.notFound('Job role not found');
  if (caller.jobRoleId === jobRoleId) return;
  const report = await prisma.employee.findFirst({
    where: { managerId: caller.id, jobRoleId, organisationId: auth.organisationId, removedAt: null },
    select: { id: true },
  });
  if (!report) throw AppError.notFound('Job role not found');
}

const roleSelect = {
  id: true,
  title: true,
  overview: true,
  status: true,
  jobDescription: true,
  profileGeneratedAt: true,
  updatedAt: true,
  department: { select: { id: true, name: true } },
  _count: { select: { employees: { where: { removedAt: null } } } },
};

export async function getRole(auth, id) {
  await assertMaySeeJobRole(auth, id);
  const jobRole = await prisma.jobRole.findFirst({
    where: { id, organisationId: auth.organisationId },
    select: roleSelect,
  });
  if (!jobRole) throw AppError.notFound('Job role not found');
  return toRole(jobRole);
}

/**
 * The skills a job role requires: approved skills of an approved or published role. A draft answers
 * 404, so unreviewed AI suggestions are never used to judge anyone.
 */
export async function getRoleProfile(auth, id, version) {
  await assertMaySeeJobRole(auth, id);
  const jobRole = await prisma.jobRole.findFirst({
    where: { id, organisationId: auth.organisationId },
    select: {
      id: true,
      title: true,
      status: true,
      profileGeneratedAt: true,
      updatedAt: true,
      skills: {
        where: { isApproved: true },
        select: { id: true, skillRef: true, name: true, category: true, requiredLevel: true, weight: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      },
    },
  });
  if (!jobRole || !isAgreed(jobRole)) throw AppError.notFound('This role has no approved skills profile');
  if (version && version !== profileVersion(jobRole)) {
    throw AppError.notFound('This version of the skills profile is not available');
  }
  return toRoleProfile(jobRole);
}

/**
 * BE-022: a skill by its skillKey ("ref:<code>" or "name:<name>"), from the skills library, or
 * else from a job role profile in the organisation (approved skills first). Anyone in the
 * organisation may read skills, as with /api/v1/skills.
 */
export async function getSkill(auth, skillKey) {
  const organisationId = auth.organisationId;
  const at = skillKey.indexOf(':');
  const byRef = skillKey.slice(0, at).toLowerCase() === 'ref';
  const value = skillKey.slice(at + 1).trim();

  const library = await prisma.skill.findFirst({
    where: byRef
      ? { organisationId, ref: { equals: value, mode: 'insensitive' } }
      : { organisationId, nameKey: nameKeyOf(value) },
    select: {
      name: true,
      category: true,
      description: true,
      levels: true,
      status: true,
      isActive: true,
      updatedAt: true,
    },
    orderBy: { updatedAt: 'desc' },
  });
  const skill =
    library ??
    (await prisma.jobRoleSkill.findFirst({
      where: {
        jobRole: { organisationId },
        ...(byRef
          ? { skillRef: { equals: value, mode: 'insensitive' } }
          : { name: { equals: value, mode: 'insensitive' } }),
      },
      select: { name: true, category: true, description: true, updatedAt: true },
      orderBy: [{ isApproved: 'desc' }, { updatedAt: 'desc' }],
    }));
  if (!skill) throw AppError.notFound('Skill not found');

  const organisation = await prisma.organisation.findUnique({
    where: { id: organisationId },
    select: { levelFramework: true, updatedAt: true },
  });
  const key = byRef ? `ref:${value.toLowerCase()}` : `name:${nameKeyOf(value)}`;
  return toSkill(
    key,
    skill,
    frameworkOf(organisation?.levelFramework),
    organisation?.updatedAt ?? skill.updatedAt,
  );
}

// BE-050  GET /api/ai/v1/development-plans?employee_id=&status=
export async function getDevelopmentPlans(auth, { employee_id: employeeId, status }) {
  await visibleEmployee(auth, employeeId, { id: true });
  return { items: await plansOf(auth.organisationId, employeeId, status), next_cursor: null };
}

// BE-051  GET /api/ai/v1/development-plans/:id  (a plan whose employee the caller may not see is not found)
export async function getDevelopmentPlan(auth, id) {
  const plan = await planById(auth.organisationId, id);
  if (!plan) throw AppError.notFound('Development plan not found');
  try {
    await visibleEmployee(auth, plan.employee_id, { id: true });
  } catch {
    throw AppError.notFound('Development plan not found');
  }
  return plan;
}

/**
 * Skill ids from ?skill_id=, joined with commas by the AI service. A skill name may hold a comma
 * itself, so only a comma before the next "ref:" or "name:" separates two ids.
 */
function skillIdsOf(text) {
  return text
    .split(/,(?=\s*(?:ref|name):)/i)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * BE-040: the organisation's learning library, everyone in it may read it (as at
 * GET /learning/resources). Optional filters: skill (any of), active or retired, changed since.
 * Pages are ordered by id; next_cursor is the last id when there is more.
 */
export async function getCatalogue(auth, query) {
  const skillIds = query.skill_id ? skillIdsOf(query.skill_id) : [];
  const rows = await prisma.learningResource.findMany({
    where: {
      organisationId: auth.organisationId,
      ...(query.status && { isActive: query.status === 'active' }),
      ...(skillIds.length && { skillKeys: { hasSome: skillIds } }),
      ...(query.updated_since && { updatedAt: { gte: new Date(query.updated_since) } }),
      ...(query.cursor && { id: { gt: query.cursor } }),
    },
    orderBy: { id: 'asc' },
    take: query.limit + 1,
  });
  const page = rows.slice(0, query.limit);
  return {
    items: page.map(toCatalogueItem),
    next_cursor: rows.length > query.limit ? page.at(-1).id : null,
  };
}

/** BE-041: one library resource, retired ones included, so the AI can tell a draft it is retired. */
export async function getCatalogueItem(auth, id) {
  const resource = await prisma.learningResource.findFirst({
    where: { id, organisationId: auth.organisationId },
  });
  if (!resource) throw AppError.notFound('Learning resource not found');
  return toCatalogueItem(resource);
}

/** BE-042: an employee's training, newest first, for someone who may see the employee. */
export async function getLearningRecords(auth, employeeId) {
  await visibleEmployee(auth, employeeId, { id: true });
  const training = await prisma.trainingItem.findMany({
    where: { employeeId, organisationId: auth.organisationId },
    include: { resource: { select: { type: true, provider: true, skillKeys: true } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
  });
  return { items: training.map(toLearningRecord), next_cursor: null };
}

/** Pages ordered by id: take one more than asked for, and next_cursor is the last id when there is more. */
function paged(rows, limit, map) {
  const page = rows.slice(0, limit);
  return { items: page.map(map), next_cursor: rows.length > limit ? page.at(-1).id : null };
}

async function frameworkOfOrganisation(organisationId) {
  const organisation = await prisma.organisation.findUnique({
    where: { id: organisationId },
    select: { levelFramework: true, updatedAt: true },
  });
  return { framework: frameworkOf(organisation?.levelFramework), updatedAt: organisation?.updatedAt };
}

/** BE-020: the organisation's level framework (its own wording, or the SFIA defaults). Anyone may read it. */
export async function getFrameworkLevels(auth) {
  const { framework } = await frameworkOfOrganisation(auth.organisationId);
  return { items: framework.map(toFrameworkLevel), next_cursor: null };
}

/**
 * BE-021, BE-026: the skills library, in the same shape as BE-022. Anyone in the organisation may
 * read it. Library skills are draft, published or archived (retired), never awaiting review. A skill's levels come
 * from the level framework, so when the organisation changed since updated_since, every skill did.
 */
export async function getSkills(auth, query) {
  const organisationId = auth.organisationId;
  if (query.status === 'awaiting_review') return { items: [], next_cursor: null };
  const { framework, updatedAt } = await frameworkOfOrganisation(organisationId);
  const since = query.updated_since ? new Date(query.updated_since) : null;
  const rows = await prisma.skill.findMany({
    where: {
      organisationId,
      ...(query.status && { status: query.status === 'archived' ? 'retired' : query.status }),
      ...(query.category && { category: { equals: query.category, mode: 'insensitive' } }),
      ...(query.q && {
        OR: [
          { name: { contains: query.q, mode: 'insensitive' } },
          { description: { contains: query.q, mode: 'insensitive' } },
        ],
      }),
      ...(since && !(updatedAt >= since) && { updatedAt: { gte: since } }),
      ...(query.cursor && { id: { gt: query.cursor } }),
    },
    select: {
      id: true,
      name: true,
      ref: true,
      category: true,
      description: true,
      levels: true,
      status: true,
      isActive: true,
      updatedAt: true,
    },
    orderBy: { id: 'asc' },
    take: query.limit + 1,
  });
  return paged(rows, query.limit, (skill) =>
    toSkill(
      skillKeyOf({ skillRef: skill.ref, name: skill.name }),
      skill,
      framework,
      updatedAt ?? skill.updatedAt,
    ),
  );
}

const ROLE_STATUSES = {
  draft: ['NOT_PROFILED', 'DRAFT'],
  awaiting_review: ['AWAITING_REVIEW'],
  changes_requested: ['CHANGES_REQUESTED'],
  approved: ['APPROVED'],
  published: ['PUBLISHED'],
};

/**
 * BE-025: job roles. With structure.view, or a service token (BE-003, the AI service's index feed),
 * every one in the organisation; otherwise the caller's own job role and their direct reports' (as
 * GET /roles/:id).
 */
export async function getRoles(auth, query) {
  let ids;
  if (!auth.service && !can(auth, 'structure.view')) {
    const caller = await callerEmployee(auth);
    if (!caller) return { items: [], next_cursor: null };
    const reports = await prisma.employee.findMany({
      where: { managerId: caller.id, organisationId: auth.organisationId, removedAt: null },
      select: { jobRoleId: true },
    });
    ids = [caller.jobRoleId, ...reports.map((r) => r.jobRoleId)].filter(Boolean);
  }
  const rows = await prisma.jobRole.findMany({
    where: {
      organisationId: auth.organisationId,
      ...((ids || query.cursor) && {
        id: { ...(ids && { in: ids }), ...(query.cursor && { gt: query.cursor }) },
      }),
      ...(query.status && { status: { in: ROLE_STATUSES[query.status] } }),
      ...(query.updated_since && { updatedAt: { gte: new Date(query.updated_since) } }),
    },
    select: roleSelect,
    orderBy: { id: 'asc' },
    take: query.limit + 1,
  });
  return paged(rows, query.limit, toRole);
}

const canSeeAllAssessments = (auth) => can(auth, 'assessments.view') || can(auth, 'assessments.manage');

/** Who may see an assessment, as in the app: the employee, their reviewers, or assessments.view/manage. */
const assessmentAccessSelect = {
  employeeId: true,
  reviewerUserId: true,
  releasedAt: true,
  employee: { select: { userId: true } },
  items: { select: { disagreementReviewerId: true } },
};

/** null when the caller may not see the assessment; otherwise whether they see reviewers' decisions. */
function assessmentAccess(auth, assessment) {
  const isEmployee = Boolean(assessment.employee.userId) && assessment.employee.userId === auth.userId;
  const isReviewer =
    assessment.reviewerUserId === auth.userId ||
    assessment.items.some((i) => i.disagreementReviewerId === auth.userId);
  const all = canSeeAllAssessments(auth);
  if (!isEmployee && !isReviewer && !all) return null;
  // Until results are released, the employee sees only "more evidence" requests.
  return { seesDecisions: Boolean(assessment.releasedAt) || isReviewer || all };
}

/**
 * BE-031: an employee's assessments, one row per skill, newest cycle first. Scheduled cycles have no
 * assessments yet. Only assessments the caller may see are included.
 */
export async function getAssessmentHistory(auth, employeeId) {
  const assessments = await prisma.assessment.findMany({
    where: { employeeId, organisationId: auth.organisationId },
    select: {
      cycleId: true,
      reviewerUserId: true,
      releasedAt: true,
      employee: { select: { userId: true } },
      items: {
        select: {
          skillKey: true,
          name: true,
          selfLevel: true,
          disagreementReviewerId: true,
          current: { select: { level: true } },
        },
        orderBy: { sortOrder: 'asc' },
      },
    },
    orderBy: [{ cycle: { year: 'desc' } }, { cycle: { number: 'desc' } }, { createdAt: 'desc' }],
  });
  const visible = assessments
    .map((assessment) => ({ assessment, access: assessmentAccess(auth, assessment) }))
    .filter((v) => v.access);
  // Nothing to show: 404 unless the caller may see the employee (so ids cannot be probed).
  if (!visible.length && !canSeeAllAssessments(auth)) await visibleEmployee(auth, employeeId, { id: true });
  return {
    items: visible.flatMap(({ assessment, access }) =>
      assessment.items.map((item) => toAssessmentHistory(assessment, item, access.seesDecisions)),
    ),
    next_cursor: null,
  };
}

/** BE-032: the employee's current and completed goals, to someone who may see the employee. */
export async function getPerformanceSummary(auth, employeeId) {
  await visibleEmployee(auth, employeeId, { id: true });
  const goals = await prisma.goal.findMany({
    where: { employeeId, organisationId: auth.organisationId, status: { in: ['active', 'completed'] } },
    select: { title: true, status: true, progress: true, dueDate: true },
    orderBy: [{ dueDate: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
  });
  return toPerformanceSummary(employeeId, goals, new Date());
}

/** BE-070: a piece of assessment evidence, to someone who may see its assessment (others: 404). */
export async function getEvidence(auth, id) {
  const evidence = await prisma.evidence.findFirst({
    where: { id, assessment: { organisationId: auth.organisationId } },
    select: {
      id: true,
      assessmentId: true,
      title: true,
      kind: true,
      notes: true,
      createdAt: true,
      assessment: { select: assessmentAccessSelect },
      skills: {
        select: { item: { select: { skillKey: true, current: { select: { decision: true } } } } },
        orderBy: { item: { sortOrder: 'asc' } },
      },
      files: {
        select: { id: true, fileName: true, mimeType: true, sizeBytes: true },
        orderBy: { createdAt: 'asc' },
      },
    },
  });
  const access = evidence && assessmentAccess(auth, evidence.assessment);
  if (!access) throw AppError.notFound('Evidence not found');
  return toEvidence(evidence, access.seesDecisions);
}

/** BE-071: an evidence file's content, to someone who may see its assessment (others: 404). */
export async function getEvidenceFile(auth, id) {
  const file = await prisma.evidenceFile.findFirst({
    where: { id, evidence: { assessment: { organisationId: auth.organisationId } } },
    select: {
      fileName: true,
      mimeType: true,
      data: true,
      evidence: { select: { assessment: { select: assessmentAccessSelect } } },
    },
  });
  if (!file || !assessmentAccess(auth, file.evidence.assessment)) throw AppError.notFound('File not found');
  return file;
}
