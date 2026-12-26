import { prisma } from '../../lib/prisma.js';
import { skillKeyOf } from '../../lib/skillKey.js';
import { AppError } from '../../utils/AppError.js';
import { isUniqueViolation } from '../../utils/prismaErrors.js';
import { rulesOf, nameKeyOf } from '../settings/settings.service.js';
import { listSelect, toPublicJobRole } from './jobRoles.service.js';

const titleKey = (departmentId, title) => `${departmentId}|${nameKeyOf(title)}`;

/**
 * Bulk role upload: creates many roles in one go, all or nothing. Every row is checked first;
 * if any row has a problem nothing is created and the answer lists each row's problems
 * (rows are counted from 1, in the order sent).
 *
 * A role with skills starts as a draft with those skills accepted (as when they are added one by
 * one); a role without skills starts as not profiled. Skills from the library take the library's
 * name and code; with the "library_only" rule every skill must be in the library.
 */
export async function bulkCreateJobRoles(organisationId, roles) {
  const departmentIds = [...new Set(roles.map((r) => r.departmentId))];
  const skillKeys = [...new Set(roles.flatMap((r) => r.skills.map((s) => nameKeyOf(s.name))))];

  const [departments, existing, library, rules] = await Promise.all([
    prisma.department.findMany({
      where: { organisationId, id: { in: departmentIds } },
      select: { id: true },
    }),
    prisma.jobRole.findMany({
      where: { organisationId, departmentId: { in: departmentIds } },
      select: { departmentId: true, title: true },
    }),
    skillKeys.length
      ? prisma.skill.findMany({
          where: { organisationId, nameKey: { in: skillKeys }, isActive: true },
          select: { name: true, ref: true, nameKey: true },
        })
      : [],
    rulesOf(organisationId),
  ]);

  const knownDepartments = new Set(departments.map((d) => d.id));
  const taken = new Set(existing.map((r) => titleKey(r.departmentId, r.title)));
  const inLibrary = new Map(library.map((s) => [s.nameKey, s]));
  const inFile = new Map();
  const problemsByRow = [];

  const data = roles.map((role, index) => {
    const row = index + 1;
    const problems = [];

    if (!knownDepartments.has(role.departmentId)) {
      problems.push('The department does not exist');
    } else {
      const key = titleKey(role.departmentId, role.title);
      if (taken.has(key)) problems.push(`This department already has a role named "${role.title}"`);
      else if (inFile.has(key)) problems.push(`"${role.title}" is repeated (also row ${inFile.get(key)})`);
      else inFile.set(key, row);
    }

    const seen = new Set();
    const skills = [];
    for (const skill of role.skills) {
      const found = inLibrary.get(nameKeyOf(skill.name));
      if (!found && rules.skillAddition === 'library_only') {
        problems.push(`"${skill.name}" is not in the skills library`);
        continue;
      }
      const name = found?.name ?? skill.name;
      const key = skillKeyOf({ name });
      if (seen.has(key)) {
        problems.push(`"${name}" is listed twice`);
        continue;
      }
      seen.add(key);
      skills.push({
        name,
        ...(found?.ref && { skillRef: found.ref }),
        category: skill.category,
        requiredLevel: skill.requiredLevel,
        source: 'manual',
        isApproved: true,
        sortOrder: skills.length,
      });
    }

    if (problems.length) problemsByRow.push({ row, title: role.title, problems });
    return {
      organisationId,
      departmentId: role.departmentId,
      title: role.title,
      overview: role.overview,
      status: skills.length ? 'DRAFT' : 'NOT_PROFILED',
      ...(skills.length && { skills: { create: skills } }),
    };
  });

  if (problemsByRow.length) {
    throw new AppError(
      422,
      'ROLES_INVALID',
      `${problemsByRow.length} of ${roles.length} rows have problems. Nothing was created.`,
      { rows: problemsByRow },
    );
  }

  let created;
  try {
    created = await prisma.$transaction(
      data.map((d) => prisma.jobRole.create({ data: d, select: listSelect })),
    );
  } catch (err) {
    // Someone added a role with the same title meanwhile; the transaction created nothing.
    if (isUniqueViolation(err)) {
      throw new AppError(
        409,
        'JOB_ROLE_EXISTS',
        'A role in the upload was added meanwhile. Nothing was created; try again.',
      );
    }
    throw err;
  }
  return created.map((role, i) => {
    const total = data[i].skills?.create.length ?? 0;
    return toPublicJobRole(role, { approved: total, total });
  });
}
