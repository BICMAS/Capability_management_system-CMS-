/**
 * Employee capabilities against their job role's skills profile: what is required, what the
 * employee self-assessed and what their manager verified. Shared by the Manager Hub (/manager)
 * and an employee's own view (/me).
 */
import { prisma } from '../../lib/prisma.js';
import { AGREED_PROFILE_STATUSES } from '../../lib/profileStatus.js';
import { skillKeyOf } from '../../lib/skillKey.js';
import { AppError } from '../../utils/AppError.js';
import { aiEvent } from '../../lib/aiEvents.js';

// Average gap (levels) from which a team skill gap is "critical" or "moderate".
export const GAP_PRIORITY = Object.freeze({ critical: 2, moderate: 1 });

export function gapPriority(averageGap) {
  if (averageGap >= GAP_PRIORITY.critical) return 'critical';
  if (averageGap >= GAP_PRIORITY.moderate) return 'moderate';
  return 'minor';
}

const round1 = (n) => Math.round(n * 10) / 10;

export function isPendingVerification(capability) {
  if (!capability?.selfAssessedAt) return false;
  return !capability.verifiedAt || capability.verifiedAt < capability.selfAssessedAt;
}

/**
 * Each role's required skills, de-duplicated by skill key. Map<jobRoleId, [skill]>.
 * Only approved skills of an approved or published profile count: a draft profile has no
 * requirements yet, so nobody is assessed or measured against unreviewed AI suggestions.
 */
async function requiredSkillsByRole(jobRoleIds) {
  const byRole = new Map();
  if (jobRoleIds.length === 0) return byRole;
  const skills = await prisma.jobRoleSkill.findMany({
    where: {
      jobRoleId: { in: jobRoleIds },
      isApproved: true,
      jobRole: { status: { in: [...AGREED_PROFILE_STATUSES] } },
    },
    select: { jobRoleId: true, skillRef: true, name: true, category: true, requiredLevel: true },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
  });
  for (const skill of skills) {
    const list = byRole.get(skill.jobRoleId) ?? [];
    const skillKey = skillKeyOf(skill);
    if (!list.some((s) => s.skillKey === skillKey)) {
      list.push({ skillKey, name: skill.name, category: skill.category, requiredLevel: skill.requiredLevel });
    }
    byRole.set(skill.jobRoleId, list);
  }
  return byRole;
}

/**
 * For each employee ({ id, jobRoleId, ... }): their role's skills joined with their levels,
 * plus a summary. Returns the employees with `skills` and `summary` added.
 *
 * summary.score: average of verified ÷ required level (capped at 100%) over skills that have
 * both, as a whole percentage; null until something is verified.
 */
export async function withCapabilities(employees) {
  const roleIds = [...new Set(employees.map((e) => e.jobRoleId).filter(Boolean))];
  const [requiredByRole, capabilities] = await Promise.all([
    requiredSkillsByRole(roleIds),
    employees.length
      ? prisma.employeeCapability.findMany({ where: { employeeId: { in: employees.map((e) => e.id) } } })
      : [],
  ]);
  const capabilityFor = new Map(capabilities.map((c) => [`${c.employeeId}|${c.skillKey}`, c]));

  return employees.map((employee) => {
    const required = requiredByRole.get(employee.jobRoleId) ?? [];
    const skills = required.map((skill) => {
      const c = capabilityFor.get(`${employee.id}|${skill.skillKey}`);
      const verifiedLevel = c?.verifiedLevel ?? null;
      const pendingVerification = isPendingVerification(c);
      let status = 'not_assessed';
      if (pendingVerification) status = 'pending_verification';
      else if (verifiedLevel !== null) status = 'verified';
      return {
        ...skill,
        selfAssessedLevel: c?.selfAssessedLevel ?? null,
        selfAssessedAt: c?.selfAssessedAt ?? null,
        verifiedLevel,
        verifiedAt: c?.verifiedAt ?? null,
        status,
        gap:
          verifiedLevel !== null && skill.requiredLevel !== null
            ? Math.max(skill.requiredLevel - verifiedLevel, 0)
            : null,
      };
    });

    const scored = skills.filter((s) => s.verifiedLevel !== null && s.requiredLevel > 0);
    const score = scored.length
      ? Math.round(
          (scored.reduce((sum, s) => sum + Math.min(s.verifiedLevel / s.requiredLevel, 1), 0) /
            scored.length) *
            100,
        )
      : null;
    const pending = skills.filter((s) => s.status === 'pending_verification');

    return {
      ...employee,
      skills,
      summary: {
        skillsRequired: skills.length,
        skillsVerified: skills.filter((s) => s.verifiedLevel !== null).length,
        pendingVerification: pending.length,
        notAssessed: skills.filter((s) => s.status === 'not_assessed').length,
        lastSubmittedAt: pending.reduce(
          (latest, s) => (!latest || s.selfAssessedAt > latest ? s.selfAssessedAt : latest),
          null,
        ),
        score,
      },
    };
  });
}

