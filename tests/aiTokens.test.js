import { generateKeyPairSync, createPublicKey } from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/prisma.js', () => ({ prisma: { $disconnect: vi.fn() } }));
vi.mock('../src/lib/mailer.js', () => ({ sendMail: vi.fn() }));

/** A new EC P-256 private key as PEM, with "\n" escapes as it would sit in Railway's settings. */
function ecKey() {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return privateKey.export({ type: 'pkcs8', format: 'pem' }).replace(/\n/g, '\\n');
}

// Each test loads BCMS afresh with its own settings, which takes a few seconds.
vi.setConfig({ testTimeout: 30_000 });

/** BCMS loaded with these settings (the settings are read once, when BCMS starts). */
async function bcmsWith(settings, { withApp = false } = {}) {
  vi.resetModules();
  for (const [name, value] of Object.entries(settings)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  const tokens = await import('../src/lib/aiTokens.js');
  if (!withApp) return tokens;
  const { createApp } = await import('../src/app.js');
  return { ...tokens, app: createApp() };
}

afterEach(() => {
  delete process.env.AI_SIGNING_KEY;
  delete process.env.AI_SIGNING_KEY_PREVIOUS;
});

describe('GET /api/ai/v1/.well-known/jwks.json (BE-001)', () => {
  it('is empty, without signing in, until a key is set', async () => {
    const { app, aiSigningAvailable, signAiToken } = await bcmsWith(
      { AI_SIGNING_KEY: undefined },
      { withApp: true },
    );
    const res = await request(app).get('/api/ai/v1/.well-known/jwks.json');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ keys: [] });
    expect(res.headers['cache-control']).toBe('public, max-age=600');
    expect(aiSigningAvailable()).toBe(false);
    expect(() => signAiToken({ subject: 'x', audience: 'a', seconds: 60 })).toThrow(
      expect.objectContaining({ statusCode: 503, code: 'AI_TOKENS_UNAVAILABLE' }),
    );
  });

  it("publishes the key's public half, and tokens it signs check out against it", async () => {
    const { app, signAiToken, verifyAiToken } = await bcmsWith(
      { AI_SIGNING_KEY: ecKey() },
      { withApp: true },
    );
    const { body } = await request(app).get('/api/ai/v1/.well-known/jwks.json');
    expect(body.keys).toHaveLength(1);
    const [jwk] = body.keys;
    expect(jwk).toMatchObject({ kty: 'EC', crv: 'P-256', use: 'sig', alg: 'ES256' });
    expect(jwk).not.toHaveProperty('d'); // never the private part

    const token = signAiToken({
      subject: 'user-1',
      audience: 'cfp-ai',
      seconds: 300,
      claims: { tenant_id: 'org-1' },
    });
    const header = jwt.decode(token, { complete: true }).header;
    expect(header).toEqual({ alg: 'ES256', typ: 'JWT', kid: jwk.kid });
    // As the AI service checks it: with the published key only.
    const claims = jwt.verify(token, createPublicKey({ key: jwk, format: 'jwk' }), {
      algorithms: ['ES256'],
      issuer: 'bcms',
      audience: 'cfp-ai',
    });
    expect(claims).toMatchObject({ sub: 'user-1', tenant_id: 'org-1', iss: 'bcms', aud: 'cfp-ai' });
    expect(claims.exp - claims.iat).toBe(300);
    expect(verifyAiToken(token, 'cfp-ai').sub).toBe('user-1');
    expect(() => verifyAiToken(token, 'something-else')).toThrow(/audience/);
  });

  it('keeps the previous key published and accepted, but signs only with the current one', async () => {
    const old = await bcmsWith({ AI_SIGNING_KEY: ecKey() });
    const oldToken = old.signAiToken({ subject: 'user-1', audience: 'cfp-ai', seconds: 300 });
    const oldKid = old.aiJwks().keys[0].kid;

    const now = await bcmsWith({
      AI_SIGNING_KEY: ecKey(),
      AI_SIGNING_KEY_PREVIOUS: process.env.AI_SIGNING_KEY,
    });
    const kids = now.aiJwks().keys.map((k) => k.kid);
    expect(kids).toHaveLength(2);
    expect(kids[1]).toBe(oldKid);
    expect(now.verifyAiToken(oldToken, 'cfp-ai').sub).toBe('user-1');
    const fresh = now.signAiToken({ subject: 'user-2', audience: 'cfp-ai', seconds: 60 });
    expect(jwt.decode(fresh, { complete: true }).header.kid).toBe(kids[0]);
  });

  it("never accepts people's own sign-in tokens or other signers", async () => {
    const { verifyAiToken, signAiToken } = await bcmsWith({ AI_SIGNING_KEY: ecKey() });
    const { signAccessToken } = await import('../src/lib/jwt.js');
    const session = signAccessToken({ id: 'user-1', organisationId: 'org-1' });
    expect(() => verifyAiToken(session, 'cfp-ai')).toThrow();
    const stranger = jwt.sign({}, generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey, {
      algorithm: 'ES256',
      keyid: jwt.decode(signAiToken({ subject: 'x', audience: 'cfp-ai', seconds: 60 }), { complete: true })
        .header.kid,
      issuer: 'bcms',
      audience: 'cfp-ai',
      subject: 'user-1',
    });
    expect(() => verifyAiToken(stranger, 'cfp-ai')).toThrow(/signature/);
  });

  it('stops BCMS at startup when the key is not an EC P-256 private key', async () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
      type: 'pkcs8',
      format: 'pem',
    });
    for (const [value, message] of [
      ['not a key', 'AI_SIGNING_KEY is not a valid PEM private key'],
      [rsa, 'AI_SIGNING_KEY must be an EC P-256 key (ES256)'],
    ]) {
      const { checkAiSigningKeys } = await bcmsWith({ AI_SIGNING_KEY: value });
      expect(() => checkAiSigningKeys()).toThrow(message);
    }
  });
});
