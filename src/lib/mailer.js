import nodemailer from 'nodemailer';
import { env } from '../config/env.js';
import { logger } from './logger.js';

// Without SMTP_URL (local dev), emails are not sent; their content is logged instead.
// Short timeouts, so a blocked or unreachable SMTP server fails the send (the invite can be
// resent) instead of holding the API request open for minutes.
const transport = env.SMTP_URL
  ? nodemailer.createTransport(env.SMTP_URL, {
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    })
  : null;

export const mailEnabled = Boolean(transport);

/** Sends an email. Throws if the SMTP server rejects it or cannot be reached. */
export async function sendMail({ to, subject, text, html }) {
  if (!transport) {
    logger.info({ to, subject, text }, 'SMTP_URL not set; email not sent');
    return;
  }
  await transport.sendMail({ from: env.MAIL_FROM, to, subject, text, html });
}

/** Connects and signs in to the SMTP server without sending anything. Throws on failure. */
export async function verifyMail() {
  if (!transport) throw new Error('SMTP_URL is not set');
  await transport.verify();
}
