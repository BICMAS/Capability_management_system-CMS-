import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';

// Simli as the provider, with a face for each coach. Set before env.js is read.
process.env.AVATAR_PROVIDER = 'simli';
process.env.SIMLI_API_KEY = 'simli-secret';
process.env.SIMLI_FACE_ID = 'face-shared';
process.env.SIMLI_FACE_ID_FEMALE = 'face-female';
process.env.SIMLI_FACE_ID_MALE = 'face-male';
process.env.SIMLI_BACKGROUND_ID = 'c0ffee00-0000-4000-8000-0000000000b9';
process.env.AVATAR_MONTHLY_MINUTES = '120';

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    avatarSession: { findMany: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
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

// This month's sessions: one not yet ended, counted at its full length.
const used = (minutes) =>
  prisma.avatarSession.findMany.mockResolvedValue(
    minutes ? [{ createdAt: new Date(), endedAt: null, maxMinutes: minutes }] : [],
  );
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
    expect(JSON.parse(init.body)).toMatchObject({
      faceId: 'face-shared',
      maxSessionLength: 600,
      background_id: 'c0ffee00-0000-4000-8000-0000000000b9',
    });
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

  it('still starts the session when Simli drops the background with a warning', async () => {
    simliReplies(
      Response.json({
        session_token: 'simli-token',
        warnings: ["background_id dropped as not your account's"],
      }),
    );
    const res = await start();
    expect(res.body.token).toBe('simli-token');
    expect(prisma.avatarSession.create).toHaveBeenCalledTimes(1);
  });
});

describe('counting the minutes used', () => {
  const at = (minute, second = 0) => new Date(Date.UTC(2026, 11, 30, 9, minute, second));
  const SESSION = '5e551011-0000-4000-8000-000000000001';

  it('counts an ended session by the minutes it ran, rounded up, and one never ended in full', async () => {
    prisma.avatarSession.findMany.mockResolvedValue([
      { createdAt: at(0), endedAt: at(2, 10), maxMinutes: 10 }, // 2 min 10 s -> 3
      { createdAt: at(10), endedAt: at(10, 5), maxMinutes: 10 }, // 5 s -> 1
      { createdAt: at(20), endedAt: at(45), maxMinutes: 10 }, // ended late -> its length
      { createdAt: at(50), endedAt: null, maxMinutes: 10 }, // never ended -> its length
    ]);
    const res = await request(app).get('/api/v1/avatar/usage').set(as());
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ usedMinutes: 24, allowanceMinutes: 120, remainingMinutes: 96 });
    expect(prisma.avatarSession.findMany.mock.calls[0][0].where).toMatchObject({
      organisationId: ORG,
      userId: ME,
    });
  });

  it("records the end by the server's clock, only for the person who started it", async () => {
    const started = { id: SESSION, createdAt: new Date(Date.now() - 150_000), maxMinutes: 10 };
    prisma.avatarSession.findFirst
      .mockResolvedValueOnce({ ...started, endedAt: null })
      .mockImplementationOnce(async () => ({
        ...started,
        endedAt: prisma.avatarSession.updateMany.mock.calls[0][0].data.endedAt,
      }));
    prisma.avatarSession.updateMany.mockResolvedValue({ count: 1 });

    const res = await request(app).post(`/api/v1/avatar/sessions/${SESSION}/end`).set(as());
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ sessionId: SESSION, minutes: 3 });
    expect(Date.parse(res.body.endedAt)).toBeGreaterThan(Date.now() - 5_000);
    const where = { id: SESSION, organisationId: ORG, userId: ME };
    expect(prisma.avatarSession.findFirst.mock.calls[0][0].where).toEqual(where);
    // Only a session not ended yet is changed.
    expect(prisma.avatarSession.updateMany.mock.calls[0][0].where).toEqual({ ...where, endedAt: null });
  });

  it('changes nothing when the session has already ended', async () => {
    prisma.avatarSession.findFirst.mockResolvedValue({
      id: SESSION,
      createdAt: at(0),
      endedAt: at(4),
      maxMinutes: 10,
    });
    const res = await request(app).post(`/api/v1/avatar/sessions/${SESSION}/end`).set(as());
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ sessionId: SESSION, endedAt: at(4).toISOString(), minutes: 4 });
    expect(prisma.avatarSession.updateMany).not.toHaveBeenCalled();
  });

  it("answers 404 for someone else's session, and 400 for an id that is not a UUID", async () => {
    prisma.avatarSession.findFirst.mockResolvedValue(null);
    expect((await request(app).post(`/api/v1/avatar/sessions/${SESSION}/end`).set(as())).status).toBe(404);
    expect((await request(app).post('/api/v1/avatar/sessions/not-an-id/end').set(as())).status).toBe(400);
    expect(prisma.avatarSession.updateMany).not.toHaveBeenCalled();
  });
});
