import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';

vi.mock('../src/lib/prisma.js', () => ({ prisma: { $disconnect: vi.fn() } }));
vi.mock('../src/lib/mailer.js', () => ({ sendMail: vi.fn() }));

const { createApp } = await import('../src/app.js');
const { aiRouter } = await import('../src/modules/ai/ai.routes.js');
const { AI_OPERATIONS, answerSchemaFor } = await import('../src/modules/ai/ai.openapi.js');

const app = createApp();

/** The AI router's own routes, as OpenAPI paths. */
function routerPaths() {
  return aiRouter.stack
    .filter((layer) => layer.route)
    .map(
      (layer) =>
        `${Object.keys(layer.route.methods)[0].toUpperCase()} ${layer.route.path.replace(/:(\w+)/g, '{$1}')}`,
    );
}

/** Every $ref in the document. */
function refs(node, out = []) {
  if (Array.isArray(node)) node.forEach((n) => refs(n, out));
  else if (node && typeof node === 'object') {
    if (typeof node.$ref === 'string') out.push(node.$ref);
    Object.values(node).forEach((n) => refs(n, out));
  }
  return out;
}

describe('GET /api/ai/v1/openapi.json (BE-090)', () => {
  it('is served without signing in, as OpenAPI 3.1', async () => {
    const res = await request(app).get('/api/ai/v1/openapi.json');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.headers['cache-control']).toBe('public, max-age=300');
    expect(res.body.openapi).toBe('3.1.0');
    expect(res.body.servers).toEqual([{ url: '/api/ai/v1' }]);
    expect(res.body.security).toEqual([{ bearerAuth: [] }]);
    expect(res.body.components.securitySchemes.bearerAuth).toMatchObject({ type: 'http', scheme: 'bearer' });
  });

  it('describes every route of the AI router, and nothing else', async () => {
    const { body } = await request(app).get('/api/ai/v1/openapi.json');
    const documented = Object.entries(body.paths).flatMap(([path, item]) =>
      Object.keys(item).map((method) => `${method.toUpperCase()} ${path}`),
    );
    expect(documented.sort()).toEqual(routerPaths().sort());
  });

  it('needs a sign-in token for everything but itself, the signing keys and the token endpoints', async () => {
    const { body } = await request(app).get('/api/ai/v1/openapi.json');
    const open = [
      'GET /openapi.json',
      'GET /.well-known/jwks.json',
      'POST /oauth/token',
      'POST /talent/invites/{invite_token}/session',
    ];
    for (const [path, item] of Object.entries(body.paths)) {
      const [[method, op]] = Object.entries(item);
      if (open.includes(`${method.toUpperCase()} ${path}`)) {
        expect(op.security).toEqual([]);
        continue;
      }
      expect(op.security, path).toBeUndefined(); // the document-wide bearer token applies
      expect(op.responses['401'], path).toBeDefined();
      expect(op.summary, path).toMatch(/^BE-\d{3}/);
    }
    const res = await request(app).get('/api/ai/v1/me');
    expect(res.status).toBe(401);
  });

  it('has a schema for every reference, and the path and query parameters the routes read', async () => {
    const { body } = await request(app).get('/api/ai/v1/openapi.json');
    for (const ref of refs(body)) {
      expect(body.components.schemas[ref.replace('#/components/schemas/', '')], ref).toBeDefined();
    }
    const catalogue = body.paths['/learning/catalogue'].get.parameters;
    expect(catalogue.map((p) => [p.name, p.in, p.required])).toEqual([
      ['skill_id', 'query', false],
      ['status', 'query', false],
      ['updated_since', 'query', false],
      ['limit', 'query', false],
      ['cursor', 'query', false],
    ]);
    expect(body.paths['/skills/{skillId}'].get.parameters).toEqual([
      expect.objectContaining({ name: 'skillId', in: 'path', required: true }),
    ]);
    expect(
      body.paths['/development-plans'].get.parameters.find((p) => p.name === 'employee_id').required,
    ).toBe(true);
    expect(body.paths['/files/{id}/content'].get.responses['200'].content).toHaveProperty(
      'application/octet-stream',
    );
  });

  it('marks exactly the routes a service token may call, with their scope', async () => {
    const { SERVICE_ROUTES } = await import('../src/modules/ai/ai.routes.js');
    const { body } = await request(app).get('/api/ai/v1/openapi.json');
    const marked = Object.entries(body.paths).flatMap(([path, item]) =>
      Object.entries(item)
        .filter(([, op]) => op['x-bcms-service-scope'])
        .map(([method, op]) => [
          method.toUpperCase(),
          path.replace(/\{[^}]+\}/g, 'x'),
          op['x-bcms-service-scope'],
        ]),
    );
    expect(marked).toHaveLength(SERVICE_ROUTES.length);
    for (const [method, path, scope] of marked) {
      expect(
        SERVICE_ROUTES.some((r) => r.method === method && r.path.test(path) && r.scope === scope),
        path,
      ).toBe(true);
    }
  });

  it('finds the schema for an answer by its URL', () => {
    const id = 'c0000000-0000-4000-8000-000000000001';
    const page = (url) =>
      answerSchemaFor('GET', url)?.shape?.items ? 'page' : answerSchemaFor('GET', url) ? 'one' : null;
    expect(page(`/api/ai/v1/roles/${id}/profile?version=x`)).toBe('one');
    expect(page(`/api/ai/v1/roles?status=published`)).toBe('page');
    expect(page(`/api/ai/v1/skills/ref%3ASCTY`)).toBe('one');
    expect(answerSchemaFor('GET', '/api/ai/v1/nothing-here')).toBeNull();
    expect(answerSchemaFor('POST', '/api/ai/v1/me')).toBeNull();
    expect(answerSchemaFor('POST', '/api/ai/v1/oauth/token')).not.toBeNull();
    expect(answerSchemaFor('GET', '/api/ai/v1/oauth/token')).toBeNull();
    expect(AI_OPERATIONS.filter((op) => !op.answer).map((op) => op.id)).toEqual(['BE-090', 'BE-071']);
  });
});
