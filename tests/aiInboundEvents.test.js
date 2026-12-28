import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const { generateKeyPairSync: keys } = require('node:crypto');
  process.env.AI_SIGNING_KEY = keys('ec', { namedCurve: 'P-256' })
    .privateKey.export({ type: 'pkcs8', format: 'pem' })
    .replace(/\n/g, '\\n');
  process.env.AI_CLIENT_ID = 'cfp-ai';
  process.env.AI_CLIENT_SECRET = 'a-test-client-secret-that-is-long-enough';
});

vi.mock('../src/lib/prisma.js', () => {
  const model = () => ({ findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn() });
  return {
    prisma: {
      user: model(),
      organisation: model(),
      employee: model(),
      aiInboundEvent: model(),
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
const OTHER_ORG = '22222222-2222-4222-8222-222222222222';
const EMPLOYEE = 'e0000000-0000-4000-8000-000000000001';
const USER = 'b0000000-0000-4000-8000-000000000001';

async function service(scope = 'ai.events.write') {
  const res = await request(app).post('/api/ai/v1/oauth/token').type('form').send({
    grant_type: 'client_credentials',
    client_id: 'cfp-ai',
    client_secret: 'a-test-client-secret-that-is-long-enough',
    tenant_id: ORG,
    scope,
  });
  expect(res.status).toBe(200);
  return { Authorization: `Bearer ${res.body.access_token}`, 'X-Tenant-ID': ORG };
}

const session = {
  event_id: 'evt_01JABC',
  type: 'coaching.session.completed',
  tenant_id: ORG,
  occurred_at: '2026-12-28T09:30:00Z',
  subject: { type: 'employee', id: EMPLOYEE },
  data: {
    employee_id: EMPLOYEE,
    session_id: 'ses_1',
    scenario_id: 'scn-feedback',
    skill_ids: ['name:feedback'],
    practice_score: 72,
    duration_s: 640,
    completed_at: '2026-12-28T09:29:00Z',
  },
};

const send = (headers, body = session) =>
  request(app)
    .post('/api/ai/v1/integrations/ai/events')
    .set(headers)
    .set('Idempotency-Key', body.event_id)
    .send(body);

beforeEach(() => {
  vi.resetAllMocks();
  prisma.organisation.findUnique.mockResolvedValue({ isActive: true, features: [] });
  prisma.employee.findFirst.mockImplementation(async ({ where }) =>
    where.id === EMPLOYEE && where.organisationId === ORG ? { id: EMPLOYEE } : null,
  );
  prisma.aiInboundEvent.create.mockResolvedValue({ id: 'x' });
});

describe('POST /api/ai/v1/integrations/ai/events (BE-081)', () => {
  it('keeps a finished coaching session for the employee', async () => {
    const res = await send(await service());
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ accepted: true, duplicate: false });
    expect(prisma.aiInboundEvent.create.mock.calls[0][0].data).toEqual({
      organisationId: ORG,
      eventId: 'evt_01JABC',
      type: 'coaching.session.completed',
      subject: session.subject,
      data: session.data,
      employeeId: EMPLOYEE,
      occurredAt: new Date('2026-12-28T09:30:00Z'),
    });
  });

  it('answers a repeat 202 without keeping it twice', async () => {
    prisma.aiInboundEvent.create.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }));
    const res = await send(await service());
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ accepted: true, duplicate: true });
  });

  it('takes other events as sent', async () => {
    const res = await send(await service(), {
      event_id: 'evt_2',
      type: 'ai.job.failed',
      tenant_id: ORG,
      occurred_at: '2026-12-28T09:30:00Z',
      subject: { type: 'job', id: 'job_9' },
      data: { capability: 'dev_plan.generate', reason: 'timeout' },
    });
    expect(res.status).toBe(202);
    expect(prisma.aiInboundEvent.create.mock.calls[0][0].data.employeeId).toBeNull();
  });

  it('checks the event: its organisation, its key, a coaching session and its employee', async () => {
    const headers = await service();
    expect((await send(headers, { ...session, tenant_id: OTHER_ORG })).body.error.code).toBe(
      'TENANT_MISMATCH',
    );
    const wrongKey = await request(app)
      .post('/api/ai/v1/integrations/ai/events')
      .set(headers)
      .set('Idempotency-Key', 'something-else')
      .send(session);
    expect(wrongKey.status).toBe(400);
    expect((await send(headers, { ...session, data: { ...session.data, practice_score: 140 } })).status).toBe(
      400,
    );
    expect((await send(headers, { ...session, type: 'coaching.something' })).status).toBe(400);
    const stranger = {
      ...session,
      data: { ...session.data, employee_id: '90000000-0000-4000-8000-000000000009' },
    };
    expect((await send(headers, stranger)).body.error.code).toBe('UNKNOWN_EMPLOYEE');
    expect(prisma.aiInboundEvent.create).not.toHaveBeenCalled();
  });

  it('needs a service token with the events scope', async () => {
    const reference = await send(await service('ai.reference.read'));
    expect(reference.body.error.code).toBe('INSUFFICIENT_SCOPE');
    prisma.user.findUnique.mockResolvedValue({
      id: USER,
      organisationId: ORG,
      isSuperAdmin: false,
      isActive: true,
      organisation: { isActive: true, features: [] },
      role: { name: 'Admin', isSystem: false, permissions: ['recruitment.manage'] },
      tokensValidAfter: null,
      revokedTokens: [],
    });
    const person = await send({
      Authorization: `Bearer ${signAccessToken({ id: USER, organisationId: ORG })}`,
    });
    expect(person.status).toBe(403);
    expect(person.body.error.code).toBe('SERVICE_TOKEN_REQUIRED');
  });
});
