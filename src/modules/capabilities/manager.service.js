/**
 * Manager Hub: a team lead's view of their direct reports (employees whose manager is the
 * signed-in user's employee record).
 */
import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../utils/AppError.js';
import { employeeForUser, recordLevels, teamSkillGaps, withCapabilities } from './capabilities.service.js';
import { evidenceInclude, presentEvidence } from '../growth/growth.service.js';
import { notify } from '../../lib/notify.js';

const memberSelect = {
  id: true,
  employeeCode: true,
  fullName: true,
  email: true,
  jobRoleId: true,
  mappingStatus: true,
  jobRole: { select: { id: true, title: true } },
  department: { select: { id: true, name: true } },
};

async function managerOf(auth) {
  return employeeForUser(auth, {
    id: true,
    fullName: true,
    department: { select: { id: true, name: true } },
  });
}

async function directReports(organisationId, managerId) {
  return prisma.employee.findMany({
    where: { organisationId, managerId, removedAt: null },
    select: memberSelect,
    orderBy: { fullName: 'asc' },
  });
}

async function assessedTeam(auth) {
  const manager = await managerOf(auth);
  const members = await withCapabilities(await directReports(auth.organisationId, manager.id));
  return { manager, members };
}

function teamInfo(manager) {
  return {
    managerEmployeeId: manager.id,
    managerName: manager.fullName,
    // "IT Infrastructure Team": the manager's department.
    name: manager.department?.name ?? null,
    department: manager.department,
  };
}

function toPublicMember({ jobRoleId: _jobRoleId, skills: _skills, ...member }) {
  return member;
}

/** Midnight UTC today: due dates are plain dates, so anything due before this is overdue. */
const startOfToday = () => new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);

/** A released item's verified level, or null when the reviewer did not verify it. */
const verifiedLevelOf = (item) => (item.current?.decision === 'VERIFIED' ? item.current.level : null);

/**
 * Skills whose verified level rose between each report's last two released capability assessments
 * ("since the last cycle"). Reports with fewer than two released assessments are not compared; with
 * none compared, value is null.
 */
async function skillsImproved(organisationId, members) {
  const released = members.length
    ? await prisma.assessment.findMany({
        where: { organisationId, employeeId: { in: members.map((m) => m.id) }, releasedAt: { not: null } },
        select: {
          employeeId: true,
          releasedAt: true,
          items: {
            select: { skillKey: true, name: true, current: { select: { decision: true, level: true } } },
          },
        },
        orderBy: { releasedAt: 'desc' },
      })
    : [];
  const items = [];
  let compared = 0;
  for (const member of members) {
    const [latest, previous] = released.filter((a) => a.employeeId === member.id);
    if (!latest || !previous) continue;
    compared += 1;
    for (const item of latest.items) {
      const before = previous.items.find((i) => i.skillKey === item.skillKey);
      const from = before ? verifiedLevelOf(before) : null;
      const to = verifiedLevelOf(item);
      if (from !== null && to !== null && to > from) {
        items.push({
          employeeId: member.id,
          fullName: member.fullName,
          skillKey: item.skillKey,
          name: item.name,
          from,
          to,
        });
      }
    }
  }
  return { value: compared ? items.length : null, employeesCompared: compared, items, available: true };
}

/**
 * The two L&D actions (the ld_library feature): active development plans that need attention (a goal
 * past its due date, or the plan past its end date), and overdue training (assigned or in progress,
 * past its due date).
 */
