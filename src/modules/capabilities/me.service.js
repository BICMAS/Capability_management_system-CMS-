/** An employee's own capabilities: their role's skills and their self-assessment. */
import { employeeForUser, recordLevels, withCapabilities } from './capabilities.service.js';

const selfSelect = {
  id: true,
  employeeCode: true,
  fullName: true,
  jobRoleId: true,
  jobRole: { select: { id: true, title: true } },
  manager: { select: { id: true, fullName: true } },
};

export async function getMyCapabilities(auth) {
  const [me] = await withCapabilities([await employeeForUser(auth, selfSelect)]);
  const { jobRoleId: _jobRoleId, ...rest } = me;
  return rest;
}

/** Submitting a self-assessment puts those skills into the manager's verification queue. */
export async function submitSelfAssessment(auth, skills) {
  const employee = await employeeForUser(auth, selfSelect);
  await recordLevels({
    organisationId: auth.organisationId,
    employee,
    entries: skills.map((s) => ({ skillKey: s.skillKey, level: s.level })),
    kind: 'self',
  });
  return getMyCapabilities(auth);
}
