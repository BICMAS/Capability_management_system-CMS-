/* eslint-disable no-console */
/**
 * Checks the SMTP settings: signs in to the SMTP server, then sends a short test email.
 *
 *   npm run mail:test -- you@example.com
 *
 * Add --provisioned to send a sample "organisation is ready" email instead, to see the design.
 */
import { verifyMail, sendMail } from '../src/lib/mailer.js';
import { organisationProvisionedEmail, testEmail } from '../src/lib/emailTemplates.js';
import { env } from '../src/config/env.js';

const args = process.argv.slice(2);
const to = args.find((a) => !a.startsWith('--'));
if (!to) {
  console.error('Usage: npm run mail:test -- you@example.com [--provisioned]');
  process.exit(1);
}

const message = args.includes('--provisioned')
  ? organisationProvisionedEmail({
      firstName: 'Sample',
      organisation: {
        name: 'Sample Organisation',
        reference: 'SO-1234-A12',
        slug: 'sample-organisation',
        tierLabel: 'Enterprise Plus',
        entitlements: ['L&D Library', 'Assessments', 'Reports'],
      },
      link: `${env.APP_URL}/set-password?token=sample-token-does-not-work`,
      ttlHours: env.INVITE_TTL_HOURS,
    })
  : testEmail();

try {
  await verifyMail();
  console.log('SMTP sign-in OK');
  await sendMail({ to, ...message });
  console.log(`Sent "${message.subject}" to ${to} from ${env.MAIL_FROM}`);
} catch (err) {
  console.error(`Email failed: ${err.message}`);
  process.exit(1);
}