/** Team skill gaps: for each skill, the average gap among the verified employees who fall short. */
export function teamSkillGaps(assessed) {
  const bySkill = new Map();
  for (const employee of assessed) {
    for (const skill of employee.skills) {
      if (skill.gap === null) continue;
      const entry = bySkill.get(skill.skillKey) ?? {
        skillKey: skill.skillKey,
        name: skill.name,
        category: skill.category,
        assessed: 0,
        affected: 0,
        totalGap: 0,
      };
      entry.assessed += 1;
      if (skill.gap > 0) {
        entry.affected += 1;
        entry.totalGap += skill.gap;
      }
      bySkill.set(skill.skillKey, entry);
    }
  }
  return [...bySkill.values()]
    .filter((e) => e.affected > 0)
    .map(({ totalGap, ...e }) => {
      const averageGap = round1(totalGap / e.affected);
      return {
        skillKey: e.skillKey,
        name: e.name,
        category: e.category,
        averageGap,
        employeesAffected: e.affected,
        employeesAssessed: e.assessed,
        priority: gapPriority(averageGap),
      };
    })
    .sort(
      (a, b) =>
        b.averageGap - a.averageGap ||
        b.employeesAffected - a.employeesAffected ||
        a.name.localeCompare(b.name),
    );
}

/** The signed-in user's employee record, or 404 if their account is not linked to one. */
export async function employeeForUser(auth, select) {
  const employee = await prisma.employee.findFirst({
    where: { userId: auth.userId, organisationId: auth.organisationId, removedAt: null },
    select,
  });
  if (!employee) {
    throw new AppError(404, 'NO_EMPLOYEE_RECORD', 'Your account is not linked to an employee record');
  }
  return employee;
}

/**
 * Records levels for skills in the employee's role profile. `kind` is "self" (self-assessment)
 * or "verified" (manager decision, with verifiedById). Unknown skills are refused together.
 */
export async function recordLevels({ organisationId, employee, entries, kind, verifiedById }) {
  const [withSkills] = await withCapabilities([employee]);
  const known = new Map(withSkills.skills.map((s) => [s.skillKey, s]));
  const unknown = entries.filter((e) => !known.has(e.skillKey)).map((e) => e.skillKey);
  if (unknown.length > 0) {
    throw new AppError(422, 'UNKNOWN_SKILL', "These skills are not in the employee's role profile", {
      skillKeys: unknown,
    });
  }

  const now = new Date();
  await prisma.$transaction(
    entries.map(({ skillKey, level }) => {
      const data =
        kind === 'self'
          ? { selfAssessedLevel: level, selfAssessedAt: now }
          : { verifiedLevel: level, verifiedAt: now, verifiedById };
      return prisma.employeeCapability.upsert({
        where: { employeeId_skillKey: { employeeId: employee.id, skillKey } },
        update: { ...data, skillName: known.get(skillKey).name },
        create: {
          ...data,
          organisationId,
          employeeId: employee.id,
          skillKey,
          skillName: known.get(skillKey).name,
        },
      });
    }),
  );
  if (kind !== 'self') {
    await aiEvent(
      organisationId,
      'capability.verified',
      { type: 'employee', id: employee.id },
      {
        employee_id: employee.id,
        skill_ids: entries.map((e) => e.skillKey),
      },
    );
  }
}
