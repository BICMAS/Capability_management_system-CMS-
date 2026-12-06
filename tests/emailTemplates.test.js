import { describe, it, expect } from 'vitest';
import { escapeHtml, organisationProvisionedEmail, userInviteEmail } from '../src/lib/emailTemplates.js';

const organisation = {
  name: 'Acme & Sons',
  reference: 'AS-1234-B5',
  slug: 'acme-sons',
  tierLabel: 'Standard',
  entitlements: ['L&D Library', 'Reports'],
};
const link = 'https://app.example.com/set-password?token=abc_123';

describe('escapeHtml', () => {
  it('escapes markup characters', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  });
});

describe('organisationProvisionedEmail', () => {
  const mail = organisationProvisionedEmail({ firstName: 'Ada', organisation, link, ttlHours: 72 });

  it('has a subject, plain text and HTML', () => {
    expect(mail.subject).toBe('Acme & Sons is ready on BICMAS');
    expect(mail.text).toContain('Hi Ada,');
    expect(mail.text).toContain('Tenant ID: AS-1234-B5');
    expect(mail.text).toContain('Features: L&D Library, Reports');
    expect(mail.text).toContain(link);
    expect(mail.text).toContain('expires in 3 days');
    expect(mail.html).toContain('<!doctype html>');
    expect(mail.html).toContain(`href="${link}"`);
  });

  it('escapes names in the HTML', () => {
    expect(mail.html).toContain('Acme &amp; Sons');
    expect(mail.html).not.toContain('Acme & Sons');
    const evil = organisationProvisionedEmail({
      firstName: '<script>x</script>',
      organisation,
      link,
      ttlHours: 5,
    });
    expect(evil.html).not.toContain('<script>');
    expect(evil.text).toContain('expires in 5 hours');
  });

  it('leaves out plan and features when there are none', () => {
    const bare = organisationProvisionedEmail({
      firstName: 'Ada',
      organisation: { ...organisation, tierLabel: null, entitlements: [] },
      link,
      ttlHours: 72,
    });
    expect(bare.text).not.toContain('Plan:');
    expect(bare.text).not.toContain('Features:');
  });
});

describe('userInviteEmail', () => {
  it('mentions the role when given', () => {
    const mail = userInviteEmail({
      firstName: 'Bo',
      organisationName: 'Acme',
      roleName: 'HR Manager',
      link,
      ttlHours: 72,
    });
    expect(mail.subject).toBe("You're invited to Acme on BICMAS");
    expect(mail.text).toContain('as HR Manager');
    expect(mail.html).toContain('Set your password');
  });
});