async function learningActions(auth, members) {
  if (!auth.features.includes('ld_library') || !members.length) {
    const available = auth.features.includes('ld_library');
    return {
      plans: { pending: available ? 0 : null, available, employeeIds: [] },
      learning: { pending: available ? 0 : null, available, employeeIds: [] },
    };
  }
  const organisationId = auth.organisationId;
  const employeeId = { in: members.map((m) => m.id) };
  const today = startOfToday();
  const [plans, overdue] = await Promise.all([
    prisma.developmentPlan.findMany({
      where: { organisationId, employeeId, status: 'active' },
      select: {
        employeeId: true,
        endDate: true,
        goals: { where: { status: 'active', dueDate: { lt: today } }, select: { id: true } },
      },
    }),
    prisma.trainingItem.findMany({
      where: {
        organisationId,
        employeeId,
        status: { in: ['assigned', 'in_progress'] },
        dueDate: { lt: today },
      },
      select: { employeeId: true },
    }),
  ]);
  const attention = plans.filter((p) => p.goals.length > 0 || (p.endDate && p.endDate < today));
  const people = (rows) => [...new Set(rows.map((r) => r.employeeId))];
  return {
    plans: { pending: attention.length, available: true, employeeIds: people(attention) },
    learning: { pending: overdue.length, available: true, employeeIds: people(overdue) },
  };
}

/** The Team Dashboard: cards, Manager Action Centre, critical skill gaps and pending verification. */
export async function getTeamOverview(auth, { gapLimit = 5 } = {}) {
  const { manager, members } = await assessedTeam(auth);
  const [improved, learning] = await Promise.all([
    skillsImproved(auth.organisationId, members),
    learningActions(auth, members),
  ]);

  const withResults = members.filter((m) => m.summary.score !== null);
  const pending = members
    .filter((m) => m.summary.pendingVerification > 0)
    .sort((a, b) => b.summary.lastSubmittedAt - a.summary.lastSubmittedAt);
  const awaitingAssessment = members.filter((m) => m.summary.notAssessed > 0);
  const gaps = teamSkillGaps(members);

  return {
    team: teamInfo(manager),
    cards: {
      teamSize: members.length,
      averageCapabilityScore: {
        percent: withResults.length
          ? Math.round(withResults.reduce((sum, m) => sum + m.summary.score, 0) / withResults.length)
          : null,
        employeesWithResults: withResults.length,
      },
      pendingVerification: pending.length,
      skillsImproved: improved,
    },
    actions: [
      {
        key: 'complete_assessments',
        label: 'Complete assessments',
        pending: awaitingAssessment.length,
        available: true,
      },
      { key: 'verify_capabilities', label: 'Verify capabilities', pending: pending.length, available: true },
      { key: 'review_development_plans', label: 'Review development plans', ...learning.plans },
      { key: 'follow_up_learning', label: 'Follow up on learning', ...learning.learning },
    ],
    skillGaps: {
      total: gaps.length,
      items: gapLimit === 'all' ? gaps : gaps.slice(0, gapLimit),
    },
    pendingVerification: {
      count: pending.length,
      employees: pending.map((m) => ({
        employeeId: m.id,
        fullName: m.fullName,
        jobRole: m.jobRole,
        skillsToDecide: m.summary.pendingVerification,
        submittedAt: m.summary.lastSubmittedAt,
      })),
    },
  };
}

/** Direct reports with their capability summary (the Team Size card). */
export async function listTeam(auth) {
  const { manager, members } = await assessedTeam(auth);
  return { team: teamInfo(manager), members: members.map(toPublicMember) };
}

/** Full gap analysis. */
export async function getSkillGaps(auth) {
  const { members } = await assessedTeam(auth);
  return { skillGaps: teamSkillGaps(members) };
}

async function directReport(auth, employeeId) {
  const manager = await managerOf(auth);
  const employee = await prisma.employee.findFirst({
    where: { id: employeeId, organisationId: auth.organisationId, managerId: manager.id, removedAt: null },
    select: memberSelect,
  });
  // Not one of the manager's reports: indistinguishable from not existing.
  if (!employee) throw AppError.notFound('Team member not found');
  return employee;
}

