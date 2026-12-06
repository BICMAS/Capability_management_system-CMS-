import * as structureService from './structure.service.js';

export async function overview(req, res) {
  res.json(await structureService.getOverview(req.auth.organisationId));
}

export async function listDepartments(req, res) {
  const departments = await structureService.listDepartments(req.auth.organisationId, req.validated.query);
  res.json({ departments });
}

export async function exportDepartments(req, res) {
  const csv = await structureService.exportDepartmentsCsv(req.auth.organisationId);
  const date = new Date().toISOString().slice(0, 10);
  res.type('text/csv; charset=utf-8').attachment(`departments-${date}.csv`).send(`\uFEFF${csv}`); // BOM so Excel reads UTF-8 names correctly
}

export async function getDepartment(req, res) {
  const department = await structureService.getDepartment(req.auth.organisationId, req.validated.params.id);
  res.json({ department });
}

export async function createDepartment(req, res) {
  const department = await structureService.createDepartment(req.auth.organisationId, req.body);
  req.log.info(
    { departmentId: department.id, organisationId: req.auth.organisationId },
    'Department created',
  );
  res.status(201).json({ department });
}

export async function updateDepartment(req, res) {
  const department = await structureService.updateDepartment(
    req.auth.organisationId,
    req.validated.params.id,
    req.body,
  );
  res.json({ department });
}

export async function deleteDepartment(req, res) {
  await structureService.deleteDepartment(req.auth.organisationId, req.validated.params.id);
  req.log.info({ departmentId: req.validated.params.id }, 'Department deleted');
  res.status(204).end();
}
