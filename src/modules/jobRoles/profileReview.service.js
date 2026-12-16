import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../utils/AppError.js';
import { skillKeyOf } from '../../lib/skillKey.js';
import { getJobRole } from './jobRoles.service.js';

/**
 * Skills profile review:
 *   NOT_PROFILED / DRAFT / CHANGES_REQUESTED  -- author edits and accepts skills, then submits
 *   AWAITING_REVIEW                           -- a reviewer (profiles.approve) approves or sends back
 *   PUBLISHED                                 -- used by the Manager Hub, assessments and the AI service
 * A submitted or published profile is locked; reopening it makes it a draft again.
 */
const EDITABLE = ['NOT_PROFILED', 'DRAFT', 'CHANGES_REQUESTED'];

async function findRole(organisationId, id) {
  const role = await prisma.jobRole.findFirst({
    where: { id, organisationId },
    select: { id: true, status: true, isActive: true },
  });
  if (!role) throw AppError.notFound('Job role not found');
  return role;
}

async function editableRole(organisationId, id) {
  const role = await findRole(organisationId, id);
  if (!EDITABLE.includes(role.status)) {
    throw new AppError(
      409,
      'PROFILE_LOCKED',
      `The profile is ${role.status.toLowerCase().replace('_', ' ')}; reopen it to make changes`,
    );
  }
  return role;
}

async function findSkill(jobRoleId, skillId) {
  const skill = await prisma.jobRoleSkill.findFirst({
    where: { id: skillId, jobRoleId },
    select: { id: true, name: true, skillRef: true },
  });
  if (!skill) throw AppError.notFound('Skill not found');
  return skill;
}

/** Two skills in one profile can't share a skillKey: capability levels are matched by it. */
async function assertKeyFree(jobRoleId, name, exceptId = null) {
  const key = skillKeyOf({ name });
  const others = await prisma.jobRoleSkill.findMany({
    where: { jobRoleId, ...(exceptId && { id: { not: exceptId } }) },
    select: { name: true, skillRef: true },
  });
  if (others.some((s) => skillKeyOf(s) === key || skillKeyOf({ name: s.name }) === key)) {
    throw new AppError(409, 'SKILL_EXISTS', `The profile already has a skill called "${name}"`);
  }
}

/** A first skill on an unprofiled role makes it a draft. */
const draftIfUnprofiled = (role) =>
  role.status === 'NOT_PROFILED'
    ? [prisma.jobRole.update({ where: { id: role.id }, data: { status: 'DRAFT' }, select: { id: true } })]
    : [];

export async function addSkill(organisationId, id, data) {
  const role = await editableRole(organisationId, id);
  await assertKeyFree(id, data.name);
  const last = await prisma.jobRoleSkill.findFirst({
    where: { jobRoleId: id },
    select: { sortOrder: true },
    orderBy: { sortOrder: 'desc' },
  });
  await prisma.$transaction([
    prisma.jobRoleSkill.create({
      data: { ...data, jobRoleId: id, source: 'manual', sortOrder: (last?.sortOrder ?? -1) + 1 },
      select: { id: true },
    }),
    ...draftIfUnprofiled(role),
  ]);
  return getJobRole(organisationId, id);
}

export async function updateSkill(organisationId, id, skillId, data) {
  await editableRole(organisationId, id);
  const skill = await findSkill(id, skillId);
  if (data.name && !skill.skillRef) await assertKeyFree(id, data.name, skillId);
  await prisma.jobRoleSkill.update({ where: { id: skillId }, data, select: { id: true } });
  return getJobRole(organisationId, id);
}

export async function deleteSkill(organisationId, id, skillId) {
  await editableRole(organisationId, id);
  await findSkill(id, skillId);
  await prisma.jobRoleSkill.delete({ where: { id: skillId } });
  return getJobRole(organisationId, id);
}

/** The author accepting (or un-accepting) suggested skills. Coverage counts accepted skills. */
export async function approveSkills(organisationId, id, { skillIds, isApproved }) {
  await editableRole(organisationId, id);
  if (skillIds) {
    const found = await prisma.jobRoleSkill.count({ where: { jobRoleId: id, id: { in: skillIds } } });
    if (found !== new Set(skillIds).size) throw AppError.badRequest('Some skills are not in this profile');
  }
  await prisma.jobRoleSkill.updateMany({
    where: { jobRoleId: id, ...(skillIds && { id: { in: skillIds } }) },
    data: { isApproved },
  });
  return getJobRole(organisationId, id);
}

/** Every skill must be accepted and have a required level. */
export async function submitProfile(organisationId, id) {
  const role = await editableRole(organisationId, id);
  if (!role.isActive) throw new AppError(409, 'JOB_ROLE_INACTIVE', 'Reactivate the job role first');
  const skills = await prisma.jobRoleSkill.findMany({
    where: { jobRoleId: id },
    select: { name: true, isApproved: true, requiredLevel: true },
  });
  const problems = [
    ...(skills.length === 0 ? ['Add at least one skill'] : []),
    ...skills.filter((s) => !s.isApproved).map((s) => `Accept or remove "${s.name}"`),
    ...skills
      .filter((s) => typeof s.requiredLevel !== 'number')
      .map((s) => `Give "${s.name}" a required level`),
  ];
  if (problems.length) {
    throw new AppError(422, 'PROFILE_INCOMPLETE', 'The profile is not ready for review', { problems });
  }
  await prisma.jobRole.update({
    where: { id },
    data: { status: 'AWAITING_REVIEW', submittedAt: new Date(), reviewNote: null },
    select: { id: true },
  });
  return getJobRole(organisationId, id);
}

async function decide(organisationId, id, userId, data) {
  const role = await findRole(organisationId, id);
  if (role.status !== 'AWAITING_REVIEW') {
    throw new AppError(
      409,
      'NOT_AWAITING_REVIEW',
      'Only a profile awaiting review can be approved or sent back',
    );
  }
  const done = await prisma.jobRole.updateMany({
    where: { id, status: 'AWAITING_REVIEW' },
    data: { ...data, reviewedAt: new Date(), reviewedById: userId },
  });
  if (done.count === 0)
    throw new AppError(409, 'NOT_AWAITING_REVIEW', 'The profile was decided by someone else');
  return getJobRole(organisationId, id);
}

/** Approving publishes the profile. */
export const approveProfile = (organisationId, id, userId) =>
  decide(organisationId, id, userId, { status: 'PUBLISHED', reviewNote: null });

export const requestChanges = (organisationId, id, userId, note) =>
  decide(organisationId, id, userId, { status: 'CHANGES_REQUESTED', reviewNote: note });

/** Makes a submitted or published profile a draft again, so it can be edited. */
export async function reopenProfile(organisationId, id) {
  const role = await findRole(organisationId, id);
  if (EDITABLE.includes(role.status)) return getJobRole(organisationId, id);
  await prisma.jobRole.update({ where: { id }, data: { status: 'DRAFT' }, select: { id: true } });
  return getJobRole(organisationId, id);
}
