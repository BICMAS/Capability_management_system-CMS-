import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../utils/AppError.js';
import { isUniqueViolation } from '../../utils/prismaErrors.js';
import { skillKeyOf } from '../../lib/skillKey.js';
import { frameworkOf, SKILL_CATEGORIES } from '../../lib/levels.js';
import { duplicatePairs } from '../../lib/skillDuplicates.js';
import { countryName } from '../../lib/countries.js';
import { aiEvent } from '../../lib/aiEvents.js';

// ---------------------------------------------------------------------------------------------
// Skills library: /api/v1/skills
// ---------------------------------------------------------------------------------------------

export const nameKeyOf = (name) => String(name).trim().replace(/\s+/g, ' ').toLowerCase();

const skillSelect = {
  id: true,
  name: true,
  category: true,
  description: true,
  ref: true,
  levels: true,
  status: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
};

/**
 * Adds the skillKey (the key capability records and profiles use), how many job role profiles use
 * it, how many current employees hold one of those roles, and the range of levels those profiles
 * require (null when none sets a level).
 */
async function present(organisationId, skills) {
  const [profileSkills, staffing] = await Promise.all([
    prisma.jobRoleSkill.findMany({
      where: { jobRole: { organisationId, isActive: true } },
      select: { name: true, skillRef: true, jobRoleId: true, requiredLevel: true },
    }),
    prisma.employee.groupBy({
      by: ['jobRoleId'],
      where: { organisationId, removedAt: null, jobRoleId: { not: null } },
      _count: { _all: true },
    }),
  ]);
  const employeesIn = new Map(staffing.map((g) => [g.jobRoleId, g._count._all]));
  // skillKey -> the profile skills (role and required level) that use it
  const uses = new Map();
  for (const s of profileSkills) {
    for (const key of new Set([skillKeyOf(s), skillKeyOf({ name: s.name })])) {
      if (!uses.has(key)) uses.set(key, []);
      uses.get(key).push(s);
    }
  }
  return skills.map((s) => {
    const skillKey = skillKeyOf({ skillRef: s.ref, name: s.name });
    const matches = new Set([
      ...(uses.get(skillKey) ?? []),
      ...(uses.get(skillKeyOf({ name: s.name })) ?? []),
    ]);
    const roles = new Set([...matches].map((m) => m.jobRoleId));
    const required = [...matches].map((m) => m.requiredLevel).filter((l) => l !== null && l !== undefined);
    return {
      ...s,
      levels: s.levels ?? [],
      skillKey,
      jobRoleCount: roles.size,
      employeeCount: [...roles].reduce((n, id) => n + (employeesIn.get(id) ?? 0), 0),
      requiredLevels: required.length ? { min: Math.min(...required), max: Math.max(...required) } : null,
    };
  });
}

/**
 * Keeps isActive in step with status: only a published skill is active. A change sending only
 * isActive (older clients) means published when true and draft when false.
 */
function withStatus(data) {
  if (data.status) return { ...data, isActive: data.status === 'published' };
  if (data.isActive !== undefined) return { ...data, status: data.isActive ? 'published' : 'draft' };
  return data;
}

export async function listSkills(organisationId, { search, category, includeInactive, status }) {
  const skills = await prisma.skill.findMany({
    where: {
      organisationId,
      ...(status ? { status } : !includeInactive && { isActive: true }),
      ...(category && { category }),
      ...(search && { name: { contains: search, mode: 'insensitive' } }),
    },
    select: skillSelect,
    orderBy: { name: 'asc' },
  });
  return { skills: await present(organisationId, skills), categories: SKILL_CATEGORIES };
}

/** Draft and published skills that may be the same skill under two names (retired ones are left out). */
export async function listDuplicates(organisationId) {
  const skills = await prisma.skill.findMany({
    where: { organisationId, status: { not: 'retired' } },
    select: { id: true, name: true, ref: true, status: true },
    orderBy: { name: 'asc' },
  });
  return {
    pairs: duplicatePairs(skills).map(({ skills: [a, b], reason, score }) => ({
      skills: [a, b].map(({ id, name, status }) => ({ id, name, status })),
      reason,
      score,
    })),
  };
}

async function findSkill(organisationId, id) {
  const skill = await prisma.skill.findFirst({ where: { id, organisationId }, select: skillSelect });
  if (!skill) throw AppError.notFound('Skill not found');
  return skill;
}

export async function getSkill(organisationId, id) {
  return (await present(organisationId, [await findSkill(organisationId, id)]))[0];
}

/** Tells the AI service (BE-080): published when a skill becomes published, updated otherwise. */
const skillEvent = (organisationId, skill, statusBefore = null) =>
  aiEvent(
    organisationId,
    skill.status === 'published' && statusBefore !== 'published'
      ? 'framework.skill.published'
      : 'framework.skill.updated',
    { type: 'skill', id: skill.id },
    { status: skill.status },
  );

const nameTaken = (name) =>
  new AppError(409, 'SKILL_EXISTS', `The library already has a skill called "${name}"`);

