import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../utils/AppError.js';
import { skillKeyOf } from '../../lib/skillKey.js';
import { getJobRole } from './jobRoles.service.js';
import { rulesOf, nameKeyOf } from '../settings/settings.service.js';
import { aiEvent } from '../../lib/aiEvents.js';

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

/**
 * With the "library_only" rule a profile skill must be an active skill from the library; with
 * either rule, a library skill brings its code (skillRef) so capability records match it.
 */
async function fromLibrary(organisationId, name) {
  const [rules, skill] = await Promise.all([
    rulesOf(organisationId),
    prisma.skill.findFirst({
      where: { organisationId, nameKey: nameKeyOf(name), isActive: true },
      select: { name: true, ref: true },
    }),
  ]);
  if (!skill && rules.skillAddition === 'library_only') {
    throw new AppError(
      422,
      'SKILL_NOT_IN_LIBRARY',
      `"${name}" is not in the skills library. Add it there first.`,
    );
  }
  return skill ? { name: skill.name, ...(skill.ref && { skillRef: skill.ref }) } : {};
}

export async function addSkill(organisationId, id, data) {
  const role = await editableRole(organisationId, id);
  await assertKeyFree(id, data.name);
  Object.assign(data, await fromLibrary(organisationId, data.name));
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
  if (data.name) Object.assign(data, await fromLibrary(organisationId, data.name));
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
export async function submitProfile(organisationId, id, userId = null) {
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
  const now = new Date();
  // The "auto_publish" rule: submitting publishes, with no separate review.
  if ((await rulesOf(organisationId)).profileVerification === 'auto_publish') {
    await prisma.$transaction(async (tx) => {
      await tx.jobRole.update({
        where: { id },
        data: {
          status: 'PUBLISHED',
          submittedAt: now,
          reviewedAt: now,
          reviewedById: userId,
          reviewNote: null,
        },
        select: { id: true },
      });
      await snapshot(tx, id, userId, 'Published on submission');
    });
    await published(organisationId, id);
    return getJobRole(organisationId, id);
  }
  await prisma.jobRole.update({
    where: { id },
    data: { status: 'AWAITING_REVIEW', submittedAt: now, reviewNote: null },
    select: { id: true },
  });
  return getJobRole(organisationId, id);
}

/** Tells the AI service a role's skills profile was published (BE-080). */
const published = (organisationId, id) =>
  aiEvent(organisationId, 'role.profile.published', { type: 'role', id }, { role_id: id });

async function decide(organisationId, id, userId, data) {
  const role = await findRole(organisationId, id);
  if (role.status !== 'AWAITING_REVIEW') {
    throw new AppError(
      409,
      'NOT_AWAITING_REVIEW',
      'Only a profile awaiting review can be approved or sent back',
    );
  }
  const done = await prisma.$transaction(async (tx) => {
    const claimed = await tx.jobRole.updateMany({
      where: { id, status: 'AWAITING_REVIEW' },
      data: { ...data, reviewedAt: new Date(), reviewedById: userId },
    });
    if (claimed.count && data.status === 'PUBLISHED') await snapshot(tx, id, userId, 'Approved');
    return claimed;
  });
  if (done.count === 0)
    throw new AppError(409, 'NOT_AWAITING_REVIEW', 'The profile was decided by someone else');
  if (data.status === 'PUBLISHED') await published(organisationId, id);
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

// ---------------------------------------------------------------------------------------------
// Profile versions: a snapshot each time a profile is published
// ---------------------------------------------------------------------------------------------

const snapshotSkillSelect = {
  skillRef: true,
  name: true,
  category: true,
  description: true,
  requiredLevel: true,
  weight: true,
  source: true,
  sortOrder: true,
};

async function snapshot(tx, jobRoleId, userId, note) {
  const role = await tx.jobRole.findUnique({
    where: { id: jobRoleId },
    select: {
      title: true,
      overview: true,
      jobDescription: true,
      skills: { select: snapshotSkillSelect, orderBy: { sortOrder: 'asc' } },
    },
  });
  const last = await tx.jobRoleProfileVersion.findFirst({
    where: { jobRoleId },
    select: { version: true },
    orderBy: { version: 'desc' },
  });
  await tx.jobRoleProfileVersion.create({
    data: { jobRoleId, version: (last?.version ?? 0) + 1, snapshot: role, note, createdById: userId },
  });
}

export async function listVersions(organisationId, id) {
  await findRole(organisationId, id);
  const versions = await prisma.jobRoleProfileVersion.findMany({
    where: { jobRoleId: id },
    orderBy: { version: 'desc' },
  });
  const userIds = [...new Set(versions.map((v) => v.createdById).filter(Boolean))];
  const users = new Map(
    (
      await prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, firstName: true, lastName: true },
      })
    ).map((u) => [u.id, `${u.firstName} ${u.lastName}`]),
  );
  return {
    versions: versions.map((v) => ({
      id: v.id,
      version: v.version,
      note: v.note,
      createdAt: v.createdAt,
      createdBy: v.createdById ? { id: v.createdById, name: users.get(v.createdById) ?? null } : null,
      skillCount: v.snapshot?.skills?.length ?? 0,
      snapshot: v.snapshot,
    })),
  };
}

/**
 * Puts a published version's overview, job description and skills back as a draft (the current
 * skills are replaced). The draft is then reviewed and published as usual.
 */
export async function restoreVersion(organisationId, id, versionId) {
  const role = await findRole(organisationId, id);
  if (role.status === 'AWAITING_REVIEW') {
    throw new AppError(
      409,
      'PROFILE_LOCKED',
      'The profile is awaiting review; decide it before restoring a version',
    );
  }
  const version = await prisma.jobRoleProfileVersion.findFirst({ where: { id: versionId, jobRoleId: id } });
  if (!version) throw AppError.notFound('Version not found');
  const { overview, jobDescription, skills = [] } = version.snapshot ?? {};
  await prisma.$transaction(async (tx) => {
    await tx.jobRoleSkill.deleteMany({ where: { jobRoleId: id } });
    if (skills.length) {
      await tx.jobRoleSkill.createMany({
        data: skills.map((s, n) => ({ ...s, jobRoleId: id, isApproved: true, sortOrder: s.sortOrder ?? n })),
      });
    }
    await tx.jobRole.update({
      where: { id },
      data: {
        status: 'DRAFT',
        reviewNote: null,
        ...(typeof overview === 'string' && { overview }),
        ...(typeof jobDescription === 'string' && { jobDescription }),
      },
      select: { id: true },
    });
  });
  return getJobRole(organisationId, id);
}
