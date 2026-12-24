import { prisma } from '../../lib/prisma.js';
import { withCapabilities } from '../capabilities/capabilities.service.js';
import { inDepartment, departmentTree } from '../../lib/departments.js';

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
  const [departmentId, tree] = await Promise.all([
    inDepartment(auth.organisationId, query.departmentId),
    departmentTree(auth.organisationId),
  ]);
  const { start, end } = periodOf(query);
  const org = auth.organisationId;
  const [assessed, departments, assessments, verifications, training] = await Promise.all([
    people(org, departmentId),
    prisma.department.findMany({
      where: { organisationId: org, ...(departmentId && { id: departmentId }) },
      select: { id: true, name: true, shortName: true, parentId: true },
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

  const pathKey = (id) => (tree.nodes.get(id)?.path ?? []).join('\u0000');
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
    // Each department's figures include its sub-departments; parents come before their sub-departments.
    departments: departments
      .sort((a, b) => pathKey(a.id).localeCompare(pathKey(b.id)))
      .map((d) => {
        const under = new Set(tree.subtreeIds(d.id));
        const mine = assessed.filter((e) => under.has(e.departmentId));
        const score = scoreOf(mine);
        const ds = mine.flatMap((e) => e.skills);
        const da = assessments.filter((a) => under.has(a.employee.departmentId));
        return {
          id: d.id,
          name: d.name,
          parentId: d.parentId,
          level: tree.nodes.get(d.id)?.level ?? 1,
          path: tree.nodes.get(d.id)?.path ?? [d.name],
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
  const { limit = 10 } = query;
  const departmentId = await inDepartment(auth.organisationId, query.departmentId);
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
  const departmentId = await inDepartment(auth.organisationId, query.departmentId);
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

// ---------------------------------------------------------------------------------------------

/**
 * One released assessment's score, the same formula as summary.score in withCapabilities:
 * verified ÷ required level (capped at 100%), averaged over the skills with a verified level.
 */
function assessmentScore(items) {
  const scored = items.filter((i) => i.verified !== null && i.requiredLevel > 0);
  if (!scored.length) return null;
  return Math.round(
    (scored.reduce((s, i) => s + Math.min(i.verified / i.requiredLevel, 1), 0) / scored.length) * 100,
  );
}

const cycleOrder = (c) => (c.endsOn ?? c.lastReleasedAt).getTime();

/**
 * Capability by assessment cycle, and verified improvements between each person's latest two
 * released assessments. Scores use the levels and required levels recorded on the assessments,
 * so they don't change when profiles change later.
 *
 *   cycles        the latest `limit` completed cycles with released results, oldest first; overall
 *                 and per department (current department, rolled up like the overview).
 *                 requirementsChanged: people's required levels differ from their previous
 *                 released assessment (results then compare less fairly).
 *   improvements  people with released assessments in two cycles (any status): skills whose
 *                 verified level went up, and gaps closed (below required before, at or above now).
 */
export async function cycles(auth, query) {
  const org = auth.organisationId;
  const limit = query.limit ?? 3;
  const [departmentId, tree] = await Promise.all([
    inDepartment(org, query.departmentId),
    departmentTree(org),
  ]);
  const rows = await prisma.assessment.findMany({
    where: {
      organisationId: org,
      releasedAt: { not: null },
      ...(departmentId && { employee: { departmentId } }),
    },
    select: {
      id: true,
      employeeId: true,
      employeeName: true,
      releasedAt: true,
      employee: { select: { fullName: true, departmentId: true } },
      cycle: { select: { id: true, name: true, status: true, endsOn: true, closedAt: true } },
      items: {
        select: { skillKey: true, name: true, requiredLevel: true, current: { select: { level: true } } },
      },
    },
  });

  const assessments = rows.map((a) => {
    const items = a.items.map((i) => ({
      skillKey: i.skillKey,
      name: i.name,
      requiredLevel: i.requiredLevel,
      verified: i.current?.level ?? null,
    }));
    return {
      employeeId: a.employeeId,
      name: a.employee?.fullName ?? a.employeeName,
      departmentId: a.employee?.departmentId ?? null,
      releasedAt: a.releasedAt,
      cycle: a.cycle,
      items,
      score: assessmentScore(items),
    };
  });

  // Each cycle, with when its last result was released (to order cycles without an end date).
  const byCycle = new Map();
  for (const a of assessments) {
    const entry = byCycle.get(a.cycle.id) ?? { ...a.cycle, lastReleasedAt: a.releasedAt, assessments: [] };
    if (a.releasedAt > entry.lastReleasedAt) entry.lastReleasedAt = a.releasedAt;
    entry.assessments.push(a);
    byCycle.set(a.cycle.id, entry);
  }
  const ordered = [...byCycle.values()].sort((x, y) => cycleOrder(x) - cycleOrder(y));
  const rank = new Map(ordered.map((c, i) => [c.id, i]));

  // Each person's released assessments, oldest first.
  const byPerson = new Map();
  for (const a of assessments) byPerson.set(a.employeeId, [...(byPerson.get(a.employeeId) ?? []), a]);
  for (const list of byPerson.values()) list.sort((x, y) => rank.get(x.cycle.id) - rank.get(y.cycle.id));
  const previousOf = (a) => {
    const list = byPerson.get(a.employeeId);
    return list[list.indexOf(a) - 1] ?? null;
  };

  // Departments shown: those in scope (the chosen one and its sub-departments, or all).
  const inScope = departmentId ? new Set(departmentId.in) : null;
  const departments = [...tree.nodes.values()]
    .filter((d) => !inScope || inScope.has(d.id))
    .sort((x, y) => x.path.join('\u0000').localeCompare(y.path.join('\u0000')));

  const completed = ordered.filter((c) => c.status === 'COMPLETED').slice(-limit);
  const cyclesOut = completed.map((c) => {
    let changed = 0;
    for (const a of c.assessments) {
      const before = previousOf(a);
      if (!before) continue;
      const required = new Map(before.items.map((i) => [i.skillKey, i.requiredLevel]));
      changed += a.items.filter(
        (i) => required.has(i.skillKey) && required.get(i.skillKey) !== i.requiredLevel,
      ).length;
    }
    const scored = c.assessments.map((a) => a.score).filter((s) => s !== null);
    return {
      id: c.id,
      name: c.name,
      endsOn: c.endsOn ? day(c.endsOn) : null,
      people: c.assessments.length,
      capabilityScore: avg(scored),
      requirementsChanged: changed > 0,
      changedRequirements: changed,
      departments: departments.map((d) => {
        const under = new Set(tree.subtreeIds(d.id));
        const mine = c.assessments.filter((a) => under.has(a.departmentId));
        return {
          id: d.id,
          name: d.name,
          shortName: d.shortName ?? d.name,
          parentId: d.parentId,
          level: d.level,
          people: mine.length,
          capabilityScore: avg(mine.map((a) => a.score).filter((s) => s !== null)),
        };
      }),
    };
  });

  // Improvements: each person's latest two released assessments.
  let compared = 0;
  let gapsClosed = 0;
  const list = [];
  for (const history of byPerson.values()) {
    if (history.length < 2) continue;
    compared += 1;
    const [before, after] = history.slice(-2);
    const old = new Map(before.items.map((i) => [i.skillKey, i]));
    for (const now of after.items) {
      const was = old.get(now.skillKey);
      if (!was || was.verified === null || now.verified === null) continue;
      if (was.verified < was.requiredLevel && now.verified >= now.requiredLevel) gapsClosed += 1;
      if (now.verified > was.verified) {
        list.push({
          employee: { id: after.employeeId, name: after.name },
          skill: { skillKey: now.skillKey, name: now.name },
          from: was.verified,
          to: now.verified,
          requiredLevel: now.requiredLevel,
          fromCycle: before.cycle.name,
          toCycle: after.cycle.name,
        });
      }
    }
  }
  list.sort((x, y) => y.to - y.from - (x.to - x.from) || x.employee.name.localeCompare(y.employee.name));

  return { cycles: cyclesOut, improvements: { compared, gapsClosed, list: list.slice(0, 20) } };
}
