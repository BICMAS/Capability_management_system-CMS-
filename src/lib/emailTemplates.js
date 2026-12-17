/**
 * Email content. Each template returns { subject, text, html }: a branded HTML body plus a
 * plain-text version for clients that do not show HTML. HTML uses tables and inline styles
 * because many email clients (Outlook in particular) ignore stylesheets and modern layout.
 */

const BRAND = Object.freeze({
  name: 'BICMAS',
  primary: '#1d3a8a',
  text: '#1f2937',
  muted: '#6b7280',
  border: '#e5e7eb',
  background: '#f4f6fb',
});

const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

/** Escapes text for HTML, so names typed into forms cannot inject markup into an email. */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function paragraph(text) {
  return `<p style="margin:0 0 16px;font-size:15px;line-height:24px;color:${BRAND.text};">${escapeHtml(text)}</p>`;
}

const button_ = (label, href) => button(label, href);

function button(label, href) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px;">
  <tr><td style="border-radius:6px;background:${BRAND.primary};">
    <a href="${escapeHtml(href)}" style="display:inline-block;padding:12px 24px;font-family:${FONT};font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:6px;">${escapeHtml(label)}</a>
  </td></tr>
</table>`;
}

/** A two-column list of label/value pairs, e.g. the organisation's tenant ID and plan. */
function detailsTable(rows) {
  const cells = rows
    .map(
      ([label, value]) => `<tr>
    <td style="padding:8px 12px;border-top:1px solid ${BRAND.border};font-size:13px;color:${BRAND.muted};white-space:nowrap;vertical-align:top;">${escapeHtml(label)}</td>
    <td style="padding:8px 12px;border-top:1px solid ${BRAND.border};font-size:14px;color:${BRAND.text};">${escapeHtml(value)}</td>
  </tr>`,
    )
    .join('\n');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px;border:1px solid ${BRAND.border};border-top:0;border-radius:6px;font-family:${FONT};">
${cells}
</table>`;
}

function layout({ preheader, heading, body, footer }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(heading)}</title>
</head>
<body style="margin:0;padding:0;background:${BRAND.background};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${BRAND.background};">
  <tr><td align="center" style="padding:32px 16px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;font-family:${FONT};">
      <tr><td style="padding:0 0 16px;font-size:20px;font-weight:700;letter-spacing:1px;color:${BRAND.primary};">${BRAND.name}</td></tr>
      <tr><td style="background:#ffffff;border:1px solid ${BRAND.border};border-radius:8px;padding:32px;">
        <h1 style="margin:0 0 20px;font-size:22px;line-height:30px;color:${BRAND.text};">${escapeHtml(heading)}</h1>
        ${body}
      </td></tr>
      <tr><td style="padding:16px 8px 0;font-size:12px;line-height:18px;color:${BRAND.muted};">${footer}</td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;
}

function expiryText(ttlHours) {
  return ttlHours % 24 === 0 ? `${ttlHours / 24} days` : `${ttlHours} hours`;
}

function linkFallback(link) {
  return `<p style="margin:0 0 8px;font-size:13px;line-height:20px;color:${BRAND.muted};">If the button does not work, copy this link into your browser:</p>
<p style="margin:0 0 16px;font-size:13px;line-height:20px;word-break:break-all;"><a href="${escapeHtml(link)}" style="color:${BRAND.primary};">${escapeHtml(link)}</a></p>`;
}

function standardFooter(ttlHours) {
  return escapeHtml(
    `This link works once and expires in ${expiryText(ttlHours)}. If you were not expecting this email, you can ignore it; no account is activated until the password is set.`,
  );
}

/**
 * Sent when a super admin provisions an organisation: tells its first admin the organisation is
 * ready and links to the set-password page.
 *
 * organisation: { name, reference, slug, tierLabel, entitlements: [label] }
 */
export function organisationProvisionedEmail({ firstName, organisation, link, ttlHours }) {
  const details = [
    ['Organisation', organisation.name],
    ['Tenant ID', organisation.reference],
    ['Tenant URL', organisation.slug],
    organisation.tierLabel ? ['Plan', organisation.tierLabel] : null,
    organisation.entitlements?.length ? ['Features', organisation.entitlements.join(', ')] : null,
  ].filter(Boolean);

  const subject = `${organisation.name} is ready on ${BRAND.name}`;
  const intro = `${organisation.name} has been set up on ${BRAND.name}, and you are its administrator.`;
  const next = 'Set your password to activate your account. You can then create roles and invite your team.';

  const text = [
    `Hi ${firstName},`,
    '',
    intro,
    '',
    ...details.map(([label, value]) => `${label}: ${value}`),
    '',
    next,
    link,
    '',
    `This link works once and expires in ${expiryText(ttlHours)}.`,
    'If you were not expecting this email, you can ignore it.',
  ].join('\n');

  const html = layout({
    preheader: `Activate your administrator account for ${organisation.name}.`,
    heading: 'Your organisation is ready',
    body: [
      paragraph(`Hi ${firstName},`),
      paragraph(intro),
      detailsTable(details),
      paragraph(next),
      button('Set your password', link),
      linkFallback(link),
    ].join('\n'),
    footer: standardFooter(ttlHours),
  });

  return { subject, text, html };
}

