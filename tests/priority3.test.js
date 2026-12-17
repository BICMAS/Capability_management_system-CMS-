import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';

vi.mock('../src/lib/prisma.js', () => {
  const model = () => ({
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn(),
    count: vi.fn(),
    create: vi.fn(),
    createMany: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    groupBy: vi.fn(),
  });
  return {
    prisma: {
      user: model(),
      organisation: model(),
      employee: model(),
      supportSession: model(),
      supportTicket: model(),
      learningResource: model(),
      trainingItem: model(),
      notification: model(),
      $disconnect: vi.fn(),
    },
  };
});

const { prisma } = await import('../src/lib/prisma.js');
const { createApp } = await import('../src/app.js');
const { signAccessToken, signSupportToken } = await import('../src/lib/jwt.js');
const { periodOf } = await import('../src/modules/insights/insights.service.js');
const app = createApp();

const ORG = '22222222-2222-4222-8222-222222222222';
const SA = {
  id: '99999999-9999-4999-8999-999999999999',
  organisationId: null,
  isSuperAdmin: true,
  isActive: true,
  organisation: null,
  role: null,
};
const session = (o = {}) => ({
  id: '88888888-8888-4888-8888-888888888888',
  organisationId: ORG,
  superAdminId: SA.id,
  access: 'read_only',
  expiresAt: new Date(Date.now() + 3600_000),
  endedAt: null,
  organisation: { isActive: true, features: ['reports'] },
  ...o,
});
const supportHeaders = (s) => ({ Authorization: `Bearer ${signSupportToken(SA, s)}` });

beforeEach(() => {
  vi.resetAllMocks();
  prisma.user.findUnique.mockResolvedValue(SA);
});

describe('support sessions', () => {
  it('lets a read-only session read but not change anything', async () => {
    const s = session();
    prisma.supportSession.findUnique.mockResolvedValue(s);
    prisma.notification.findMany.mockResolvedValue([]);
    prisma.notification.count.mockResolvedValue(0);
    const read = await request(app).get('/api/v1/notifications').set(supportHeaders(s));
    expect(read.status).toBe(200);
    const write = await request(app).post('/api/v1/notifications/read-all').set(supportHeaders(s));
    expect(write.status).toBe(403);
    expect(write.body.error.code).toBe('SUPPORT_READ_ONLY');
  });

  it('stops the token once the session has ended', async () => {
    const s = session({ endedAt: new Date() });
    prisma.supportSession.findUnique.mockResolvedValue(s);
    const res = await request(app).get('/api/v1/notifications').set(supportHeaders(s));
    expect(res.status).toBe(401);
  });

  it('only works for the super admin who started it', async () => {
    const s = session({ superAdminId: '77777777-7777-4777-8777-777777777777' });
    prisma.supportSession.findUnique.mockResolvedValue(s);
    const res = await request(app).get('/api/v1/notifications').set(supportHeaders(s));
    expect(res.status).toBe(401);
  });

  it('keeps the platform audit to super admins', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: '11111111-1111-4111-8111-111111111111',
      organisationId: ORG,
      isSuperAdmin: false,
      isActive: true,
      organisation: { isActive: true, features: [] },
      role: { isSystem: true, permissions: [] },
    });
    const res = await request(app)
      .get('/api/v1/platform/audit')
      .set(
        'Authorization',
        `Bearer ${signAccessToken({ id: '11111111-1111-4111-8111-111111111111', organisationId: ORG })}`,
      );
    expect(res.status).toBe(403);
  });
});

describe('insights period', () => {
  it('defaults to the last 12 months, starting on the 1st', () => {
    const { start, end } = periodOf({ to: '2026-12-16' });
    expect(start.toISOString().slice(0, 10)).toBe('2026-01-01');
    expect(end.toISOString().slice(0, 10)).toBe('2026-12-16');
  });
});

describe('training plan', () => {
  it('needs the L&D library feature', async () => {
    prisma.user.findUnique.mockResolvedValue({
      id: '11111111-1111-4111-8111-111111111111',
      organisationId: ORG,
      isSuperAdmin: false,
      isActive: true,
      organisation: { isActive: true, features: [] },
      role: { isSystem: false, permissions: [] },
    });
    const res = await request(app)
      .get('/api/v1/training-plan')
      .set(
        'Authorization',
        `Bearer ${signAccessToken({ id: '11111111-1111-4111-8111-111111111111', organisationId: ORG })}`,
      );
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FEATURE_NOT_ENABLED');
  });
});
