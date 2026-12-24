import { prisma } from './prisma.js';

/** Departments can be nested: a top-level department is level 1, its sub-departments level 2... */
export const MAX_DEPARTMENT_DEPTH = 5;

/**
 * The organisation's department tree, from one query. Each node: { id, name, shortName, parentId,
 * level, path (names from the top, e.g. ["Technology", "IT Infrastructure"]), childIds }.
 */
export async function departmentTree(organisationId) {
  const rows = await prisma.department.findMany({
    where: { organisationId },
    select: { id: true, name: true, shortName: true, parentId: true },
    orderBy: { name: 'asc' },
  });
  const nodes = new Map(rows.map((r) => [r.id, { ...r, childIds: [] }]));
  for (const n of nodes.values()) {
    if (n.parentId && nodes.has(n.parentId)) nodes.get(n.parentId).childIds.push(n.id);
  }
  const place = (n, seen = new Set()) => {
    if (n.path) return n;
    const parent = n.parentId && !seen.has(n.parentId) ? nodes.get(n.parentId) : null;
    if (parent) {
      seen.add(n.id);
      place(parent, seen);
      n.path = [...parent.path, n.name];
    } else n.path = [n.name];
    n.level = n.path.length;
    return n;
  };
  for (const n of nodes.values()) place(n);
  return {
    nodes,
    /** The department and every department under it, at any depth. */
    subtreeIds(id) {
      if (!nodes.has(id)) return [id];
      const out = [];
      const stack = [id];
      while (stack.length) {
        const next = stack.pop();
        if (out.includes(next)) continue;
        out.push(next);
        stack.push(...nodes.get(next).childIds);
      }
      return out;
    },
    /** How many levels the subtree below (and including) a department spans. */
    height(id) {
      const n = nodes.get(id);
      return n ? 1 + Math.max(0, ...n.childIds.map((c) => this.height(c))) : 1;
    },
  };
}

/**
 * A Prisma filter for "in this department or any of its sub-departments", for filters that take a
 * departmentId. Returns undefined when no department is given.
 */
export async function inDepartment(organisationId, departmentId) {
  if (!departmentId) return undefined;
  const tree = await departmentTree(organisationId);
  return { in: tree.subtreeIds(departmentId) };
}