/** Sent when an organisation admin invites someone into their organisation. */
export function userInviteEmail({ firstName, organisationName, roleName, link, ttlHours }) {
  const subject = `You're invited to ${organisationName} on ${BRAND.name}`;
  const intro = roleName
    ? `You have been invited to join ${organisationName} on ${BRAND.name} as ${roleName}.`
    : `You have been invited to join ${organisationName} on ${BRAND.name}.`;
  const next = 'Set your password to activate your account.';

  const text = [
    `Hi ${firstName},`,
    '',
    intro,
    next,
    link,
    '',
    `This link works once and expires in ${expiryText(ttlHours)}.`,
    'If you were not expecting this email, you can ignore it.',
  ].join('\n');

  const html = layout({
    preheader: `Activate your account for ${organisationName}.`,
    heading: `Join ${organisationName}`,
    body: [
      paragraph(`Hi ${firstName},`),
      paragraph(intro),
      paragraph(next),
      button('Set your password', link),
      linkFallback(link),
    ].join('\n'),
    footer: standardFooter(ttlHours),
  });

  return { subject, text, html };
}

/** Sent from "Forgot password". Says nothing about the account beyond the name. */
export function passwordResetEmail({ firstName, link, ttlMinutes }) {
  const subject = `Reset your ${BRAND.name} password`;
  const intro = 'Someone asked to reset the password for your account. If it was you, choose a new password.';
  const expiry = `This link works once and expires in ${ttlMinutes} minutes. If you did not ask for this, you can ignore this email; your password stays the same.`;
  const text = [`Hi ${firstName},`, '', intro, link, '', expiry].join('\n');
  const html = layout({
    preheader: 'Choose a new password.',
    heading: 'Reset your password',
    body: [
      paragraph(`Hi ${firstName},`),
      paragraph(intro),
      button('Choose a new password', link),
      linkFallback(link),
    ].join('\n'),
    footer: escapeHtml(expiry),
  });
  return { subject, text, html };
}

/** The sign-in code sent after the password when the organisation requires it. */
export function signInCodeEmail({ firstName, code, ttlMinutes }) {
  const subject = `${code} is your ${BRAND.name} sign-in code`;
  const expiry = `The code expires in ${ttlMinutes} minutes. If you did not try to sign in, change your password.`;
  const text = [`Hi ${firstName},`, '', `Your sign-in code is ${code}.`, '', expiry].join('\n');
  const html = layout({
    preheader: `Your sign-in code is ${code}.`,
    heading: 'Your sign-in code',
    body: [
      paragraph(`Hi ${firstName},`),
      paragraph('Enter this code to finish signing in:'),
      `<p style="margin:0 0 24px;font-family:${FONT};font-size:32px;font-weight:700;letter-spacing:8px;color:${BRAND.text};">${escapeHtml(code)}</p>`,
    ].join('\n'),
    footer: escapeHtml(expiry),
  });
  return { subject, text, html };
}

/**
 * A general message: a greeting, paragraphs, an optional button and a footer line.
 * Used for candidate emails (application received, assessment and interview links, CV bank).
 */
export function simpleEmail({ subject, preheader, heading, firstName, paragraphs, button, footer }) {
  const text = [
    ...(firstName ? [`Hi ${firstName},`, ''] : []),
    ...paragraphs,
    ...(button ? ['', `${button.label}: ${button.link}`] : []),
    ...(footer ? ['', footer] : []),
  ].join('\n');
  const html = layout({
    preheader: preheader ?? paragraphs[0] ?? heading,
    heading,
    body: [
      ...(firstName ? [paragraph(`Hi ${firstName},`)] : []),
      ...paragraphs.map(paragraph),
      ...(button ? [button_(button.label, button.link), linkFallback(button.link)] : []),
    ].join('\n'),
    footer: escapeHtml(footer ?? ''),
  });
  return { subject, text, html };
}

/** A short message for checking the SMTP settings (`npm run mail:test`). */
export function testEmail() {
  const subject = `${BRAND.name} email test`;
  const text = `This is a test email from the ${BRAND.name} API. If you can read it, email delivery works.`;
  const html = layout({
    preheader: 'Email delivery works.',
    heading: 'Email delivery works',
    body: paragraph(text),
    footer: escapeHtml(`Sent by npm run mail:test at ${new Date().toISOString()}.`),
  });
  return { subject, text, html };
}
