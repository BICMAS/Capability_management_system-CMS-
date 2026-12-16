/**
 * Seeds a sample team for the Manager Hub, for development and testing. In an existing
 * organisation it creates (or refreshes):
 *   - the "IT Infrastructure" department and a "Platform Engineer" job role with a skills profile
 *   - an employee record for the manager, linked to their sign-in account
 *   - three direct reports with different capability states:
 *       Marcus Chen      verified, with gaps (critical and moderate)
 *       Elena Rodriguez  self-assessed, waiting for the manager to verify
 *       Priya Natarajan  not assessed yet
 *
 * Usage (after npm run seed:org-admin):
 *   npm run seed:team
 *   npm run seed:team -- --org demo-corp --manager admin@demo-corp.test
 *
 * Running it again resets the sample team to this starting state.
 */
import { parseArgs } from 'node:util';
import { stdout } from 'node:process';

import { prisma } from '../src/lib/prisma.js';
import { skillKeyOf } from '../src/lib/skillKey.js';

const { values } = parseArgs({
  options: {
    org: { type: 'string', default: 'demo-corp' },
    manager: { type: 'string', default: process.env.SEED_ORG_ADMIN_EMAIL || 'admin@demo-corp.test' },
  },
});

const SKILLS = [
  { name: 'Microservices Design', category: 'Engineering', requiredLevel: 5 },
  { name: 'Cloud Infrastructure Design', category: 'Engineering', requiredLevel: 4 },
  { name: 'Cross-team Collaboration', category: 'Behavioural', requiredLevel: 4 },
  { name: 'Incident Response', category: 'Operations', requiredLevel: 3 },
];

const REPORTS = [
  {
    code: 'SEED-102',
    name: 'Marcus Chen',
    // Verified levels: gaps of 2 (critical) and 1 (moderate x2); incident response met.
    verified: {
      'Microservices Design': 3,
      'Cloud Infrastructure Design': 3,
      'Cross-team Collaboration': 3,
      'Incident Response': 4,
    },
  },
  {
    code: 'SEED-103',
    name: 'Elena Rodriguez',
    selfAssessed: {
      'Microservices Design': 4,
      'Cloud Infrastructure Design': 4,
      'Cross-team Collaboration': 5,
      'Incident Response': 3,
    },
  },
  { code: 'SEED-104', name: 'Priya Natarajan' },
];

async function main() {
  const organisation = await prisma.organisation.findUnique({ where: { slug: values.org } });
  if (!organisation)
    throw new Error(`No organisation with slug "${values.org}". Run npm run seed:org-admin first.`);
  const managerUser = await prisma.user.findUnique({ where: { email: values.manager.trim().toLowerCase() } });
  if (!managerUser || managerUser.organisationId !== organisation.id) {
    throw new Error(`${values.manager} is not a user in ${organisation.name}`);
  }
  const organisationId = organisation.id;
  const domain = `${values.org}.test`;

  await prisma.$transaction(async (tx) => {
    const department =
      (await tx.department.findFirst({ where: { organisationId, name: 'IT Infrastructure' } })) ??
      (await tx.department.create({
        data: { organisationId, name: 'IT Infrastructure', shortName: 'IT Infra', isCore: true },
      }));

    const role = await tx.jobRole.upsert({
      where: { departmentId_title: { departmentId: department.id, title: 'Platform Engineer' } },
      update: { status: 'PUBLISHED', isActive: true, profileGeneratedAt: new Date() },
      create: {
        organisationId,
        departmentId: department.id,
        title: 'Platform Engineer',
        overview: 'Designs, builds and runs the infrastructure our services depend on.',
        status: 'PUBLISHED',
        profileGeneratedAt: new Date(),
      },
    });
    await tx.jobRoleSkill.deleteMany({ where: { jobRoleId: role.id } });
    await tx.jobRoleSkill.createMany({
      data: SKILLS.map((s, i) => ({ ...s, jobRoleId: role.id, sortOrder: i, isApproved: true })),
    });

    const managerFields = {
      fullName: `${managerUser.firstName} ${managerUser.lastName}`,
      departmentId: department.id,
      userId: managerUser.id,
      mappingStatus: 'UNMAPPED',
      removedAt: null,
    };
    const manager = await tx.employee.upsert({
      where: { organisationId_email: { organisationId, email: managerUser.email } },
      update: managerFields,
      create: { ...managerFields, organisationId, employeeCode: 'SEED-101', email: managerUser.email },
    });

    for (const report of REPORTS) {
      const email = `${report.name.toLowerCase().replace(/\s+/g, '.')}@${domain}`;
      const fields = {
        fullName: report.name,
        departmentId: department.id,
        jobRoleId: role.id,
        managerId: manager.id,
        mappingStatus: 'ALIGNED',
        removedAt: null,
      };
      const employee = await tx.employee.upsert({
        where: { organisationId_employeeCode: { organisationId, employeeCode: report.code } },
        update: { ...fields, email },
        create: { ...fields, organisationId, employeeCode: report.code, email },
      });

      await tx.employeeCapability.deleteMany({ where: { employeeId: employee.id } });
      const lastWeek = new Date(Date.now() - 7 * 24 * 3600 * 1000);
      const yesterday = new Date(Date.now() - 24 * 3600 * 1000);
      const rows = SKILLS.map((skill) => {
        const verified = report.verified?.[skill.name];
        const self = report.selfAssessed?.[skill.name];
        if (verified === undefined && self === undefined) return null;
        return {
          organisationId,
          employeeId: employee.id,
          skillKey: skillKeyOf(skill),
          skillName: skill.name,
          ...(verified !== undefined && {
            selfAssessedLevel: verified,
            selfAssessedAt: lastWeek,
            verifiedLevel: verified,
            verifiedAt: yesterday,
            verifiedById: managerUser.id,
          }),
          ...(self !== undefined && { selfAssessedLevel: self, selfAssessedAt: yesterday }),
        };
      }).filter(Boolean);
      if (rows.length) await tx.employeeCapability.createMany({ data: rows });
    }
  });

  stdout.write(
    [
      `Team ready in ${organisation.name}: ${values.manager} manages ${REPORTS.length} Platform Engineers in IT Infrastructure.`,
      'Marcus Chen: verified with gaps. Elena Rodriguez: awaiting verification. Priya Natarajan: not assessed.',
      '',
    ].join('\n'),
  );
}

main()
  .catch((err) => {
    process.stderr.write(`Error: ${err.message}\n`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
