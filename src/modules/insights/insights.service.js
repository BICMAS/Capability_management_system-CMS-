import { prisma } from '../../lib/prisma.js';
import { withCapabilities } from '../capabilities/capabilities.service.js';

/**
 * Organisation insights, filtered by department and period (from/to, default the last 12 months).
 * Capability figures are the current state of the people in scope; activity figures (assessments,
 * verifications, training) fall within the period.
 */

const day = (d) => d.toISOString().slice(0, 10);
const pct = (part, whole) => (whole ? Math.round((part / whole) * 100) : null);
const avg = (list) =>
  list.length ? Math.round((list.reduce((a, b) => a + b, 0) / list.length) * 10) / 10 : null;

export function periodOf({ from, to }) {
  const end = to ? new Date(`${to}T23:59:59.999Z`) : new Date();
  const start = from
    ? new Date(`${from}T00:00:00Z`)
    : new Date(Date.UTC(end.getUTCFullYear() - 1, end.getUTCMonth() + 1, 1));
  return { start, end };
}

function monthsBetween(start, end) {
  const months = [];
  const d = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
  while (d <= end && months.length < 36) {
    months.push(d.toISOString().slice(0, 7));
    d.setUTCMonth(d.getUTCMonth() + 1);
  }
  return months;
}

const monthLabel = (m) =>
  new Date(`${m}-01T00:00:00Z`).toLocaleString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });

async function people(organisationId, departmentId) {
  const employees = await prisma.employee.findMany({
    where: { organisationId, removedAt: null, ...(departmentId && { departmentId }) },
    select: { id: true, fullName: true, jobRoleId: true, departmentId: true },
  });
  return withCapabilities(employees);
}

function scoreOf(assessed) {
  return avg(assessed.map((e) => e.summary.score).filter((s) => s !== null));
}

const health = (score) => {
  if (score === null) return 'no_data';
  if (score >= 80) return 'healthy';
  if (score >= 60) return 'needs_attention';
  return 'at_risk';
};

function assessmentWhere(organisationId, departmentId, start, end) {
  return {
    organisationId,
    ...(departmentId && { employee: { departmentId } }),
    cycle: { startsOn: { lte: end }, endsOn: { gte: start } },
  };
}

// ---------------------------------------------------------------------------------------------

export async function overview(auth, query) {
  const { departmentId } = query;
  const { start, end } = periodOf(query);
  const org = auth.organisationId;
  const [assessed, departments, assessments, verifications, training] = await Promise.all([
    people(org, departmentId),
    prisma.department.findMany({
      where: { organisationId: org, ...(departmentId && { id: departmentId }) },
      select: { id: true, name: true, shortName: true },
      orderBy: { name: 'asc' },
    }),
    prisma.assessment.findMany({
      where: assessmentWhere(org, departmentId, start, end),
      select: { submittedAt: true, releasedAt: true, employee: { select: { departmentId: true } } },
    }),
    prisma.verification.findMany({
      where: {
        createdAt: { gte: start, lte: end },
        level: { not: null },
        item: { assessment: { organisationId: org, ...(departmentId && { employee: { departmentId } }) } },
      },
      select: { createdAt: true, level: true },
    }),
    prisma.trainingItem.findMany({
      where: {
        organisationId: org,
        completedAt: { gte: start, lte: end },
        ...(departmentId && { employee: { departmentId } }),
      },
      select: { completedAt: true },
    }),
  ]);

  const skills = assessed.flatMap((e) => e.skills);
  const verified = skills.filter((s) => s.verifiedLevel !== null);
  const months = monthsBetween(start, end);
  const inMonth = (d, m) => d && d.toISOString().slice(0, 7) === m;

  return {
    period: { from: day(start), to: day(end) },
    capabilityScore: scoreOf(assessed),
    people: assessed.length,
    skillsRequired: skills.length,
    skillsVerified: verified.length,
    coverage: pct(verified.length, skills.length),
    atOrAboveRequired: pct(verified.filter((s) => s.gap === 0).length, verified.length),
    assessmentCompletion: {
      total: assessments.length,
      submitted: assessments.filter((a) => a.submittedAt).length,
      released: assessments.filter((a) => a.releasedAt).length,
      rate: pct(assessments.filter((a) => a.submittedAt).length, assessments.length),
    },
    trend: months.map((m) => {
      const v = verifications.filter((x) => inMonth(x.createdAt, m));
      return {
        month: m,
        label: monthLabel(m),
        verifications: v.length,
        averageVerifiedLevel: avg(v.map((x) => x.level)),
        assessmentsSubmitted: assessments.filter((a) => inMonth(a.submittedAt, m)).length,
        trainingCompleted: training.filter((t) => inMonth(t.completedAt, m)).length,
      };
    }),
    departments: departments.map((d) => {
      const mine = assessed.filter((e) => e.departmentId === d.id);
      const score = scoreOf(mine);
      const ds = mine.flatMap((e) => e.skills);
      const da = assessments.filter((a) => a.employee.departmentId === d.id);
      return {
        id: d.id,
        name: d.name,
        shortName: d.shortName ?? d.name,
        people: mine.length,
        capabilityScore: score,
        health: health(score),
        coverage: pct(ds.filter((s) => s.verifiedLevel !== null).length, ds.length),
        skillsBelowRequired: ds.filter((s) => s.gap > 0).length,
        assessmentCompletion: pct(da.filter((a) => a.submittedAt).length, da.length),
      };
    }),
  };
}

// ---------------------------------------------------------------------------------------------

