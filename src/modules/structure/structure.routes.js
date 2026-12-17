import { Router } from 'express';
import { importStructure, importStructureSchema } from './import.service.js';

import { validate } from '../../middleware/validate.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import {
  idParams,
  createDepartmentSchema,
  updateDepartmentSchema,
  listDepartmentsQuery,
} from './structure.schemas.js';
import * as controller from './structure.controller.js';

// Organisation structure (HR Admin). Everything is scoped to the signed-in user's organisation.
export const structureRouter = Router();
structureRouter.use(authenticate);

const canView = requirePermission('structure.view');
const canManage = requirePermission('structure.manage');

// GET /api/v1/org/overview -> { totals, profileDistribution, structureHealth }
structureRouter.get('/overview', canView, controller.overview);

// GET /api/v1/org/departments?search= -> { departments }  (each with counts and health)
structureRouter.get(
  '/departments',
  canView,
  validate({ query: listDepartmentsQuery }),
  controller.listDepartments,
);

// GET /api/v1/org/departments/export -> CSV file
structureRouter.get('/departments/export', canView, controller.exportDepartments);

// GET /api/v1/org/departments/:id -> { department }  (with its job roles)
structureRouter.get('/departments/:id', canView, validate({ params: idParams }), controller.getDepartment);

// POST /api/v1/org/departments  { name, shortName?, isCore? } -> 201 { department }
structureRouter.post(
  '/departments',
  canManage,
  validate({ body: createDepartmentSchema }),
  controller.createDepartment,
);

// PATCH /api/v1/org/departments/:id  { name?, shortName?, isCore? } -> { department }
structureRouter.patch(
  '/departments/:id',
  canManage,
  validate({ params: idParams, body: updateDepartmentSchema }),
  controller.updateDepartment,
);

// DELETE /api/v1/org/departments/:id -> 204  (409 DEPARTMENT_IN_USE unless it is empty)
structureRouter.delete(
  '/departments/:id',
  canManage,
  validate({ params: idParams }),
  controller.deleteDepartment,
);

// POST /api/v1/org/import  { departments: [{ name, shortName?, isCore? }], jobRoles: [{ title, department, overview? }], dryRun? }
//   -> { valid, departments: { created, existing }, jobRoles: { created, existing }, errors }
structureRouter.post('/import', canManage, validate({ body: importStructureSchema }), async (req, res) => {
  res.json(await importStructure(req.auth.organisationId, req.body));
});
