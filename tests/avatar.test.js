import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';

// Simli as the provider, with a face for each coach. Set before env.js is read.
process.env.AVATAR_PROVIDER = 'simli';
process.env.SIMLI_API_KEY = 'simli-secret';
process.env.SIMLI_FACE_ID = 'face-shared';
process.env.SIMLI_FACE_ID_FEMALE = 'face-female';
process.env.SIMLI_FACE_ID_MALE = 'face-male';
process.env.AVATAR_MONTHLY_MINUTES = '120';

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    avatarSession: { aggregate: vi.fn(), create: vi.fn() },
    $disconnect: vi.fn(),
  },
}));
vi.mock('../src/lib/mailer.js', () => ({ sendMail: vi.fn() }));

const { prisma } = await import('../src/lib/prisma.js');
const { createApp } = await import('../src/app.js');
const { signAccessToken } = await import('../src/lib/jwt.js');

const app = createApp();
const ORG = '11111111-1111-4111-8111-111111111111';
const ME = 'b0000000-0000-4000-8000-000000000001';

function as(features = ['ai_coaching']) {
  const user = {
    id: ME,
    organisationId: ORG,
    isSuperAdmin: false,
    isActive: true,
    organisation: { isActive: true, features },
    role: { isSystem: false, permissions: [] },
  };
  prisma.user.findUnique.mockImplementation(async ({ where }) => (where.id === ME ? user : null));
  return { Authorization: `Bearer ${signAccessToken(user)}` };
}

const used = (minutes) => prisma.avatarSession.aggregate.mockResolvedValue({ _sum: { maxMinutes: minutes } });
const simliReplies = (...replies) => {
  const fetchMock = vi.fn();
  for (const reply of replies) fetchMock.mockResolvedValueOnce(reply);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};
const start = (body = { purpose: 'coach' }, features) =>
  request(app).post('/api/v1/avatar/sessions').set(as(features)).send(body);

beforeEach(() => {
  vi.clearAllMocks();
  used(0);
  prisma.avatarSession.create.mockResolvedValue({ id: 'session-1' });
});
afterEach(() => vi.unstubAllGlobals());

describe('avatar sessions with Simli', () => {
  it('issues a Simli token and records the minutes against the person', async () => {
    const fetchMock = simliReplies(Response.json({ session_token: 'simli-token' }));
    const res = await start();

    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      token: 'simli-token',
      sessionId: 'session-1',
      maxMinutes: 10,
      sandbox: false,
      provider: 'simli',
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.simli.ai/compose/token');
    expect(init.headers['x-simli-api-key']).toBe('simli-secret');
    expect(JSON.parse(init.body)).toMatchObject({ faceId: 'face-shared', maxSessionLength: 600 });
    expect(prisma.avatarSession.create.mock.calls[0][0].data).toMatchObject({
      organisationId: ORG,
      userId: ME,
      purpose: 'coach',
      provider: 'simli',
      maxMinutes: 10,
      sandbox: false,
    });
    expect(JSON.stringify(res.body)).not.toContain('simli-secret');
  });

  it("uses the chosen coach's face", async () => {
    const fetchMock = simliReplies(
      Response.json({ session_token: 'a' }),
      Response.json({ session_token: 'b' }),
    );
    await start({ purpose: 'coach', coach: 'female' });
    await start({ purpose: 'coach', coach: 'male' });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).faceId).toBe('face-female');
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).faceId).toBe('face-male');
  });

  it('shortens the session to the minutes left, and refuses once they are used', async () => {
    const fetchMock = simliReplies(Response.json({ session_token: 't' }));
    used(116);
    const res = await start();
    expect(res.body.maxMinutes).toBe(4);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).maxSessionLength).toBe(240);

    used(120);
    const over = await start();
    expect(over.status).toBe(429);
    expect(over.body.error.code).toBe('AVATAR_ALLOWANCE_USED');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("needs the organisation's ai_coaching feature, and never calls Simli without it", async () => {
    const fetchMock = simliReplies();
    const res = await start({ purpose: 'coach' }, ['ld_library']);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FEATURE_NOT_ENABLED');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects an unknown coach', async () => {
    const res = await start({ purpose: 'coach', coach: 'robot' });
    expect(res.status).toBe(400);
  });

  it('reports a Simli refusal or an empty reply as a provider failure, and records nothing', async () => {
    simliReplies(Response.json({ detail: 'bad face' }, { status: 400 }));
    const refused = await start();
    expect(refused.status).toBe(502);
    expect(refused.body.error.code).toBe('AVATAR_PROVIDER_FAILED');

    simliReplies(Response.json({}));
    expect((await start()).status).toBe(502);

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('down')));
    expect((await start()).status).toBe(502);
    expect(prisma.avatarSession.create).not.toHaveBeenCalled();
  });
});
