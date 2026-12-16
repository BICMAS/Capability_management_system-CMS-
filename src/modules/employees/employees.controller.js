import * as service from './employees.service.js';
import { AppError } from '../../utils/AppError.js';

const approvalRequired = () =>
  new AppError(
    409,
    'APPROVAL_REQUIRED',
    'This organisation approves employee changes: submit it to POST /api/v1/employee-changes',
  );

export async function list(req, res) {
  res.json(await service.listEmployees(req.auth.organisationId, req.validated.query));
}

export async function get(req, res) {
  res.json({ employee: await service.getEmployee(req.auth.organisationId, req.validated.params.id) });
}

export async function create(req, res) {
  const orgId = req.auth.organisationId;
  if (await service.approvalsOn(orgId)) throw approvalRequired();
  const employee = await service.createEmployee(orgId, req.body);
  req.log.info({ employeeId: employee.id }, 'Employee created');
  res.status(201).json({ employee });
}

export async function update(req, res) {
  const orgId = req.auth.organisationId;
  if (service.isMappingChange(req.body) && (await service.approvalsOn(orgId))) throw approvalRequired();
  res.json({ employee: await service.updateEmployee(orgId, req.validated.params.id, req.body) });
}

export async function remove(req, res) {
  const orgId = req.auth.organisationId;
  if (await service.approvalsOn(orgId)) throw approvalRequired();
  const employee = await service.removeEmployee(orgId, req.validated.params.id, req.body);
  req.log.info({ employeeId: employee.id }, 'Employee removed');
  res.json({ employee });
}

export async function importRows(req, res) {
  const orgId = req.auth.organisationId;
  if (!req.body.dryRun && (await service.approvalsOn(orgId))) throw approvalRequired();
  const result = await service.importEmployees(orgId, req.body);
  if (result.created) req.log.info({ created: result.created }, 'Employees imported');
  res.status(result.created ? 201 : 200).json(result);
}
