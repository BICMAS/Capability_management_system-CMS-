import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

vi.mock('../src/lib/prisma.js', () => ({
  prisma: { organisation: { findUnique: vi.fn() }, $disconnect: vi.fn() },
}));

const { prisma } = await import('../src/lib/prisma.js');
const { createApp } = await import('../src/app.js');
const app = createApp();

const rows = {
  acme: { slug: 'acme', name: 'Acme Corp', status: 'ACTIVE', isActive: true },
  globex: { slug: 'globex', name: 'Globex', status: 'ACTIVE', isActive: false },
  drafty: { slug: 'drafty', name: 'Drafty Ltd', status: 'DRAFT', isActive: true },
};

beforeEach(() => {
  prisma.organisation.findUnique.mockImplementation(async ({ where }) => rows[where.slug] ?? null);
});

describe('GET /api/v1/tenants/:slug (public)', () => {
  it('returns an active tenant without needing a login', async () => {
    const res = await request(app).get('/api/v1/tenants/Acme');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ tenant: { slug: 'acme', name: 'Acme Corp', status: 'active' } });
  });

  it('reports suspended tenants as suspended', async () => {
    const res = await request(app).get('/api/v1/tenants/globex');
    expect(res.body.tenant.status).toBe('suspended');
  });

  it('hides drafts and unknown slugs behind the same 404', async () => {
    for (const slug of ['drafty', 'nobody']) {
      const res = await request(app).get(`/api/v1/tenants/${slug}`);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('TENANT_NOT_FOUND');
    }
  });

  it('does not expose internal fields', async () => {
    const res = await request(app).get('/api/v1/tenants/acme');
    expect(Object.keys(res.body.tenant).sort()).toEqual(['name', 'slug', 'status']);
  });
});
