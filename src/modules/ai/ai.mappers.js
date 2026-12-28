import { AGREED_PROFILE_STATUSES as AGREED } from '../../lib/profileStatus.js';
import { skillKeyOf } from '../../lib/skillKey.js';

/**
 * Turns our records into the shapes the AI service expects
 * (ai-service/src/cfp_ai/integrations/backend/dto.py). Field names are snake_case on purpose.
 *
 * Wording differs between the two: an AI service "role" is our JobRole, not our access Role.
 */

const CATEGORIES = ['technical', 'behavioural', 'knowledge'];

export function isAgreed(jobRole) {
  return AGREED.includes(jobRole.status);
}

/**
 * The version of a role's skills profile, or null when there is no agreed one.
 * Profiles have no version number yet, so this is the time the profile was generated.
 */
export function profileVersion(jobRole) {
  if (!isAgreed(jobRole)) return null;
  return (jobRole.profileGeneratedAt ?? jobRole.updatedAt).toISOString();
}

function toStatus(status) {
  // The AI service has no "not profiled" status.
  return status === 'NOT_PROFILED' ? 'draft' : status.toLowerCase();
}

function toDepartment(department) {
  return department ? { id: department.id, name: department.name } : null;
}

export function toEmployee(employee) {
  return {
    id: employee.id,
    user_id: employee.userId,
    tenant_id: employee.organisationId,
    name: employee.fullName,
    job_title: employee.jobRole?.title ?? null,
    department: toDepartment(employee.department),
    role_id: employee.jobRoleId,
    role_profile_version: employee.jobRole ? profileVersion(employee.jobRole) : null,
    manager_id: employee.managerId,
    joined_at: employee.startDate?.toISOString() ?? null,
  };
}

/** One skill level (BE-030). skill_id matches the requirements in /roles/:id/profile. */
export function toCapability(capability) {
  return {
    skill_id: capability.skillKey,
    name: capability.skillName,
    verified_level: capability.verifiedLevel,
    verified_at: capability.verifiedAt?.toISOString() ?? null,
    verified_by: capability.verifiedById,
    self_assessed_level: capability.selfAssessedLevel,
    self_assessed_at: capability.selfAssessedAt?.toISOString() ?? null,
    // Evidence uploads do not exist yet.
    evidence_ids: [],
  };
}

export function toDirectReport(employee) {
  return { employee_id: employee.id, name: employee.fullName, role_id: employee.jobRoleId };
}

export function toOrganisationUnit(organisation, headcount) {
  return {
    id: organisation.id,
    name: organisation.name,
    type: 'organisation',
    parent_id: null,
    manager_employee_id: null,
    headcount,
    updated_at: organisation.updatedAt.toISOString(),
  };
}

export function toDepartmentUnit(department, organisationId) {
  return {
    id: department.id,
    name: department.name,
    type: 'department',
    parent_id: organisationId,
    manager_employee_id: null, // departments have no head yet
    headcount: department._count.employees,
    updated_at: department.updatedAt.toISOString(),
  };
}

export function toRole(jobRole) {
  return {
    id: jobRole.id,
    title: jobRole.title,
    department: toDepartment(jobRole.department),
    status: toStatus(jobRole.status),
    current_profile_version: profileVersion(jobRole),
    overview: jobRole.overview || null,
    job_description: jobRole.jobDescription
      ? {
          text: jobRole.jobDescription,
          source: 'pasted', // we keep only the text, not how it arrived
          file_id: null,
          updated_at: jobRole.updatedAt.toISOString(),
        }
      : null,
    employee_count: jobRole._count.employees,
    updated_at: jobRole.updatedAt.toISOString(),
  };
}

function toCategory(category) {
  const key = (category ?? '').trim().toLowerCase();
  return CATEGORIES.includes(key) ? key : 'technical';
}

/** Skills without a level say nothing about what is required, so they are left out. */
export function toRoleProfile(jobRole) {
  return {
    role_id: jobRole.id,
    title: jobRole.title,
    version: profileVersion(jobRole),
    status: toStatus(jobRole.status),
    requirements: jobRole.skills
      .filter((skill) => skill.requiredLevel >= 1 && skill.requiredLevel <= 10)
      .map((skill) => ({
        // Same key as the Manager Hub and employee capabilities; survives regeneration.
        skill_id: skillKeyOf(skill),
        name: skill.name,
        required_level: skill.requiredLevel,
        category: toCategory(skill.category),
        weight: skill.weight,
      })),
  };
}

/**
 * A skill with what each level looks like (BE-022), for grounding and scoring. Skills have no level
 * indicators of their own yet, so each level of the organisation's level framework gives one
 * indicator for the skill. `id` is the skillKey, as in role profiles and capabilities.
 */
/** The AI service's names for skills library statuses. */
const SKILL_STATUS = { draft: 'draft', published: 'published', retired: 'archived' };

export function toSkill(skillKey, skill, framework, frameworkUpdatedAt) {
  const updated = skill.updatedAt > frameworkUpdatedAt ? skill.updatedAt : frameworkUpdatedAt;
  return {
    id: skillKey,
    name: skill.name,
    description: skill.description || null,
    category: toCategory(skill.category),
    status: SKILL_STATUS[skill.status] ?? (skill.isActive === false ? 'archived' : 'published'),
    // Changes when the skill or the level framework does.
    version: updated.toISOString(),
    // The skill's own wording for a level when it has one, else the level framework's.
    levels: framework.map((l) => {
      const own = (Array.isArray(skill.levels) ? skill.levels : []).find((x) => x.level === l.level);
      const description = own?.description || l.description || null;
      return {
        level: l.level,
        label: own?.label || l.label,
        description,
        indicators: own?.indicators?.length
          ? own.indicators.map((text, i) => ({ id: `${skillKey}#L${l.level}.${i + 1}`, text }))
          : [{ id: `${skillKey}#L${l.level}`, text: `${skill.name}: ${description || l.label}` }],
      };
    }),
    updated_at: updated.toISOString(),
  };
}

