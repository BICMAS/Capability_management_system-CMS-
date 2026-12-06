/**
 * Seeds a fully set-up organisation for development and testing: an active, provisioned
 * organisation with its built-in "Organisation Admin" role and an admin who has already set a
 * password (so the organisation shows as "active", not "mfa_pending"). No email is sent.
 *
 * Usage:
 *   npm run seed:org-admin
 *   npm run seed:org-admin -- --org "Demo Corp" --slug demo-corp --email admin@demo-corp.test --name "Dana Admin" --tier STANDARD
 *
 * The password comes from SEED_ORG_ADMIN_PASSWORD, or is prompted for, so it never appears in
 * shell history. Running it again is safe: an existing organisation (by slug) is kept and the
 * admin's password is reset.
 */
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

import { prisma } from '../src/lib/prisma.js';
import { hashPassword } from '../src/lib/password.js';
import { ORG_ADMIN_ROLE_NAME } from '../src/lib/permissions.js';
import { generateReference } from '../src/lib/tenantReference.js';
import { SUBSCRIPTION_TIER_KEYS, defaultFeaturesFor } from '../src/lib/subscriptionTiers.js';

const { values } = parseArgs({
  options: {
    org: { type: 'string', default: 'Demo Corp' },
    slug: { type: 'string', default: 'demo-corp' },
    email: { type: 'string', default: process.env.SEED_ORG_ADMIN_EMAIL || 'admin@demo-corp.test' },
    name: { type: 'string', default: 'Dana Admin' },
    tier: { type: 'string', default: 'ENTERPRISE_PLUS' },
  },
});

async function readPassword() {
  if (process.env.SEED_ORG_ADMIN_PASSWORD) return process.env.SEED_ORG_ADMIN_PASSWORD;
  const rl = createInterface({ input: stdin, output: stdout });
  const answer = await rl.question('Admin password (min 12 characters): ');
  rl.close();
  return answer;
}

async function uniqueReference(tx, name) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const reference = generateReference(name);
    if (!(await tx.organisation.findUnique({ where: { reference }, select: { id: true } }))) return reference;
  }
  throw new Error('Could not allocate a tenant ID; run again');
}

async function main() {
  const email = values.email.trim().toLowerCase();
  const slug = values.slug.trim().toLowerCase();
  if (!SUBSCRIPTION_TIER_KEYS.includes(values.tier)) {
    throw new Error(`--tier must be one of ${SUBSCRIPTION_TIER_KEYS.join(', ')}`);
  }
  const [firstName, ...rest] = values.name.trim().split(/\s+/);
  const lastName = rest.join(' ') || 'Admin';

  const password = await readPassword();
  if (!password || password.length < 12) throw new Error('Password must be at least 12 characters');
  const passwordHash = await hashPassword(password);

  const result = await prisma.$transaction(async (tx) => {
    let organisation = await tx.organisation.findUnique({ where: { slug } });
    const createdOrg = !organisation;
    if (!organisation) {
      organisation = await tx.organisation.create({
        data: {
          name: values.org,
          reference: await uniqueReference(tx, values.org),
          slug,
          subscriptionTier: values.tier,
          features: defaultFeaturesFor(values.tier),
          status: 'ACTIVE',
          provisionedAt: new Date(),
        },
      });
    } else if (organisation.status !== 'ACTIVE' || !organisation.isActive) {
      organisation = await tx.organisation.update({
        where: { id: organisation.id },
        data: { status: 'ACTIVE', isActive: true, provisionedAt: organisation.provisionedAt ?? new Date() },
      });
    }

    const role =
      (await tx.role.findFirst({ where: { organisationId: organisation.id, isSystem: true } })) ??
      (await tx.role.create({
        data: {
          organisationId: organisation.id,
          name: ORG_ADMIN_ROLE_NAME,
          description: 'Full access to this organisation.',
          isSystem: true,
        },
      }));

    const existing = await tx.user.findUnique({ where: { email } });
    if (existing && existing.organisationId !== organisation.id) {
      throw new Error(`${email} already belongs to another organisation (or is a super admin)`);
    }
    const user = existing
      ? await tx.user.update({
          where: { id: existing.id },
          data: { passwordHash, roleId: role.id, isActive: true },
        })
      : await tx.user.create({
          data: {
            email,
            firstName,
            lastName,
            organisationId: organisation.id,
            roleId: role.id,
            passwordHash,
          },
        });

    // Registration is complete, so any outstanding set-password links are spent.
    await tx.passwordSetupToken.updateMany({
      where: { userId: user.id, usedAt: null },
      data: { usedAt: new Date() },
    });

    return { organisation, user, createdOrg, createdUser: !existing };
  });

  const { organisation, user } = result;
  stdout.write(
    [
      `${result.createdOrg ? 'Created' : 'Kept'} organisation: ${organisation.name} (${organisation.reference}, slug ${organisation.slug}, ${organisation.subscriptionTier})`,
      `${result.createdUser ? 'Created' : 'Updated'} admin: ${user.email} (password set, role ${ORG_ADMIN_ROLE_NAME})`,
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
