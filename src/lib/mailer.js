import nodemailer from 'nodemailer';
import { env } from '../config/env.js';
import { logger } from './logger.js';

// Without SMTP_URL (local dev), emails are not sent; their content is logged instead.
const transport = env.SMTP_URL ? nodemailer.createTransport(env.SMTP_URL) : null;

/** Sends an email. Throws if the SMTP server rejects it. */
export async function sendMail({ to, subject, text, html }) {
  if (!transport) {
    logger.info({ to, subject, text }, 'SMTP_URL not set; email not sent');
    return;
  }
  await transport.sendMail({ from: env.MAIL_FROM, to, subject, text, html });
}