export async function gaps(auth, query) {
  const { departmentId, limit = 10 } = query;
  const { start, end } = periodOf(query);
  const assessed = await people(auth.organisationId, departmentId);
  const bySkill = new Map();
  for (const e of assessed) {
    for (const s of e.skills) {
      const row = bySkill.get(s.skillKey) ?? {
        skillKey: s.skillKey,
        name: s.name,
        category: s.category,
        required: [],
        verified: [],
        gaps: [],
        below: 0,
        notAssessed: 0,
      };
      row.required.push(s.requiredLevel);
      if (s.verifiedLevel === null) row.notAssessed += 1;
      else {
        row.verified.push(s.verifiedLevel);
        row.gaps.push(s.gap);
        if (s.gap > 0) row.below += 1;
      }
      bySkill.set(s.skillKey, row);
    }
  }
  const largest = [...bySkill.values()]
    .filter((r) => r.gaps.length)
    .map((r) => ({
      skillKey: r.skillKey,
      name: r.name,
      category: r.category,
      people: r.required.length,
      assessed: r.verified.length,
      belowRequired: r.below,
      notAssessed: r.notAssessed,
      averageRequired: avg(r.required),
      averageVerified: avg(r.verified),
      averageGap: avg(r.gaps),
    }))
    .filter((r) => r.averageGap > 0)
    .sort((a, b) => b.averageGap * b.belowRequired - a.averageGap * a.belowRequired)
    .slice(0, limit);

  const skills = assessed.flatMap((e) => e.skills);
  const levels = [0, 1, 2, 3, 4, 5, 6, 7];
  const distribution = (pick) =>
    levels.map((level) => ({ level, count: skills.filter((s) => pick(s) === level).length }));
  return {
    period: { from: day(start), to: day(end) },
    largestGaps: largest,
    distribution: {
      verified: distribution((s) => s.verifiedLevel),
      selfAssessed: distribution((s) => s.selfAssessedLevel),
      required: distribution((s) => s.requiredLevel),
    },
    byCategory: ['technical', 'behavioural', 'knowledge'].map((category) => {
      const list = skills.filter((s) => s.category === category && s.verifiedLevel !== null);
      return {
        category,
        assessed: list.length,
        belowRequired: list.filter((s) => s.gap > 0).length,
        averageGap: avg(list.map((s) => s.gap)),
      };
    }),
  };
}

// ---------------------------------------------------------------------------------------------

/** Training activity, and whether people who completed training for a skill reached its level. */
export async function learning(auth, query) {
  const { departmentId } = query;
  const { start, end } = periodOf(query);
  const org = auth.organisationId;
  const [assessed, items] = await Promise.all([
    people(org, departmentId),
    prisma.trainingItem.findMany({
      where: {
        organisationId: org,
        ...(departmentId && { employee: { departmentId } }),
        OR: [{ createdAt: { gte: start, lte: end } }, { completedAt: { gte: start, lte: end } }],
      },
      select: {
        employeeId: true,
        status: true,
        skillKey: true,
        skillName: true,
        dueDate: true,
        completedAt: true,
        createdAt: true,
        resource: { select: { id: true, title: true } },
      },
    }),
  ]);
  const today = new Date().toISOString().slice(0, 10);
  const live = items.filter((t) => t.status !== 'cancelled');
  const completed = live.filter((t) => t.status === 'completed');

  const trained = new Set(completed.filter((t) => t.skillKey).map((t) => `${t.employeeId}|${t.skillKey}`));
  const all = assessed.flatMap((e) => e.skills.map((s) => ({ ...s, employeeId: e.id })));
  const compare = (list) => {
    const v = list.filter((s) => s.verifiedLevel !== null);
    return {
      people: list.length,
      verified: v.length,
      atRequired: pct(v.filter((s) => s.gap === 0).length, v.length),
    };
  };
  const skillKeys = [...new Set(completed.map((t) => t.skillKey).filter(Boolean))];
  const resources = new Map();
  for (const t of completed.filter((x) => x.resource)) {
    const r = resources.get(t.resource.id) ?? { ...t.resource, completions: 0 };
    r.completions += 1;
    resources.set(t.resource.id, r);
  }

  return {
    period: { from: day(start), to: day(end) },
    training: {
      assigned: live.length,
      completed: completed.length,
      inProgress: live.filter((t) => t.status === 'in_progress').length,
      overdue: live.filter((t) => t.status !== 'completed' && t.dueDate && day(t.dueDate) < today).length,
      completionRate: pct(completed.length, live.length),
    },
    // Of the skills people hold, how many verified at the required level, with and without training.
    trainedVsUntrained: {
      trained: compare(all.filter((s) => trained.has(`${s.employeeId}|${s.skillKey}`))),
      untrained: compare(all.filter((s) => !trained.has(`${s.employeeId}|${s.skillKey}`))),
    },
    bySkill: skillKeys
      .map((key) => {
        const rows = all.filter((s) => s.skillKey === key);
        const name = rows[0]?.name ?? completed.find((t) => t.skillKey === key)?.skillName;
        return {
          skillKey: key,
          name,
          trainingCompleted: completed.filter((t) => t.skillKey === key).length,
          trained: compare(rows.filter((s) => trained.has(`${s.employeeId}|${key}`))),
          untrained: compare(rows.filter((s) => !trained.has(`${s.employeeId}|${key}`))),
        };
      })
      .sort((a, b) => b.trainingCompleted - a.trainingCompleted),
    topResources: [...resources.values()].sort((a, b) => b.completions - a.completions).slice(0, 10),
  };
}
