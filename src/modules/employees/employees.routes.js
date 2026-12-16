import { Router } from 'express';

import { validate } from '../../middleware/validate.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import {
  idParams,
  createEmployeeSchema,
  updateEmployeeSchema,
  removeEmployeeSchema,
  importSchema,
  listEmployeesQuery,
} from './employees.schemas.js';
import * as controller from './employees.controller.js';

// Employees of the signed-in user's organisation. With employee approvals on, new employees,
// imports, job role / department / mapping changes and removals answer 409 APPROVAL_REQUIRED:
// submit them to /employee-changes instead.
export const employeeRouter = Router();
employeeRouter.use(authenticate);

const canView = requirePermission('employees.view');
const canManage = requirePermission('employees.manage');

// GET /api/v1/employees?search=&departmentId=&jobRoleId=&managerId=&mappingStatus=&status=&page=&pageSize=
//   -> { employees, total, page, pageSize, summary }
employeeRouter.get('/', canView, validate({ query: listEmployeesQuery }), controller.list);

// POST /api/v1/employees/import  { rows: [...], dryRun? } -> { valid, rows, errors, created? }
employeeRouter.post('/import', canManage, validate({ body: importSchema }), controller.importRows);

// GET /api/v1/employees/:id -> { employee }
employeeRouter.get('/:id', canView, validate({ params: idParams }), controller.get);

// POST /api/v1/employees -> 201 { employee }
employeeRouter.post('/', canManage, validate({ body: createEmployeeSchema }), controller.create);

// PATCH /api/v1/employees/:id -> { employee }
employeeRouter.patch(
  '/:id',
  canManage,
  validate({ params: idParams, body: updateEmployeeSchema }),
  controller.update,
);

// POST /api/v1/employees/:id/remove  { reason, lastWorkingDay } -> { employee }
employeeRouter.post(
  '/:id/remove',
  canManage,
  validate({ params: idParams, body: removeEmployeeSchema }),
  controller.remove,
);