export async function createSkill(organisationId, data) {
  try {
    const skill = await prisma.skill.create({
      data: { ...withStatus(data), organisationId, nameKey: nameKeyOf(data.name) },
      select: { id: true, status: true },
    });
    await skillEvent(organisationId, skill);
    return getSkill(organisationId, skill.id);
  } catch (err) {
    if (isUniqueViolation(err)) throw nameTaken(data.name);
    throw err;
  }
}

export async function updateSkill(organisationId, id, data) {
  const before = await findSkill(organisationId, id);
  let skill;
  try {
    skill = await prisma.skill.update({
      where: { id },
      data: { ...withStatus(data), ...(data.name && { nameKey: nameKeyOf(data.name) }) },
      select: { id: true, status: true },
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw nameTaken(data.name);
    throw err;
  }
  await skillEvent(organisationId, skill, before.status);
  return getSkill(organisationId, id);
}

// ---------------------------------------------------------------------------------------------
// Level framework: /api/v1/skills/framework
// ---------------------------------------------------------------------------------------------

export async function getFramework(organisationId) {
  const org = await prisma.organisation.findUnique({
    where: { id: organisationId },
    select: { levelFramework: true },
  });
  return { levels: frameworkOf(org?.levelFramework) };
}

/** Saves names and descriptions for the levels given; the rest keep theirs. */
export async function updateFramework(organisationId, { levels }) {
  const org = await prisma.organisation.findUnique({
    where: { id: organisationId },
    select: { levelFramework: true },
  });
  const merged = new Map(
    (Array.isArray(org?.levelFramework) ? org.levelFramework : []).map((l) => [l.level, l]),
  );
  for (const l of levels) merged.set(l.level, l);
  await prisma.organisation.update({
    where: { id: organisationId },
    data: { levelFramework: [...merged.values()].sort((a, b) => a.level - b.level) },
  });
  await aiEvent(organisationId, 'framework.skill.updated', { type: 'framework', id: organisationId });
  return getFramework(organisationId);
}

// ---------------------------------------------------------------------------------------------
// Organisation settings: /api/v1/org/settings
// ---------------------------------------------------------------------------------------------

export const LOGO_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/svg+xml', 'image/webp']);

const settingsSelect = {
  name: true,
  reference: true,
  slug: true,
  contactEmail: true,
  logoMimeType: true,
  primaryColour: true,
  accentColour: true,
  profileVerification: true,
  skillAddition: true,
  industry: true,
  country: true,
  updatedAt: true,
};

/** Public (an <img> sends no token); v changes when the logo does, so browsers refetch. */
export const logoUrlOf = (org) =>
  org.logoMimeType && org.slug ? `/api/v1/tenants/${org.slug}/logo?v=${org.updatedAt.getTime()}` : null;

function presentSettings(org) {
  return {
    legalName: org.name,
    reference: org.reference,
    slug: org.slug,
    adminEmail: org.contactEmail,
    logoUrl: logoUrlOf(org),
    primaryColour: org.primaryColour,
    accentColour: org.accentColour,
    profileVerification: org.profileVerification,
    skillAddition: org.skillAddition,
    industry: org.industry,
    country: org.country,
    countryName: countryName(org.country),
  };
}

export async function getSettings(organisationId) {
  const org = await prisma.organisation.findUnique({ where: { id: organisationId }, select: settingsSelect });
  return presentSettings(org);
}

export async function updateSettings(organisationId, { legalName, adminEmail, ...rest }) {
  const org = await prisma.organisation.update({
    where: { id: organisationId },
    data: {
      ...rest,
      ...(legalName !== undefined && { name: legalName }),
      ...(adminEmail !== undefined && { contactEmail: adminEmail }),
    },
    select: settingsSelect,
  });
  return presentSettings(org);
}

export async function setLogo(organisationId, file) {
  if (!file) throw AppError.badRequest('Attach the logo as "file"');
  if (!LOGO_TYPES.includes(file.mimetype)) {
    throw new AppError(415, 'UNSUPPORTED_FILE', 'Use a PNG, JPEG, SVG or WebP image');
  }
  const org = await prisma.organisation.update({
    where: { id: organisationId },
    data: { logo: file.buffer, logoMimeType: file.mimetype },
    select: settingsSelect,
  });
  return presentSettings(org);
}

export async function removeLogo(organisationId) {
  const org = await prisma.organisation.update({
    where: { id: organisationId },
    data: { logo: null, logoMimeType: null },
    select: settingsSelect,
  });
  return presentSettings(org);
}

export async function getLogo(slug) {
  const org = await prisma.organisation.findUnique({
    where: { slug },
    select: { logo: true, logoMimeType: true },
  });
  if (!org?.logo) throw AppError.notFound('No logo has been uploaded');
  return { data: Buffer.from(org.logo), mimeType: org.logoMimeType };
}

/** The rules other modules check. */
export async function rulesOf(organisationId) {
  const org = await prisma.organisation.findUnique({
    where: { id: organisationId },
    select: { profileVerification: true, skillAddition: true },
  });
  return org ?? { profileVerification: 'approval_required', skillAddition: 'library_or_custom' };
}
