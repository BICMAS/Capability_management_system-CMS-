import { z } from 'zod';

import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../utils/AppError.js';
import { departmentTree, MAX_DEPARTMENT_DEPTH } from '../../lib/departments.js';

/**
 * Bulk import of departments and job roles (POST /org/import). Rows that already exist are left
 * as they are; nothing is imported if any row has a problem. dryRun checks without saving.
 */

const MAX_ROWS = 2000;
const key = (s) => String(s).trim().replace(/\s+/g, ' ').toLowerCase();

export const importStructureSchema = z
  .object({
    departments: z
      .array(
        z.object({
          name: z.string().trim().min(2, 'Name must be at least 2 characters').max(80),
          shortName: z
            .string()
            .trim()
            .max(20)
            .nullable()
            .optional()
            .transform((v) => v || null),
          isCore: z.boolean().default(false),
          // The parent department's name: one already in the organisation, or one in this import.
          parent: z
            .string()
            .trim()
            .max(80)
            .nullable()
            .optional()
            .transform((v) => v || null),
        }),
      )
      .max(500)
      .default([]),
    jobRoles: z
      .array(
        z.object({
          title: z.string().trim().min(2, 'Title must be at least 2 characters').max(120),
          // The department's name: one already in the organisation, or one in this import.
          department: z.string().trim().min(1, 'Give the department').max(80),
          overview: z.string().trim().max(4000).default(''),
        }),
      )
      .max(MAX_ROWS)
      .default([]),
    dryRun: z.boolean().default(false),
  })
  .refine((v) => v.departments.length + v.jobRoles.length > 0, 'The file has no rows');

export async function importStructure(organisationId, { departments, jobRoles, dryRun }) {
  const [tree, existingRoles] = await Promise.all([
    departmentTree(organisationId),
    prisma.jobRole.findMany({ where: { organisationId }, select: { title: true, departmentId: true } }),
  ]);
  const existingDepts = [...tree.nodes.values()];
  const deptByKey = new Map(existingDepts.map((d) => [key(d.name), d.id]));
  const errors = [];

  const newDepts = [];
  const seenDepts = new Set();
  let existingDeptCount = 0;
  departments.forEach((d, i) => {
    const k = key(d.name);
    if (seenDepts.has(k)) {
      errors.push({
        sheet: 'departments',
        row: i + 1,
        field: 'name',
        message: `"${d.name}" appears more than once`,
      });
      return;
    }
    seenDepts.add(k);
    if (deptByKey.has(k)) existingDeptCount += 1;
    else newDepts.push(d);
  });

  // Parents of new departments: must exist, no loops, at most MAX_DEPARTMENT_DEPTH levels.
  // (Existing departments are left where they are.)
  const newByKey = new Map(newDepts.map((d) => [key(d.name), d]));
  const levelOf = (k, seen = new Set()) => {
    if (deptByKey.has(k)) return tree.nodes.get(deptByKey.get(k)).level;
    const d = newByKey.get(k);
    if (!d?.parent) return 1;
    if (seen.has(k)) return Infinity;
    seen.add(k);
    return levelOf(key(d.parent), seen) + 1;
  };
  departments.forEach((d, i) => {
    const k = key(d.name);
    if (!d.parent || !newByKey.has(k) || newByKey.get(k) !== d) return;
    const pk = key(d.parent);
    const problem =
      pk === k
        ? 'A department cannot be its own parent'
        : !deptByKey.has(pk) && !newByKey.has(pk)
          ? `There is no department called "${d.parent}"`
          : levelOf(k) === Infinity
            ? 'These parents go round in a loop'
            : levelOf(k) > MAX_DEPARTMENT_DEPTH
              ? `Departments can be at most ${MAX_DEPARTMENT_DEPTH} levels deep`
              : null;
    if (problem) errors.push({ sheet: 'departments', row: i + 1, field: 'parent', message: problem });
  });

  const newRoles = [];
  const seenRoles = new Set();
  let existingRoleCount = 0;
  const roleKeys = new Set(existingRoles.map((r) => `${r.departmentId}|${key(r.title)}`));
  jobRoles.forEach((r, i) => {
    const dk = key(r.department);
    if (!deptByKey.has(dk) && !seenDepts.has(dk)) {
      errors.push({
        sheet: 'jobRoles',
        row: i + 1,
        field: 'department',
        message: `There is no department called "${r.department}"`,
      });
      return;
    }
    const rk = `${dk}|${key(r.title)}`;
    if (seenRoles.has(rk)) {
      errors.push({
        sheet: 'jobRoles',
        row: i + 1,
        field: 'title',
        message: `"${r.title}" appears twice in ${r.department}`,
      });
      return;
    }
    seenRoles.add(rk);
    const deptId = deptByKey.get(dk);
    if (deptId && roleKeys.has(`${deptId}|${key(r.title)}`)) existingRoleCount += 1;
    else newRoles.push({ ...r, deptKey: dk });
  });

  const summary = {
    departments: { created: newDepts.length, existing: existingDeptCount },
    jobRoles: { created: newRoles.length, existing: existingRoleCount },
  };
  if (errors.length) {
    if (dryRun) return { valid: false, ...summary, errors };
    throw new AppError(
      422,
      'IMPORT_INVALID',
      `The file has ${errors.length} problem(s); nothing was imported`,
      {
        errors,
      },
    );
  }
  if (dryRun) return { valid: true, ...summary, errors: [] };

  await prisma.$transaction(
    async (tx) => {
      // Parents first: create in order of level.
      const ordered = [...newDepts].sort((a, b) => levelOf(key(a.name)) - levelOf(key(b.name)));
      for (const { parent, ...d } of ordered) {
        const created = await tx.department.create({
          data: { ...d, organisationId, parentId: parent ? deptByKey.get(key(parent)) : null },
          select: { id: true },
        });
        deptByKey.set(key(d.name), created.id);
      }
      if (newRoles.length) {
        await tx.jobRole.createMany({
          data: newRoles.map((r) => ({
            organisationId,
            departmentId: deptByKey.get(r.deptKey),
            title: r.title,
            overview: r.overview,
          })),
        });
      }
    },
    { timeout: 60000 },
  );
  return { valid: true, ...summary, errors: [] };
}
