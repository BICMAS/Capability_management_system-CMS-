/**
 * Creates (or resets the password of) a platform super admin. Super admins belong to no
 * organisation; they create organisations, and each new organisation's admin is invited by email.
 * There is no sign-up endpoint, so this is how the first account is made.
 *
 * Usage:
 *   npm run user:create-super-admin -- --email admin@example.com --first Ada --last Admin
 *
 * The password is read from the ADMIN_PASSWORD environment variable, or prompted for,
 * so it never appears in shell history.
 */
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

import { prisma } from '../src/lib/prisma.js';
import { hashPassword } from '../src/lib/password.js';

const { values } = parseArgs({
  options: {
    email: { type: 'string' },
    first: { type: 'string', default: 'Super' },
    last: { type: 'string', default: 'Admin' },
  },
});

async function readPassword() {
  if (process.env.ADMIN_PASSWORD) return process.env.ADMIN_PASSWORD;
  const rl = createInterface({ input: stdin, output: stdout });
  const answer = await rl.question('Password (min 12 characters): ');
  rl.close();
  return answer;
}

async function main() {
  if (!values.email) throw new Error('--email is required');
  const email = values.email.trim().toLowerCase();

  const existing = await prisma.user.findUnique({ where: { email }, select: { isSuperAdmin: true } });
  if (existing && !existing.isSuperAdmin) {
    throw new Error(`${email} is an organisation user; use a different email for the super admin`);
  }

  const password = await readPassword();
  if (!password || password.length < 12) throw new Error('Password must be at least 12 characters');

  const passwordHash = await hashPassword(password);
  const user = await prisma.user.upsert({
    where: { email },
    update: { passwordHash, isActive: true },
    create: {
      email,
      passwordHash,
      firstName: values.first,
      lastName: values.last,
      isSuperAdmin: true,
    },
  });

  stdout.write(`Super admin ready: ${user.email}\n`);
}

main()
  .catch((err) => {
    process.stderr.write(`Error: ${err.message}\n`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