/**
 * BE-040, BE-041: a learning library resource as a catalogue item. A resource linked to an AI
 * coaching scenario is of kind ai_coaching and carries its scenario_id (BE-082).
 */
export function toCatalogueItem(resource) {
  return {
    id: resource.id,
    title: resource.title,
    description: resource.description || null,
    // course, article, video, book, workshop or mentoring; ai_coaching when it opens a scenario
    kind: resource.scenarioId ? 'ai_coaching' : resource.type,
    provider: resource.provider || null,
    format: null, // not recorded
    duration_minutes: resource.durationMinutes ?? null,
    skill_ids: resource.skillKeys,
    target_levels: resource.level ? [resource.level] : [],
    tags: [],
    status: resource.isActive ? 'active' : 'retired',
    scenario_id: resource.scenarioId ?? null,
    updated_at: resource.updatedAt.toISOString(),
  };
}

const RECORD_STATUS = {
  assigned: 'enrolled',
  in_progress: 'in_progress',
  completed: 'completed',
  cancelled: 'withdrawn',
};

/** BE-042: training allocated to an employee, from the library or entered by hand. */
export function toLearningRecord(training) {
  const resource = training.resource ?? null;
  return {
    id: training.id,
    record_type: resource ? (resource.type === 'workshop' ? 'workshop' : 'course') : 'external',
    source: resource ? 'catalogue' : 'external',
    catalogue_item_id: resource ? training.resourceId : null,
    title: training.title,
    provider: resource?.provider || null,
    skill_ids: training.skillKey ? [training.skillKey] : (resource?.skillKeys ?? []),
    status: RECORD_STATUS[training.status] ?? 'enrolled',
    progress_pct: { assigned: 0, completed: 100 }[training.status] ?? null,
    started_at: training.startedAt?.toISOString() ?? null,
    completed_at: training.completedAt?.toISOString() ?? null,
    expires_at: null,
    due_date: training.dueDate ? training.dueDate.toISOString().slice(0, 10) : null,
  };
}

/** BE-020: one level of the organisation's level framework. */
export function toFrameworkLevel(level) {
  return { level: level.level, label: level.label, description: level.description || null };
}

/** A level the AI service accepts (1-10); 0, "no capability yet", has no level there. */
const levelOf = (n) => (Number.isInteger(n) && n >= 1 && n <= 10 ? n : null);

/**
 * BE-031: one skill in one assessment. `seesDecisions` is false for the employee before results
 * are released, as in the app. final_level and completed_at are set once results are released.
 */
export function toAssessmentHistory(assessment, item, seesDecisions) {
  const decided = seesDecisions ? levelOf(item.current?.level) : null;
  return {
    cycle_id: assessment.cycleId,
    skill_id: item.skillKey,
    skill_name: item.name,
    self_rating: levelOf(item.selfLevel),
    manager_rating: decided,
    final_level: assessment.releasedAt ? decided : null,
    completed_at: assessment.releasedAt?.toISOString() ?? null,
  };
}

const day = (date) => date.toISOString().slice(0, 10);

function goalStatus(goal, today) {
  if (goal.status === 'completed') return 'achieved';
  if (goal.dueDate && day(goal.dueDate) < today) return 'at_risk';
  return goal.progress > 0 ? 'on_track' : 'not_started';
}

/**
 * BE-032, from the employee's goals. BCMS keeps no performance ratings, so there are none to
 * send or withhold; goal descriptions and progress notes (free text) are never sent.
 */
export function toPerformanceSummary(employeeId, goals, now) {
  const today = day(now);
  return {
    employee_id: employeeId,
    period: 'current',
    visibility: 'summary',
    goals: goals.map((goal) => ({ title: goal.title, status: goalStatus(goal, today), rating: null })),
    overall_rating: null,
    withheld_fields: [],
    as_of: now.toISOString(),
  };
}

const DECISION = { VERIFIED: 'verified', MORE_EVIDENCE: 'more_evidence', NOT_VERIFIED: 'not_verified' };

const toFile = (file) => ({ id: file.id, name: file.fileName, mime: file.mimeType, size: file.sizeBytes });

/**
 * BE-070. A piece of evidence may back several skills and hold several files: skill_id and file are
 * the first of each, skill_ids and files all of them. status is the reviewer's decision on the first
 * skill; the employee sees only "more evidence" before results are released, as in the app.
 */
export function toEvidence(evidence, seesDecisions) {
  const items = evidence.skills.map((s) => s.item);
  const decision = items[0]?.current?.decision;
  const shown = seesDecisions || decision === 'MORE_EVIDENCE' ? DECISION[decision] : undefined;
  return {
    id: evidence.id,
    employee_id: evidence.assessment.employeeId,
    assessment_id: evidence.assessmentId,
    skill_id: items[0]?.skillKey ?? null,
    skill_ids: items.map((i) => i.skillKey),
    title: evidence.title,
    kind: evidence.kind.toLowerCase(),
    note: evidence.notes || null,
    file: evidence.files[0] ? toFile(evidence.files[0]) : null,
    files: evidence.files.map(toFile),
    status: shown ?? 'awaiting_review',
    submitted_at: evidence.createdAt.toISOString(),
  };
}