/** One report's skills: required, self-assessed and verified levels (to verify or assess). */
export async function getMemberCapabilities(auth, employeeId) {
  const [member] = await withCapabilities([await directReport(auth, employeeId)]);
  const { jobRoleId: _jobRoleId, ...rest } = member;
  return rest;
}

/** The manager's decisions: verified levels for some of the report's skills. */
export async function verifyMemberCapabilities(auth, employeeId, decisions) {
  const employee = await directReport(auth, employeeId);
  await recordLevels({
    organisationId: auth.organisationId,
    employee,
    entries: decisions.map((d) => ({ skillKey: d.skillKey, level: d.verifiedLevel })),
    kind: 'verified',
    verifiedById: auth.userId,
  });
  return getMemberCapabilities(auth, employeeId);
}

/** A report's own evidence (from their growth page), newest first, with any review. */
export async function getMemberEvidence(auth, employeeId, { status }) {
  const employee = await directReport(auth, employeeId);
  const evidence = await prisma.personalEvidence.findMany({
    where: {
      employeeId: employee.id,
      ...(status === 'unreviewed' && { reviewStatus: null }),
      ...(status && status !== 'unreviewed' && { reviewStatus: status }),
    },
    include: evidenceInclude,
    orderBy: { createdAt: 'desc' },
  });
  const filesAt = `/api/v1/manager/team/members/${employee.id}/evidence`;
  return evidence.map((e) => presentEvidence(e, filesAt));
}

/** The manager accepts a report's evidence, or asks for more; the report is told. */
export async function reviewMemberEvidence(auth, employeeId, evidenceId, { status, note }) {
  const employee = await directReport(auth, employeeId);
  const found = await prisma.personalEvidence.findFirst({
    where: { id: evidenceId, employeeId: employee.id },
    select: { id: true, title: true },
  });
  if (!found) throw AppError.notFound('Evidence not found');
  const manager = await managerOf(auth);
  const updated = await prisma.personalEvidence.update({
    where: { id: found.id },
    data: {
      reviewStatus: status,
      reviewNote: note || null,
      reviewedById: auth.userId,
      reviewedByName: manager.fullName,
      reviewedAt: new Date(),
    },
    include: evidenceInclude,
  });
  const user = await prisma.employee.findUnique({ where: { id: employee.id }, select: { userId: true } });
  await notify(auth.organisationId, [user?.userId], {
    kind: status === 'accepted' ? 'evidence_accepted' : 'evidence_needs_more',
    title:
      status === 'accepted'
        ? `${manager.fullName} accepted your evidence "${found.title}"`
        : `${manager.fullName} asked for more on your evidence "${found.title}"`,
    body: note || null,
    link: '/growth',
  });
  return presentEvidence(updated, `/api/v1/manager/team/members/${employee.id}/evidence`);
}

/** A file from a report's evidence. */
export async function memberEvidenceFile(auth, employeeId, evidenceId, fileId) {
  const employee = await directReport(auth, employeeId);
  const file = await prisma.personalEvidenceFile.findFirst({
    where: { id: fileId, evidenceId, evidence: { employeeId: employee.id } },
    select: { fileName: true, mimeType: true, data: true },
  });
  if (!file) throw AppError.notFound('File not found');
  return file;
}

function csvCell(value) {
  const text = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Export Team Report: one row per direct report. */
export async function exportTeamCsv(auth) {
  const { members } = await assessedTeam(auth);
  const header = [
    'employee_code',
    'name',
    'email',
    'job_role',
    'capability_score_percent',
    'skills_required',
    'skills_verified',
    'pending_verification',
    'not_assessed',
    'skills_with_gaps',
  ];
  const rows = members.map((m) => [
    m.employeeCode,
    m.fullName,
    m.email,
    m.jobRole?.title,
    m.summary.score,
    m.summary.skillsRequired,
    m.summary.skillsVerified,
    m.summary.pendingVerification,
    m.summary.notAssessed,
    m.skills.filter((s) => s.gap > 0).length,
  ]);
  return [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
