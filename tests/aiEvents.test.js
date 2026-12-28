import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SECRET = 'a-webhook-secret-that-is-long-enough-123';
vi.hoisted(() => {
  process.env.AI_EVENTS_URL = 'https://ai.example.test/v1/events';
  process.env.AI_WEBHOOK_SECRET = 'a-webhook-secret-that-is-long-enough-123';
});

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    aiEvent: {
      create: vi.fn(),
      findMany: vi.fn(),
      updateMany: vi.fn(),
      update: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
}));

const { prisma } = await import('../src/lib/prisma.js');
const { aiEvent, signedDelivery, sendDueAiEvents, purgeDeliveredAiEvents, backoffMs, MAX_ATTEMPTS } =
  await import('../src/lib/aiEvents.js');

const ORG = '11111111-1111-4111-8111-111111111111';
const event = (overrides = {}) => ({
  id: 'e0000000-0000-4000-8000-000000000001',
  organisationId: ORG,
  type: 'employee.deleted',
  subjectType: 'employee',
  subjectId: 'emp-1',
  data: { employee_id: 'emp-1' },
  occurredAt: new Date('2026-12-28T10:00:00Z'),
  attempts: 0,
  ...overrides,
});

let fetchMock;
beforeEach(() => {
  vi.resetAllMocks();
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  prisma.aiEvent.updateMany.mockResolvedValue({ count: 1 });
});
afterEach(() => vi.unstubAllGlobals());

describe('recording events (BE-080)', () => {
  it('keeps an event in the outbox', async () => {
    await aiEvent(ORG, 'role.profile.published', { type: 'role', id: 'r1' }, { role_id: 'r1' });
    expect(prisma.aiEvent.create).toHaveBeenCalledWith({
      data: {
        organisationId: ORG,
        type: 'role.profile.published',
        subjectType: 'role',
        subjectId: 'r1',
        data: { role_id: 'r1' },
      },
    });
  });

  it('never fails the change that caused it', async () => {
    prisma.aiEvent.create.mockRejectedValue(new Error('database down'));
    await expect(aiEvent(ORG, 'employee.deleted', { type: 'employee', id: 'e' })).resolves.toBeUndefined();
    await aiEvent(ORG, 'not.a.type', { type: 'x', id: 'y' });
    expect(prisma.aiEvent.create).toHaveBeenCalledTimes(1);
  });
});

describe('delivery', () => {
  it("is signed the way the AI service checks it: sha256=HMAC(secret, timestamp + '.' + body)", () => {
    const now = Date.UTC(2026, 11, 28, 10, 0, 5);
    const { body, headers } = signedDelivery(event(), now);
    expect(JSON.parse(body)).toEqual({
      event_id: 'e0000000-0000-4000-8000-000000000001',
      type: 'employee.deleted',
      tenant_id: ORG,
      occurred_at: '2026-12-28T10:00:00.000Z',
      subject: { type: 'employee', id: 'emp-1' },
      data: { employee_id: 'emp-1' },
    });
    expect(headers['X-CFP-Timestamp']).toBe(String(now / 1000));
    const expected = createHmac('sha256', SECRET)
      .update(`${now / 1000}.${body}`)
      .digest('hex');
    expect(headers['X-CFP-Signature']).toBe(`sha256=${expected}`);
  });

  it('sends due events and marks them delivered', async () => {
    prisma.aiEvent.findMany.mockResolvedValue([event()]);
    fetchMock.mockResolvedValue({ ok: true, status: 202 });
    expect(await sendDueAiEvents()).toEqual(['delivered']);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://ai.example.test/v1/events');
    expect(init).toMatchObject({ method: 'POST', headers: { 'Content-Type': 'application/json' } });
    // Claimed first, with the next try pushed back, so two senders never send it at once.
    expect(prisma.aiEvent.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: event().id, attempts: 0, deliveredAt: null },
      data: { attempts: 1 },
    });
    expect(prisma.aiEvent.update.mock.calls[0][0].data).toMatchObject({ deliveredAt: expect.any(Date) });
  });

  it('retries server errors and timeouts later, and gives up on a refusal or after the last attempt', async () => {
    prisma.aiEvent.findMany.mockResolvedValue([event(), event({ attempts: MAX_ATTEMPTS - 1 })]);
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockResolvedValueOnce({ ok: false, status: 503 });
    expect(await sendDueAiEvents()).toEqual(['retry', 'failed']);
    expect(prisma.aiEvent.update.mock.calls[0][0].data).toEqual({ lastError: 'HTTP 503' });
    expect(prisma.aiEvent.update.mock.calls[1][0].data).toMatchObject({ failedAt: expect.any(Date) });

    vi.clearAllMocks();
    prisma.aiEvent.updateMany.mockResolvedValue({ count: 1 });
    prisma.aiEvent.findMany.mockResolvedValue([event()]);
    fetchMock.mockResolvedValueOnce({ ok: false, status: 401 });
    expect(await sendDueAiEvents()).toEqual(['failed']);

    fetchMock.mockRejectedValueOnce(Object.assign(new Error('aborted'), { name: 'TimeoutError' }));
    expect(await sendDueAiEvents()).toEqual(['retry']);
    expect(prisma.aiEvent.update.mock.calls.at(-1)[0].data).toEqual({ lastError: 'Timed out' });
  });

  it('skips an event another sender claimed', async () => {
    prisma.aiEvent.findMany.mockResolvedValue([event()]);
    prisma.aiEvent.updateMany.mockResolvedValue({ count: 0 });
    expect(await sendDueAiEvents()).toEqual(['skipped']);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('backs off from 30 seconds to at most 6 hours, and clears delivered events after a week', async () => {
    expect([1, 2, 3].map(backoffMs)).toEqual([30_000, 60_000, 120_000]);
    expect(backoffMs(20)).toBe(6 * 3_600_000);
    prisma.aiEvent.deleteMany.mockResolvedValue({ count: 4 });
    expect(await purgeDeliveredAiEvents()).toBe(4);
    const { lt } = prisma.aiEvent.deleteMany.mock.calls[0][0].where.deliveredAt;
    expect(Date.now() - lt.getTime()).toBeGreaterThanOrEqual(7 * 86_400_000 - 1000);
  });
});
