import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

vi.mock('../src/lib/prisma.js', () => {
  const model = () => ({
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    groupBy: vi.fn(),
  });
  return {
    prisma: {
      user: model(),
      organisation: model(),
      employee: model(),
      jobRoleSkill: model(),
      skill: model(),
      $disconnect: vi.fn(),
    },
  };
});

const { prisma } = await import('../src/lib/prisma.js');
const { createApp } = await import('../src/app.js');
const { signAccessToken } = await import('../src/lib/jwt.js');
const app = createApp();

const ORG = '22222222-2222-4222-8222-222222222222';
const USER = '11111111-1111-4111-8111-111111111111';
const SKILL = 'a0000000-0000-4000-8000-000000000001';

const as = (permissions = ['structure.manage']) => {
  const user = {
    id: USER,
    organisationId: ORG,
    isSuperAdmin: false,
    isActive: true,
    organisation: { isActive: true, features: [] },
    role: { isSystem: false, permissions },
  };
  prisma.user.findUnique.mockResolvedValue(user);
  return { Authorization: `Bearer ${signAccessToken(user)}` };
};

const stored = (o = {}) => ({
  id: SKILL,
  name: 'Negotiation',
  category: 'technical',
  description: '',
  ref: null,
  levels: null,
  isActive: true,
  createdAt: new Date('2026-12-01T00:00:00Z'),
  updatedAt: new Date('2026-12-01T00:00:00Z'),
  ...o,
});

beforeEach(() => {
  vi.resetAllMocks();
  prisma.jobRoleSkill.findMany.mockResolvedValue([]);
  prisma.employee.groupBy.mockResolvedValue([]);
});

describe('level descriptions for a skill', () => {
  it('saves the levels sent with a new skill, in level order', async () => {
    const headers = as();
    prisma.skill.create.mockResolvedValue({ id: SKILL });
    prisma.skill.findFirst.mockResolvedValue(stored());
    const res = await request(app)
      .post('/api/v1/skills')
      .set(headers)
      .send({
        name: 'Negotiation',
        category: 'technical',
        levels: [
          { level: 4, description: 'Negotiates complex deals.' },
          {
            level: 2,
            label: 'Supports',
            description: 'Prepares for negotiations.',
            indicators: [' Lists options '],
          },
        ],
      });
    expect(res.status).toBe(201);
    expect(prisma.skill.create.mock.calls[0][0].data.levels).toEqual([
      {
        level: 2,
        label: 'Supports',
        description: 'Prepares for negotiations.',
        indicators: ['Lists options'],
      },
      { level: 4, label: '', description: 'Negotiates complex deals.', indicators: [] },
    ]);
  });

  it('replaces the levels when a skill is edited, and returns them', async () => {
    const headers = as();
    const levels = [{ level: 3, label: '', description: 'Closes standard deals alone.', indicators: [] }];
    prisma.skill.findFirst.mockResolvedValueOnce(stored()).mockResolvedValueOnce(stored({ levels }));
    prisma.skill.update.mockResolvedValue({ id: SKILL });
    const res = await request(app).patch(`/api/v1/skills/${SKILL}`).set(headers).send({ levels });
    expect(res.status).toBe(200);
    expect(prisma.skill.update.mock.calls[0][0].data).toEqual({ levels });
    expect(res.body.skill.levels).toEqual(levels);
  });

  it('shows no levels for a skill without any', async () => {
    const headers = as([]);
    prisma.skill.findMany.mockResolvedValue([stored()]);
    const res = await request(app).get('/api/v1/skills').set(headers);
    expect(res.body.skills[0].levels).toEqual([]);
  });

  it('refuses a level given twice, outside 1-7 or without a description', async () => {
    const headers = as();
    for (const levels of [
      [
        { level: 2, description: 'A' },
        { level: 2, description: 'B' },
      ],
      [{ level: 8, description: 'A' }],
      [{ level: 3, description: '  ' }],
    ]) {
      const res = await request(app).patch(`/api/v1/skills/${SKILL}`).set(headers).send({ levels });
      expect(res.status).toBe(400);
    }
    expect(prisma.skill.update).not.toHaveBeenCalled();
  });
});

describe('draft, published and retired skills', () => {
  it('saves a new draft as inactive, and a new skill as published by default', async () => {
    const headers = as();
    prisma.skill.create.mockResolvedValue({ id: SKILL });
    prisma.skill.findFirst.mockResolvedValue(stored({ status: 'draft', isActive: false }));
    await request(app)
      .post('/api/v1/skills')
      .set(headers)
      .send({ name: 'Negotiation', category: 'technical', status: 'draft' });
    expect(prisma.skill.create.mock.calls[0][0].data).toMatchObject({ status: 'draft', isActive: false });

    await request(app).post('/api/v1/skills').set(headers).send({ name: 'Pricing', category: 'technical' });
    expect(prisma.skill.create.mock.calls[1][0].data).toMatchObject({ status: 'published', isActive: true });
  });

  it('refuses to create a retired skill', async () => {
    const res = await request(app)
      .post('/api/v1/skills')
      .set(as())
      .send({ name: 'Negotiation', category: 'technical', status: 'retired' });
    expect(res.status).toBe(400);
  });

  it('keeps isActive in step with the status, and reads isActive alone as published or draft', async () => {
    const headers = as();
    prisma.skill.findFirst.mockResolvedValue(stored());
    prisma.skill.update.mockResolvedValue({ id: SKILL });
    const patch = (body) => request(app).patch(`/api/v1/skills/${SKILL}`).set(headers).send(body);
    await patch({ status: 'published' });
    await patch({ status: 'retired' });
    await patch({ isActive: false });
    await patch({ isActive: true });
    expect(prisma.skill.update.mock.calls.map((c) => c[0].data)).toEqual([
      { status: 'published', isActive: true },
      { status: 'retired', isActive: false },
      { isActive: false, status: 'draft' },
      { isActive: true, status: 'published' },
    ]);
  });

  it('lists skills with one status', async () => {
    const headers = as([]);
    prisma.skill.findMany.mockResolvedValue([stored({ status: 'draft', isActive: false })]);
    const res = await request(app).get('/api/v1/skills?status=draft').set(headers);
    expect(prisma.skill.findMany.mock.calls[0][0].where).toEqual({ organisationId: ORG, status: 'draft' });
    expect(res.body.skills[0].status).toBe('draft');
  });
});

describe('GET /skills/duplicates', () => {
  it('pairs likely duplicates among draft and published skills', async () => {
    const headers = as([]);
    prisma.skill.findMany.mockResolvedValue([
      { id: 'a', name: 'Communication', ref: null, status: 'published' },
      { id: 'b', name: 'Communications', ref: null, status: 'draft' },
      { id: 'c', name: 'Welding', ref: null, status: 'published' },
    ]);
    const res = await request(app).get('/api/v1/skills/duplicates').set(headers);
    expect(res.status).toBe(200);
    expect(prisma.skill.findMany.mock.calls[0][0].where).toEqual({
      organisationId: ORG,
      status: { not: 'retired' },
    });
    expect(res.body).toEqual({
      pairs: [
        {
          skills: [
            { id: 'a', name: 'Communication', status: 'published' },
            { id: 'b', name: 'Communications', status: 'draft' },
          ],
          reason: 'same_words',
          score: 0.95,
        },
      ],
    });
  });
});
