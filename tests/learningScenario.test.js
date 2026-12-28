import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

vi.mock('../src/lib/prisma.js', () => {
  const model = () => ({
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  });
  return {
    prisma: {
      user: model(),
      learningResource: model(),
      skill: model(),
      jobRoleSkill: model(),
      $disconnect: vi.fn(),
    },
  };
});
vi.mock('../src/lib/mailer.js', () => ({ sendMail: vi.fn() }));

const { prisma } = await import('../src/lib/prisma.js');
const { createApp } = await import('../src/app.js');
const { signAccessToken } = await import('../src/lib/jwt.js');

const app = createApp();
const ORG = '11111111-1111-4111-8111-111111111111';
const USER = 'b0000000-0000-4000-8000-000000000001';
const RESOURCE = 'f0000000-0000-4000-8000-000000000001';
const WHEN = new Date('2026-12-01T00:00:00Z');

function manager() {
  const user = {
    id: USER,
    organisationId: ORG,
    isSuperAdmin: false,
    isActive: true,
    organisation: { isActive: true, features: ['ld_library'] },
    role: { isSystem: false, permissions: ['learning.manage'] },
  };
  prisma.user.findUnique.mockResolvedValue(user);
  return { Authorization: `Bearer ${signAccessToken(user)}` };
}

const saved = (data) => ({
  id: RESOURCE,
  organisationId: ORG,
  title: 'Negotiation practice',
  provider: '',
  type: 'course',
  url: null,
  description: '',
  durationMinutes: null,
  skillKeys: [],
  skillNames: [],
  level: null,
  scenarioId: null,
  isActive: true,
  createdAt: WHEN,
  updatedAt: WHEN,
  ...data,
});

beforeEach(() => vi.resetAllMocks());

describe('a learning resource linked to an AI coaching scenario (BE-082)', () => {
  it('is saved with its scenario id, and shows it', async () => {
    prisma.learningResource.create.mockImplementation(async ({ data }) => saved(data));
    const res = await request(app)
      .post('/api/v1/learning/resources')
      .set(manager())
      .send({ title: 'Negotiation practice', type: 'course', scenarioId: ' scn-negotiation-01 ' });
    expect(res.status).toBe(201);
    expect(prisma.learningResource.create.mock.calls[0][0].data.scenarioId).toBe('scn-negotiation-01');
    expect(res.body.resource ?? res.body).toMatchObject({ scenarioId: 'scn-negotiation-01' });
  });

  it('can be unlinked', async () => {
    prisma.learningResource.findFirst.mockResolvedValue(saved({ scenarioId: 'scn-1' }));
    prisma.learningResource.update.mockImplementation(async ({ data }) => saved(data));
    const res = await request(app)
      .patch(`/api/v1/learning/resources/${RESOURCE}`)
      .set(manager())
      .send({ scenarioId: null });
    expect(res.status).toBe(200);
    expect(prisma.learningResource.update.mock.calls[0][0].data).toEqual({ scenarioId: null });
  });

  it('refuses an empty or overlong scenario id', async () => {
    for (const scenarioId of ['', 'x'.repeat(201)]) {
      const res = await request(app)
        .post('/api/v1/learning/resources')
        .set(manager())
        .send({ title: 'Negotiation practice', type: 'course', scenarioId });
      expect(res.status).toBe(400);
    }
  });
});
