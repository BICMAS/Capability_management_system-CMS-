import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../utils/AppError.js';
import { canView as canViewRecruitment } from '../recruitment/orgAssessments.service.js';
import { canView as canViewTalent } from '../talentAssessments/talentAssessments.service.js';
import { passMarkOf } from '../recruitment/assessmentVersions.js';

/**
 * BE-066: summary figures for the AI service's talent-insights questions ("how did candidates for
 * this vacancy do?", "where are our skill gaps for this role?"). Counts and averages only: never a
 * person, an answer or a name.
 *
 * - recruitment: the applications made in the period, how far they got, and their assessment
 *   results, overall and per vacancy (needs recruitment.view or .manage);
 * - talent_assessments and skill_gaps: employee assessments given in the period, and the rubric
 *   rows an assessor scored, per skill (needs assessments.view or .manage).
 *
 * A section the caller may not see is null. An average or rate over fewer than MIN_GROUP people is
 * null, so a small group cannot be read back to one person.
 */

export const MIN_GROUP = 3;
const DEFAULT_DAYS = 90;
const round = (n, places = 1) => Math.round(n * 10 ** places) / 10 ** places;
const mean = (values) =>
  values.length >= MIN_GROUP ? round(values.reduce((a, b) => a + b, 0) / values.length) : null;
const rate = (part, whole) => (whole >= MIN_GROUP ? round((part / whole) * 100) : null);

function periodOf({ from, to }) {
  const end = to ? new Date(to) : new Date();
  const start = from ? new Date(from) : new Date(end.getTime() - DEFAULT_DAYS * 86_400_000);
  if (start >= end) throw AppError.badRequest('from must be before to');
  return { start, end };
}

function results(applications, passMarks) {
  const scored = applications.filter((a) => a.assessmentScore !== null);
  const withPassMark = scored.filter((a) => (passMarks.get(a.vacancyId) ?? null) !== null);
  const passed = withPassMark.filter((a) => a.assessmentScore >= passMarks.get(a.vacancyId)).length;
  return {
    applications: applications.length,
    assessments_sent: applications.filter((a) => a.assessments.length).length,
    assessments_submitted: applications.filter((a) => a.assessments.some((c) => c.submittedAt)).length,
    assessments_scored: scored.length,
    average_score: mean(scored.map((a) => a.assessmentScore)),
    pass_rate: rate(passed, withPassMark.length),
  };
}

async function recruitment(auth, { start, end }, filters) {
  const vacancyWhere = {
    organisationId: auth.organisationId,
    ...(filters.vacancy_id && { id: filters.vacancy_id }),
    ...(filters.role_id && { jobRoleId: filters.role_id }),
  };
  const [vacancies, applications] = await Promise.all([
    prisma.vacancy.findMany({
      where: vacancyWhere,
      select: {
        id: true,
        title: true,
        jobRoleId: true,
        status: true,
        assessment: { select: { version: true, passMark: true, approvedPassMark: true } },
      },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.application.findMany({
      where: {
        organisationId: auth.organisationId,
        createdAt: { gte: start, lt: end },
        vacancy: vacancyWhere,
      },
      select: {
        vacancyId: true,
        status: true,
        assessmentScore: true,
        assessments: { select: { submittedAt: true } },
      },
    }),
  ]);
  const passMarks = new Map(vacancies.map((v) => [v.id, passMarkOf(v.assessment) ?? null]));
  const byStatus = {};
  for (const a of applications) byStatus[a.status] = (byStatus[a.status] ?? 0) + 1;
  const byVacancy = Map.groupBy(applications, (a) => a.vacancyId);
  return {
    ...results(applications, passMarks),
    by_status: byStatus,
    vacancies: vacancies
      .filter((v) => byVacancy.has(v.id))
      .map((v) => ({
        vacancy_id: v.id,
        title: v.title,
        role_id: v.jobRoleId,
        status: v.status,
        pass_mark: passMarks.get(v.id),
        ...results(byVacancy.get(v.id), passMarks),
      })),
  };
}

async function talent(auth, { start, end }, filters) {
  const assessments = await prisma.talentAssessment.findMany({
    where: {
      organisationId: auth.organisationId,
      createdAt: { gte: start, lt: end },
      ...(filters.role_id && { jobRoleId: filters.role_id }),
    },
    select: { type: true, status: true, rubric: true },
  });
  const count = (key) => {
    const out = {};
    for (const a of assessments) out[a[key]] = (out[a[key]] ?? 0) + 1;
    return out;
  };
  const rows = new Map();
  for (const a of assessments) {
    for (const r of Array.isArray(a.rubric) ? a.rubric : []) {
      if (r.score === null || r.score === undefined || !r.requiredLevel) continue;
      const row = rows.get(r.skillKey) ?? { skill_id: r.skillKey, skill_name: r.name, gaps: [] };
      row.gaps.push(r.requiredLevel - r.score);
      rows.set(r.skillKey, row);
    }
  }
  const gaps = [...rows.values()]
    .map(({ gaps: g, ...skill }) => ({
      ...skill,
      scored: g.length,
      below_required: g.length >= MIN_GROUP ? g.filter((x) => x > 0).length : null,
      // Required level minus score: above 0, people score below what the role needs.
      average_gap: mean(g),
    }))
    .sort((x, y) => (y.average_gap ?? -Infinity) - (x.average_gap ?? -Infinity) || y.scored - x.scored);
  return {
    talent_assessments: { given: assessments.length, by_status: count('status'), by_type: count('type') },
    skill_gaps: gaps,
  };
}

export async function getInsights(auth, query) {
  const period = periodOf(query);
  const filters = { vacancy_id: query.vacancy_id ?? null, role_id: query.role_id ?? null };
  const seesRecruitment = canViewRecruitment(auth);
  const seesTalent = canViewTalent(auth) && !filters.vacancy_id;
  if (!seesRecruitment && !canViewTalent(auth)) throw AppError.forbidden();
  const [hiring, people] = await Promise.all([
    seesRecruitment ? recruitment(auth, period, filters) : null,
    seesTalent ? talent(auth, period, filters) : null,
  ]);
  return {
    period: { from: period.start.toISOString(), to: period.end.toISOString() },
    filters,
    min_group_size: MIN_GROUP,
    recruitment: hiring,
    talent_assessments: people?.talent_assessments ?? null,
    skill_gaps: people?.skill_gaps ?? null,
  };
}
